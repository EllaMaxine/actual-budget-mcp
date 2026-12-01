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
const tools = await Promise.all(["accounts", "transactions", "budget-month", "categories", "payees"].map((f) => import(`./${f}.js`)));
const { METHODS, pickLogin, startupMissing, explainError } = await import("./auth.js");

const env = process.env;
const missing = startupMissing(env);
if (missing.length) {
  console.error(`actual-budget-mcp: missing ${missing.join(", ")}`);
  process.exit(1);
}
const login = pickLogin(env);
const set = METHODS.filter((m) => env[m.env]);
console.error(`actual-budget-mcp: logging in with the ${login.method}${set.length > 1 ? ` (${set.map((m) => m.env).join(", ")} are set; the first is used)` : ""}`);

let ready; // the first call opens the budget; a failed start is retried by the next call
function open() {
  ready ??= (async () => {
    const dataDir = join(env.HOME || homedir(), "budget");
    mkdirSync(dataDir, { recursive: true });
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

// Opens and syncs the budget, then answers fn's result as JSON text; errors come back as isError with the fix.
async function answer(fn) {
  try {
    await open();
    await api.sync();
    return { content: [{ type: "text", text: JSON.stringify(await fn(new Date())) }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: explainError(login.method, e) }] };
  }
}

const server = new McpServer({ name: "actual-budget-mcp", version: "1.0.0" });
server.registerTool(
  "actual_snapshot",
  {
    description: "Read-only snapshot of the whole Actual budget (accounts, categories, all transactions, this month's budgets) as JSON.",
    annotations: { readOnlyHint: true },
  },
  () => answer((today) => snapshot(api, today)),
);
for (const t of tools)
  server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true } }, (args) =>
    answer((today) => t.run(api, args, today)),
  );
await server.connect(new StdioServerTransport());
