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

const env = process.env;
const missing = ["ACTUAL_SERVER_URL", "ACTUAL_SYNC_ID"].filter((k) => !env[k]);
if (!env.ACTUAL_SESSION_TOKEN && !env.ACTUAL_PASSWORD) missing.push("ACTUAL_SESSION_TOKEN or ACTUAL_PASSWORD");
if (missing.length) {
  console.error(`actual-budget-mcp: missing ${missing.join(", ")}`);
  process.exit(1);
}

let ready; // the first call opens the budget; a failed start is retried by the next call
function open() {
  ready ??= (async () => {
    const dataDir = join(env.HOME || homedir(), "budget");
    mkdirSync(dataDir, { recursive: true });
    await api.init({
      dataDir,
      verbose: false,
      serverURL: env.ACTUAL_SERVER_URL,
      ...(env.ACTUAL_SESSION_TOKEN ? { sessionToken: env.ACTUAL_SESSION_TOKEN } : { password: env.ACTUAL_PASSWORD }),
    });
    await api.downloadBudget(env.ACTUAL_SYNC_ID, env.ACTUAL_ENCRYPTION_PASSWORD ? { password: env.ACTUAL_ENCRYPTION_PASSWORD } : undefined);
  })().catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

const server = new McpServer({ name: "actual-budget-mcp", version: "1.0.0" });
server.registerTool(
  "actual_snapshot",
  { description: "Read-only snapshot of the whole Actual budget (accounts, categories, all transactions, this month's budgets) as JSON." },
  async () => {
    try {
      await open();
      await api.sync();
      return { content: [{ type: "text", text: JSON.stringify(await snapshot(api, new Date())) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: e?.message ?? String(e) }] };
    }
  },
);
await server.connect(new StdioServerTransport());
