#!/usr/bin/env node
// Entry point: reads the environment, then serves the MCP server (server.js) over stdio or HTTP.
// stdout is the MCP stream: everything the libraries log goes to stderr.
for (const m of ["log", "info", "warn", "debug"]) console[m] = console.error;

import { homedir } from "node:os";
import { join } from "node:path";

// Imported after the console is redirected, so nothing a library logs while loading reaches stdout.
const api = await import("@actual-app/api");
const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
const { METHODS, pickLogin, startupMissing } = await import("./auth.js");
const { readOnly } = await import("./writes.js");
const { httpConfig, startHttp } = await import("./http.js");
const { makeServer } = await import("./server.js");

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

const { buildServer, stop: closeBudget } = makeServer({
  api,
  login,
  readOnly: mode.readOnly,
  budget: {
    dataDir: env.ACTUAL_DATA_DIR || join(env.HOME || homedir(), ".cache", "actual-budget-mcp"),
    serverURL: env.ACTUAL_SERVER_URL,
    syncId: env.ACTUAL_SYNC_ID,
    encryptionPassword: env.ACTUAL_ENCRYPTION_PASSWORD,
  },
});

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

// On SIGINT, SIGTERM or (stdio) the client closing stdin: let the running call finish, then close the budget.
// Gives up after 10 s.
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await Promise.race([closeBudget(), new Promise((r) => setTimeout(r, 10_000).unref())]).catch(() => {});
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, stop);
if (!http.http) process.stdin.on("end", stop);
