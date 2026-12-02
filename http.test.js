import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { authorized, httpConfig, oneAtATime, startHttp } from "./http.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

// --- settings

test("http config: off unless --http or MCP_HTTP_PORT", () => {
  assert.deepEqual(httpConfig([], {}), { http: false });
  assert.deepEqual(httpConfig([], { MCP_BEARER_TOKEN: TOKEN }), { http: false });
  assert.deepEqual(httpConfig(["--http"], { MCP_BEARER_TOKEN: TOKEN }), { http: true, port: 3000, host: "127.0.0.1", token: TOKEN, exposed: false });
  assert.equal(httpConfig([], { MCP_HTTP_PORT: "8080", MCP_BEARER_TOKEN: TOKEN }).port, 8080);
});

test("http config: no token, a short token or a bad port refuses to start", () => {
  assert.match(httpConfig(["--http"], {}).errors[0], /MCP_BEARER_TOKEN is required/);
  assert.match(httpConfig(["--http"], { MCP_BEARER_TOKEN: "short" }).errors[0], /too short/);
  assert.match(httpConfig([], { MCP_HTTP_PORT: "web", MCP_BEARER_TOKEN: TOKEN }).errors[0], /MCP_HTTP_PORT must be a port number/);
  assert.equal(httpConfig([], { MCP_HTTP_PORT: "70000" }).errors.length, 2);
});

test("http config: localhost by default; another host is marked as exposed", () => {
  assert.equal(httpConfig(["--http"], { MCP_BEARER_TOKEN: TOKEN, MCP_HTTP_HOST: "::1" }).exposed, false);
  const all = httpConfig(["--http"], { MCP_BEARER_TOKEN: TOKEN, MCP_HTTP_HOST: "0.0.0.0" });
  assert.deepEqual([all.host, all.exposed], ["0.0.0.0", true]);
});

test("bearer check: exactly the token, nothing else", () => {
  assert.equal(authorized(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(authorized(`bearer ${TOKEN}`, TOKEN), true);
  for (const h of [undefined, "", TOKEN, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, `Basic ${TOKEN}`, `Bearer ${TOKEN} extra`, "Bearer "])
    assert.equal(authorized(h, TOKEN), false, String(h));
});

test("one at a time: a call starts after the previous one settled, also after a failure", async () => {
  const serial = oneAtATime();
  const order = [];
  const slow = (name, ms, fail) => () => new Promise((res, rej) => setTimeout(() => (order.push(name), fail ? rej(new Error(name)) : res(name)), ms));
  const results = await Promise.allSettled([serial(slow("a", 30)), serial(slow("b", 1, true)), serial(slow("c", 1))]);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
});

test("one at a time with a timeout: the caller gives up, the next call still waits for the stuck one and is then skipped", async () => {
  const serial = oneAtATime(20);
  const order = [];
  let release;
  const stuck = serial(() => new Promise((r) => (release = () => (order.push("stuck done"), r()))));
  const next = serial(async () => order.push("next ran"));
  const mustRun = serial(async () => order.push("must run"), { skippable: false });
  await assert.rejects(stuck, { name: "TimeoutError", notRun: false });
  await assert.rejects(next, { name: "TimeoutError", notRun: true });
  await assert.rejects(mustRun, { name: "TimeoutError", notRun: false });
  assert.deepEqual(order, []);
  release();
  assert.equal(await serial(async () => order.length), 2);
  assert.deepEqual(order, ["stuck done", "must run"]);
});

// --- the HTTP server, in process, with a stand-in tool

function demoServer(calls) {
  const s = new McpServer({ name: "demo", version: "0" });
  s.registerTool("echo", { inputSchema: { say: z.string() } }, async ({ say }) => {
    calls.push(say);
    return { content: [{ type: "text", text: say }] };
  });
  return s;
}

async function withServer(fn) {
  const calls = [];
  const server = await startHttp({ buildServer: () => demoServer(calls), port: 0, host: "127.0.0.1", token: TOKEN });
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(url, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

const post = (url, headers = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });

test("http: every request without the right token gets 401, whatever the path or method", async () => {
  await withServer(async (url) => {
    for (const [path, init] of [["/mcp", {}], ["/mcp", { authorization: "Bearer nope" }], ["/other", {}]]) {
      const r = await post(url + path, init);
      assert.equal(r.status, 401, path);
      assert.match(r.headers.get("www-authenticate"), /^Bearer/);
    }
    assert.equal((await fetch(`${url}/mcp`)).status, 401);
  });
});

test("http: with the token, only POST /mcp", async () => {
  await withServer(async (url) => {
    const auth = { authorization: `Bearer ${TOKEN}` };
    assert.equal((await post(`${url}/other`, auth)).status, 404);
    const get = await fetch(`${url}/mcp`, { headers: auth });
    assert.deepEqual([get.status, get.headers.get("allow")], [405, "POST"]);
    const ok = await post(`${url}/mcp?x=1`, auth);
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).result.tools.map((t) => t.name), ["echo"]);
  });
});

test("http: an MCP client with the token lists and calls tools; several at once", async () => {
  await withServer(async (url, calls) => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ["echo"]);
    const answers = await Promise.all(["a", "b", "c"].map((say) => client.callTool({ name: "echo", arguments: { say } })));
    assert.deepEqual(answers.map((a) => a.content[0].text), ["a", "b", "c"]);
    assert.deepEqual(calls.sort(), ["a", "b", "c"]);
    await client.close();
  });
});

test("http: an MCP client without the token cannot connect", async () => {
  await withServer(async (url, calls) => {
    const client = new Client({ name: "test", version: "0" });
    await assert.rejects(client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`))));
    assert.deepEqual(calls, []);
  });
});

// --- the real server process

const ENV = { PATH: process.env.PATH, HOME: process.env.HOME, ACTUAL_SERVER_URL: "http://127.0.0.1:9", ACTUAL_SYNC_ID: "x", ACTUAL_PASSWORD: "x" };
const INDEX = fileURLToPath(new URL("./index.js", import.meta.url));

// Starts index.js; resolves {url, child} once it says where it listens, or {code, stderr} when it exits first.
function start(env, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [INDEX, ...args], { env: { ...ENV, ...env }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d;
      const m = /at (http:\/\/\S+\/mcp)/.exec(stderr);
      if (m) resolve({ url: m[1], child, stderr });
    });
    child.on("exit", (code) => resolve({ code, stderr }));
  });
}

test("server over HTTP: listens on localhost, lists every tool to a client with the token", async () => {
  const { url, child, stderr } = await start({ MCP_HTTP_PORT: "0", MCP_BEARER_TOKEN: TOKEN });
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.doesNotMatch(stderr, new RegExp(TOKEN), "the token is never logged");
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "actual_snapshot"));
    assert.ok(tools.some((t) => t.name === "actual_add_transaction"));
    const r = await client.callTool({ name: "actual_accounts", arguments: {} });
    assert.equal(r.isError, true, "no Actual server behind the placeholder address");
    await client.close();
  } finally {
    child.kill();
  }
});

test("server over HTTP: refuses to start without a token", async () => {
  const { code, stderr } = await start({}, ["--http"]);
  assert.equal(code, 1);
  assert.match(stderr, /MCP_BEARER_TOKEN is required/);
});
