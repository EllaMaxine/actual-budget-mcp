// The MCP server around one Actual budget: every tool, resource and prompt, and the one path every call takes
// (queue, open, sync, run, sync after a write). Takes the api as a parameter, so tests pass a fake one.
import { chmodSync, mkdirSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { explainError } from "./auth.js";
import { holdUpload } from "./upload.js";
import { oneAtATime } from "./http.js";
import { snapshot } from "./snapshot.js";
import { RESOURCES } from "./resources.js";
import { PROMPTS } from "./prompts.js";
import * as accounts from "./accounts.js";
import * as transactions from "./transactions.js";
import * as budgetMonth from "./budget-month.js";
import * as categories from "./categories.js";
import * as payees from "./payees.js";
import * as addTransaction from "./add-transaction.js";
import * as addTransfer from "./add-transfer.js";
import * as setCategory from "./set-category.js";
import * as setBudget from "./set-budget.js";
import * as createRule from "./create-rule.js";
import pkg from "./package.json" with { type: "json" };

const READ_TOOLS = [accounts, transactions, budgetMonth, categories, payees];
const WRITE_TOOLS = [addTransaction, addTransfer, setCategory, setBudget, createRule];
// answers of a write tool that wrote nothing: no second sync, no "written" warning
const NOTHING_WRITTEN = new Set(["preview", "unchanged", "not_written"]);

// budget: {dataDir, serverURL, syncId, encryptionPassword}; login: from pickLogin. Returns {buildServer, run, stop}.
export function makeServer({ api, budget, login, readOnly, timeoutMs = 120_000 }) {
  let ready; // the first call opens the budget; a failed start is retried by the next call
  let loggedIn = false; // api.init accepted the login in the current open: a refusal after it is not a mistyped credential
  let stopping = false; // set by stop(): calls queued after it are refused, not run on a closed budget
  const open = () =>
    (ready ??= (async () => {
      loggedIn = false;
      // The decrypted budget lives here: private to this user.
      mkdirSync(budget.dataDir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(budget.dataDir, 0o700); // mode only applies when mkdir creates it; an existing folder may be open
      } catch (e) {
        console.error(`Could not make ${budget.dataDir} private (${e.code ?? e.message}); using it as it is.`);
      }
      await api.init({ dataDir: budget.dataDir, verbose: false, serverURL: budget.serverURL, ...login.auth });
      loggedIn = true;
      holdUpload(budget.dataDir, budget.syncId); // no full-file upload: it would drop an API key (upload.js)
      await api.downloadBudget(budget.syncId, budget.encryptionPassword ? { password: budget.encryptionPassword } : undefined);
    })().catch((e) => {
      ready = undefined;
      // read by failure() later, when a queued call's open may already have reset loggedIn
      if (e && typeof e === "object") e.loggedIn = loggedIn;
      throw e;
    }));

  // One call at a time: calls share one open budget, and clients send calls in parallel, so a sync must not run in the middle of
  // another call's reads or writes (or between a write and its read-back). A caller gives up after timeoutMs (a hung sync or
  // server); the queue still waits for that call before starting the next.
  const serial = oneAtATime(timeoutMs);
  const failure = (e, write) => {
    if (e?.name === "AbortError") return "Cancelled by the client before it ran; nothing was read or written.";
    if (e?.name !== "TimeoutError") return explainError(login.method, e, { loggedIn: e?.loggedIn ?? loggedIn });
    return `No answer within ${timeoutMs / 1000} s: Actual's server or the sync is not responding, or an earlier call still is.` +
      (e.notRun ? " It was not run; nothing was read or written. Try again later."
        : write ? " A write may still be applied when it finishes: read it back before trying again." : " Try again later.");
  };

  // The one path: wait for the queue, skip if the client cancelled meanwhile, open and sync, run fn(today), and after a write
  // that wrote something sync again, so the change has reached the server when the answer says so. Throws an Error carrying the fix.
  const run = (fn, { write = false, signal } = {}) => {
    if (stopping) return Promise.reject(new Error("The server is shutting down; nothing was read or written."));
    return serial(async () => {
      // not throwIfAborted(): the SDK aborts with the client's reason, which may be a plain string
      if (signal?.aborted) throw Object.assign(new Error("cancelled"), { name: "AbortError" });
      await open();
      await api.sync();
      let result = await fn(new Date());
      if (write && !NOTHING_WRITTEN.has(result?.status)) {
        try {
          await api.sync();
        } catch (e) {
          result = { ...result, sync_warning: `Written locally, not yet synced to the server (${e.message}); it syncs on the next call. Do not add it again.` };
        }
      }
      return result;
    }).catch((e) => {
      throw new Error(failure(e, write));
    });
  };

  // A tool answers JSON text; a failure is isError with the fix. Resources and prompts answer text; a failure is an MCP error.
  const tool = (fn, write, extra) =>
    run(fn, { write, signal: extra?.signal }).then(
      (r) => ({ content: [{ type: "text", text: JSON.stringify(r) }] }),
      (e) => ({ isError: true, content: [{ type: "text", text: e.message }] }),
    );

  // Every tool, resource and prompt. Over HTTP each request gets its own server (it holds no budget state); stdio uses one.
  function buildServer() {
    const server = new McpServer({ name: "actual-budget-mcp", version: pkg.version });
    server.registerTool(
      "actual_snapshot",
      {
        description: "Read-only export of the whole Actual budget (accounts, categories, every transaction ever, this month's budgets) as one JSON object, for a sync program. Large on a budget with years of history: in a chat, use actual_transactions and the other paged tools instead.",
        annotations: { readOnlyHint: true },
      },
      (extra) => tool((today) => snapshot(api, today), false, extra),
    );
    for (const t of READ_TOOLS)
      server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true } }, (args, extra) =>
        tool((today) => t.run(api, args, today), false, extra),
      );
    if (!readOnly)
      for (const t of WRITE_TOOLS)
        server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }, (args, extra) =>
          tool((today) => t.run(api, args, today), true, extra),
        );
    for (const r of RESOURCES)
      server.registerResource(r.name, r.uri, { title: r.title, description: r.description, mimeType: "text/plain" }, async (uri, extra) => ({
        contents: [{ uri: uri.href, mimeType: "text/plain", text: await run((today) => r.read(api, today), { signal: extra?.signal }) }],
      }));
    for (const p of PROMPTS)
      server.registerPrompt(p.name, { title: p.title, description: p.description, argsSchema: p.argsSchema }, async (args, extra) => ({
        description: p.description,
        messages: [{ role: "user", content: { type: "text", text: await run((today) => p.build(api, args, today), { signal: extra?.signal }) } }],
      }));
    return server;
  }

  // Lets the running call finish, then closes the budget if it was opened (which also signs a password session out).
  const stop = () => {
    stopping = true;
    return serial(() => ready?.then(() => api.shutdown(), () => {}), { skippable: false });
  };

  return { buildServer, run, stop };
}
