import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { makeServer } from "./server.js";

const login = { method: "API key", auth: { sessionToken: "k" } };

// A fake api that counts what the pipeline does. failInit: how many opens fail first; failSync: which sync calls throw (1-based).
// initError, syncError: what they throw instead of a plain Error.
function setup({ failInit = 0, failSync = [], initError, syncError, timeoutMs, readOnly = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "abm-server-"));
  const calls = { init: 0, download: 0, sync: 0, shutdown: 0 };
  const api = {
    calls,
    init: async () => {
      calls.init++;
      if (failInit-- > 0) throw initError ?? new Error("server offline");
    },
    downloadBudget: async () => void calls.download++,
    sync: async () => {
      calls.sync++;
      if (failSync.includes(calls.sync)) throw syncError ?? new Error("network down");
    },
    shutdown: async () => void calls.shutdown++,
    getAccounts: async () => [],
    getAccountBalance: async () => 0,
    getPreferences: async () => ({}),
  };
  const budget = { dataDir: join(dir, "cache"), serverURL: "http://x", syncId: "s" };
  const s = makeServer({ api, budget, login, readOnly, timeoutMs });
  return { ...s, api, calls, budget, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a read opens once, syncs before each call, and creates a private cache folder", async () => {
  const s = setup();
  assert.equal(await s.run(async () => "a"), "a");
  assert.equal(await s.run(async () => "b"), "b");
  assert.deepEqual(s.calls, { init: 1, download: 1, sync: 2, shutdown: 0 });
  assert.equal(statSync(s.budget.dataDir).mode & 0o777, 0o700);
  s.done();
});

test("opening marks the local copy uploaded today before the library loads it", async () => {
  const s = setup();
  mkdirSync(join(s.budget.dataDir, "local-id"), { recursive: true });
  const file = join(s.budget.dataDir, "local-id", "metadata.json");
  writeFileSync(file, JSON.stringify({ id: "local-id", groupId: s.budget.syncId, lastUploaded: "2020-01-01" }));
  let seen;
  s.api.downloadBudget = async () => void (seen = JSON.parse(readFileSync(file, "utf8")).lastUploaded);
  await s.run(async () => "ok");
  assert.notEqual(seen, "2020-01-01");
  assert.match(seen, /^\d{4}-\d{2}-\d{2}$/);
  s.done();
});

test("an existing cache folder open to others is made private", async () => {
  const s = setup();
  mkdirSync(s.budget.dataDir);
  chmodSync(s.budget.dataDir, 0o755);
  await s.run(async () => "a");
  assert.equal(statSync(s.budget.dataDir).mode & 0o777, 0o700);
  s.done();
});

test("a failed open is retried by the next call", async () => {
  const s = setup({ failInit: 1 });
  await assert.rejects(s.run(async () => "x"), /server offline/);
  assert.equal(await s.run(async () => "ok"), "ok");
  assert.equal(s.calls.init, 2);
  s.done();
});

const coded = (message, code) => Object.assign(new Error(message), { code });

test("a key refused at login says to replace it; one refused after login names what ends a key that worked", async () => {
  const atLogin = setup({ failInit: 1, initError: coded("Authentication failed: invalid or expired session token", "token-expired") });
  await assert.rejects(atLogin.run(async () => "x"), /^Error: Actual refused the API key: create a new one/);
  atLogin.done();

  // Actual's text for a sync refused with "unauthorized" (getSyncError's fallback), as seen with a revoked key
  const later = setup({ failSync: [2], syncError: coded('We had an unknown problem opening "0436cc0f".', "unauthorized") });
  assert.equal(await later.run(async () => "ok"), "ok");
  const e = await later.run(async () => "x").catch((x) => x);
  assert.match(e.message, /^Actual accepted the API key at login but refused it later: the key was deleted \(in Settings; switching the server's OpenID setting deletes every key/);
  assert.match(e.message, /ACTUAL_SYNC_ID.*ACTUAL_API_KEY.*restart this server: it keeps the key it started with.*Actual's reason: unauthorized$/);
  assert.doesNotMatch(e.message, /unknown problem/);
  later.done();
});

test("parallel calls refused after login all say so, even when the next open has already started", async () => {
  const s = setup();
  let opens = 0;
  // later opens log in slowly, so the next queued open is still between its start and init when the answer is written
  s.api.init = async () => {
    if (++opens > 1) await new Promise((r) => setTimeout(r, 20));
  };
  s.api.downloadBudget = async () => {
    throw coded('We had an unknown problem opening "local-id".', "unauthorized");
  };
  const answers = await Promise.all([1, 2, 3].map(() => s.run(async () => "x").catch((e) => e.message)));
  for (const a of answers) assert.match(a, /^Actual accepted the API key at login but refused it later/);
  s.done();
});

test("a refusal after login, then a retry refused at login, reads as refused at login", async () => {
  const s = setup();
  let opens = 0;
  s.api.init = async () => {
    if (++opens === 2) throw coded("Authentication failed: invalid or expired session token", "token-expired");
  };
  s.api.downloadBudget = async () => {
    throw coded('We had an unknown problem opening "local-id".', "unauthorized");
  };
  await assert.rejects(s.run(async () => "x"), /^Error: Actual accepted the API key at login/);
  await assert.rejects(s.run(async () => "x"), /^Error: Actual refused the API key: create a new one/);
  s.done();
});

test("a write syncs again only when it wrote something", async () => {
  const s = setup();
  for (const status of ["preview", "unchanged", "not_written"]) await s.run(async () => ({ status }), { write: true });
  assert.equal(s.calls.sync, 3);
  await s.run(async () => ({ status: "written" }), { write: true });
  assert.equal(s.calls.sync, 5);
  s.done();
});

test("a sync failing after a write is a warning on the written answer, not an error; never on a preview", async () => {
  const s = setup({ failSync: [2, 4] });
  const w = await s.run(async () => ({ status: "written" }), { write: true });
  assert.equal(w.status, "written");
  assert.match(w.sync_warning, /Written locally, not yet synced.*network down.*Do not add it again/);
  const p = await s.run(async () => ({ status: "preview" }), { write: true });
  assert.equal(p.sync_warning, undefined);
  s.done();
});

test("a call the client cancelled while queued never runs", async () => {
  const s = setup();
  const ctl = new AbortController();
  ctl.abort();
  let ran = false;
  await assert.rejects(s.run(async () => (ran = true), { signal: ctl.signal }), /Cancelled by the client before it ran/);
  assert.equal(ran, false);
  assert.equal(s.calls.sync, 0);
  s.done();
});

test("a stuck call times out with advice; a write warns it may still land", async () => {
  const s = setup({ timeoutMs: 20 });
  let release;
  const stuck = s.run(() => new Promise((r) => (release = r)), { write: true });
  await assert.rejects(stuck, /No answer within 0.02 s.*A write may still be applied/);
  await assert.rejects(s.run(async () => "late"), /No answer within 0.02 s.*Try again later/);
  release({ status: "preview" });
  s.done();
});

test("stop waits for the running call, then closes an opened budget; an unopened one is left alone", async () => {
  const unopened = setup();
  await unopened.stop();
  assert.equal(unopened.calls.shutdown, 0);
  unopened.done();

  const s = setup();
  const order = [];
  const call = s.run(async () => {
    await new Promise((r) => setTimeout(r, 10));
    order.push("call");
  });
  await Promise.all([call, s.stop().then(() => order.push("stop"))]);
  assert.deepEqual(order, ["call", "stop"]);
  assert.equal(s.calls.shutdown, 1);
  s.done();
});

test("a call cancelled with a reason is still reported as cancelled", async () => {
  const s = setup();
  const ctl = new AbortController();
  ctl.abort("user pressed stop");
  await assert.rejects(s.run(async () => "x", { signal: ctl.signal }), /Cancelled by the client before it ran/);
  s.done();
});

test("a call queued after stop is refused, not run on the closed budget", async () => {
  const s = setup();
  await s.run(async () => "open");
  const stopped = s.stop();
  await assert.rejects(s.run(async () => "late"), /shutting down/);
  await stopped;
  assert.deepEqual(s.calls, { init: 1, download: 1, sync: 1, shutdown: 1 });
  s.done();
});

async function client(server) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), c.connect(b)]);
  return c;
}

test("over MCP: read-only hides the write tools; a tool answers JSON, a failure is isError with the fix", async () => {
  const ro = setup({ readOnly: true, failInit: 1 });
  const c = await client(ro.buildServer());
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("actual_accounts") && names.includes("actual_snapshot"));
  assert.ok(!names.some((n) => n.startsWith("actual_add_") || n.startsWith("actual_set_") || n === "actual_create_rule"));
  const failed = await c.callTool({ name: "actual_accounts", arguments: {} });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /server offline/);
  const ok = await c.callTool({ name: "actual_accounts", arguments: {} });
  assert.equal(JSON.parse(ok.content[0].text).accounts.length, 0);
  await c.close();
  ro.done();

  const rw = setup();
  const c2 = await client(rw.buildServer());
  assert.ok((await c2.listTools()).tools.some((t) => t.name === "actual_add_transaction"));
  await c2.close();
  rw.done();
});
