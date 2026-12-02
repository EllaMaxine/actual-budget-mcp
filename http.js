// Optional MCP streamable HTTP transport, behind a bearer token. Off unless --http or MCP_HTTP_PORT; imports no Actual code.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export const DEFAULT_PORT = 3000;
export const MIN_TOKEN_LENGTH = 16;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

// Returns run(fn): runs fn after every fn passed before it has settled, so calls never overlap (over HTTP, requests arrive together).
// A caller that waits (queued plus running) longer than timeoutMs gets a TimeoutError, but the queue itself still waits for fn to
// settle: a stuck call never lets the next one overlap it, it only stops leaving its callers hanging. A fn whose caller gave up before
// it started is skipped (its TimeoutError then has notRun: true), so a write nobody waits for any more is never applied later.
// Pass {skippable: false} for a fn that must run even so (closing the budget).
export function oneAtATime(timeoutMs = Infinity) {
  let queue = Promise.resolve();
  return (fn, { skippable = true } = {}) => {
    let gaveUp = null;
    let started = false;
    const run = queue.then(() => {
      if (gaveUp && skippable) throw gaveUp;
      started = true;
      return fn();
    });
    queue = run.catch(() => {});
    if (!Number.isFinite(timeoutMs)) return run;
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject((gaveUp = Object.assign(new Error(`timed out after ${timeoutMs / 1000} s`), { name: "TimeoutError", notRun: skippable && !started }))), timeoutMs);
    });
    return Promise.race([run, late]).finally(() => clearTimeout(timer));
  };
}

// Reads the switch and its settings. Returns {http: false}, {http: true, port, host, token, exposed}, or {errors: [...]} to exit with.
export function httpConfig(argv, env) {
  const on = argv.includes("--http") || !!env.MCP_HTTP_PORT;
  if (!on) return { http: false };
  const errors = [];
  const rawPort = (env.MCP_HTTP_PORT ?? "").trim();
  const port = rawPort ? (/^\d+$/.test(rawPort) ? Number(rawPort) : NaN) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) errors.push(`MCP_HTTP_PORT must be a port number (0-65535), not "${env.MCP_HTTP_PORT}"`);
  const token = (env.MCP_BEARER_TOKEN ?? "").trim();
  if (!token) errors.push("MCP_BEARER_TOKEN is required for HTTP (there is no unauthenticated mode)");
  else if (/\s/.test(token)) errors.push("MCP_BEARER_TOKEN must not contain spaces or line breaks");
  else if (token.length < MIN_TOKEN_LENGTH) errors.push(`MCP_BEARER_TOKEN is too short; use at least ${MIN_TOKEN_LENGTH} characters, e.g. from: openssl rand -hex 32`);
  const host = env.MCP_HTTP_HOST || "127.0.0.1";
  if (errors.length) return { errors };
  return { http: true, port, host, token, exposed: !LOOPBACK.has(host) };
}

// True when the Authorization header carries exactly this bearer token. Compares hashes in constant time.
export function authorized(header, token) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  if (!m) return false;
  const digest = (s) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(m[1]), digest(token));
}

const reply = (res, status, error, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify({ error }));
};

// Serves MCP at POST /mcp. buildServer() answers a fresh McpServer for each request (stateless: no MCP sessions to keep or leak);
// what it shares, like the open budget, lives outside it. Resolves to the listening node server once it accepts connections.
export function startHttp({ buildServer, port, host, token, log = () => {} }) {
  const server = createServer(async (req, res) => {
    // Every request needs the token, before anything else is looked at.
    if (!authorized(req.headers.authorization, token))
      return reply(res, 401, "Missing or wrong bearer token.", { "www-authenticate": 'Bearer realm="actual-budget-mcp"' });
    if (new URL(req.url ?? "/", "http://x").pathname !== "/mcp") return reply(res, 404, "Not found; the MCP endpoint is /mcp.");
    if (req.method !== "POST") return reply(res, 405, "Only POST; this server keeps no streams or sessions.", { allow: "POST" });
    const mcp = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      log(`HTTP request failed: ${e?.message ?? e}`);
      if (!res.headersSent) reply(res, 500, "Internal error.");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
