#!/usr/bin/env node
// stdout is the MCP stream: everything the libraries log goes to stderr.
for (const m of ["log", "info", "warn", "debug"]) console[m] = console.error;

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const api = await import("@actual-app/api");
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
const { snapshot } = await import("./snapshot.js");
const load = (files) => Promise.all(files.map((f) => import(`./${f}.js`)));
const tools = await load(["accounts", "transactions", "budget-month", "categories", "payees"]);
const writeTools = await load(["add-transaction", "add-transfer", "set-category", "set-budget", "create-rule"]);
const { METHODS, pickLogin, startupMissing, explainError } = await import("./auth.js");
const { readOnly } = await import("./writes.js");
const { httpConfig, oneAtATime, startHttp } = await import("./http.js");
const { RESOURCES } = await import("./resources.js");
const { PROMPTS } = await import("./prompts.js");
const { default: pkg } = await import("./package.json", { with: { type: "json" } });

const env = process.env;
const missing = startupMissing(env);
const http = httpConfig(process.argv.slice(2), env);
if (missing.length || http.errors) {
  if (missing.length) console.error(`actual-budget-mcp: missing ${missing.join(", ")}`);
  for (const e of http.errors ?? []) console.error(`actual-budget-mcp: ${e}`);
  process.exit(1);
}
const login = pickLogin(env);
const set = METHODS.filter((m) => env[m.env]);
console.error(`actual-budget-mcp: logging in with the ${login.method}${set.length > 1 ? ` (${set.map((m) => m.env).join(", ")} are set; the first is used)` : ""}`);
const mode = readOnly(env.ACTUAL_READ_ONLY);
if (mode.warning) console.error(`actual-budget-mcp: ${mode.warning}`);
console.error(`actual-budget-mcp: ${mode.readOnly ? "read-only, write tools hidden (ACTUAL_READ_ONLY)" : "write tools on; ACTUAL_READ_ONLY=1 hides them"}`);

let ready; // the first call opens the budget; a failed start is retried by the next call
function open() {
  ready ??= (async () => {
    // The decrypted budget lives here: private to this user.
    const dataDir = env.ACTUAL_DATA_DIR || join(env.HOME || homedir(), ".cache", "actual-budget-mcp");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    await api.init({
      dataDir,
      verbose: false,
      serverURL: env.ACTUAL_SERVER_URL,
      ...login.auth,
    });
    await api.downloadBudget(env.ACTUAL_SYNC_ID, env.ACTUAL_ENCRYPTION_PASSWORD ? { password: env.ACTUAL_ENCRYPTION_PASSWORD } : undefined);
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

// One tool call at a time: calls share one open budget, and clients send calls in parallel, so a sync must not run in the middle of
// another call's reads or writes (or between a write and its read-back).
// A caller gives up after CALL_TIMEOUT (a hung sync or server); the queue still waits for that call before starting the next.
const CALL_TIMEOUT = 120_000;
const serial = oneAtATime(CALL_TIMEOUT);
const failure = (e, write) =>
  e?.name === "TimeoutError"
    ? `No answer within ${CALL_TIMEOUT / 1000} s: Actual's server or the sync is not responding, or an earlier call still is.` +
      (write ? " A write may still be applied when it finishes: read it back before trying again." : " Try again later.")
    : explainError(login.method, e);

// Opens and syncs the budget, then answers fn's result as JSON text; errors come back as isError with the fix.
// A write syncs again afterwards, so the change has reached the server when the answer says it was written.
const answer = (fn, write = false) => serial(async () => {
  await open();
  await api.sync();
  let result = await fn(new Date());
  // preview, unchanged and not_written wrote nothing: no second sync, no "written" warning
  if (write && !["preview", "unchanged", "not_written"].includes(result?.status)) {
    try {
      await api.sync();
    } catch (e) {
      result = { ...result, sync_warning: `Written locally, not yet synced to the server (${e.message}); it syncs on the next call. Do not add it again.` };
    }
  }
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}).catch((e) => ({ isError: true, content: [{ type: "text", text: failure(e, write) }] }));

// The same for a resource or a prompt, which answer text: a failure becomes an MCP error carrying the fix.
const withBudget = (fn) => serial(async () => {
  await open();
  await api.sync();
  return fn(new Date());
}).catch((e) => {
  throw new Error(failure(e, false));
});

// The MCP server with every tool, resource and prompt registered. Over HTTP each request gets its own (it holds no budget state); stdio uses one.
function buildServer() {
  const server = new McpServer({ name: "actual-budget-mcp", version: pkg.version });
  server.registerTool(
    "actual_snapshot",
    {
      description: "Read-only export of the whole Actual budget (accounts, categories, every transaction ever, this month's budgets) as one JSON object, for a sync program. Large on a budget with years of history: in a chat, use actual_transactions and the other paged tools instead.",
      annotations: { readOnlyHint: true },
    },
    () => answer((today) => snapshot(api, today)),
  );
  for (const t of tools)
    server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true } }, (args) =>
      answer((today) => t.run(api, args, today)),
    );
  if (!mode.readOnly)
    for (const t of writeTools)
      server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }, (args) =>
        answer((today) => t.run(api, args, today), true),
      );
  for (const r of RESOURCES)
    server.registerResource(r.name, r.uri, { title: r.title, description: r.description, mimeType: "text/plain" }, async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/plain", text: await withBudget((today) => r.read(api, today)) }],
    }));
  for (const p of PROMPTS)
    server.registerPrompt(p.name, { title: p.title, description: p.description, argsSchema: p.argsSchema }, async (args) => ({
      description: p.description,
      messages: [{ role: "user", content: { type: "text", text: await withBudget((today) => p.build(api, args, today)) } }],
    }));
  return server;
}

if (http.http) {
  const log = (m) => console.error(`actual-budget-mcp: ${m}`);
  const listening = await startHttp({ buildServer, port: http.port, host: http.host, token: http.token, log }).catch((e) => {
    log(`cannot listen on ${http.host}:${http.port}: ${e.message}`);
    process.exit(1);
  });
  const { port } = listening.address();
  const where = http.host.includes(":") ? `[${http.host}]` : http.host;
  log(`MCP over HTTP at http://${where}:${port}/mcp (bearer token required)`);
  if (http.exposed) log(`MCP_HTTP_HOST=${http.host} is not localhost: the server is reachable from the network; put TLS in front of it`);
} else {
  await buildServer().connect(new StdioServerTransport());
}

// On SIGINT, SIGTERM or (stdio) the client closing stdin: let the running call finish, then close the budget, which also signs a
// password session out. Gives up after 10 s.
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const done = serial(() => ready?.then(() => api.shutdown(), () => {}));
  await Promise.race([done, new Promise((r) => setTimeout(r, 10_000).unref())]).catch(() => {});
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, stop);
if (!http.http) process.stdin.on("end", stop);
