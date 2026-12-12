import { test } from "node:test";
import assert from "node:assert/strict";
import { pickLogin, startupMissing, explainError } from "./auth.js";

const base = { ACTUAL_SERVER_URL: "u", ACTUAL_SYNC_ID: "s" };

test("API key wins over token over password, and is passed as sessionToken", () => {
  const all = { ...base, ACTUAL_API_KEY: "k", ACTUAL_SESSION_TOKEN: "t", ACTUAL_PASSWORD: "p" };
  assert.deepEqual(pickLogin(all), { method: "API key", env: "ACTUAL_API_KEY", auth: { sessionToken: "k" } });
  delete all.ACTUAL_API_KEY;
  assert.deepEqual(pickLogin(all), { method: "session token", env: "ACTUAL_SESSION_TOKEN", auth: { sessionToken: "t" } });
  delete all.ACTUAL_SESSION_TOKEN;
  assert.deepEqual(pickLogin(all), { method: "password", env: "ACTUAL_PASSWORD", auth: { password: "p" } });
  assert.equal(pickLogin(base), undefined);
});

test("startup names what is missing", () => {
  assert.deepEqual(startupMissing({}), ["ACTUAL_SERVER_URL", "ACTUAL_SYNC_ID", "one of ACTUAL_API_KEY, ACTUAL_SESSION_TOKEN or ACTUAL_PASSWORD"]);
  assert.deepEqual(startupMissing({ ...base, ACTUAL_PASSWORD: "p" }), []);
  assert.deepEqual(startupMissing({ ...base, ACTUAL_API_KEY: "k" }), []);
});

const err = (message, code) => Object.assign(new Error(message), { code });

test("auth refusals name the method and the fix, and keep Actual's message", () => {
  const m = "Authentication failed: invalid or expired session token";
  assert.equal(explainError("API key", err(m, "token-expired")), `Actual refused the API key: create a new one in Actual › Settings › General › Security › API keys and update ACTUAL_API_KEY in your MCP client's config for this server. Actual said: ${m}`);
  assert.match(explainError("session token", err(m, "token-expired")), /^Actual refused the session token: it may have expired; .*ACTUAL_SESSION_TOKEN.*Actual said: Authentication failed/);
  const p = explainError("password", err("Authentication failed: invalid-password", "invalid-password"));
  assert.match(p, /^Actual refused the password: .*ACTUAL_PASSWORD.*only accepts an API key or a session token\. Actual said: Authentication failed: invalid-password$/);
  for (const code of ["unauthorized", "not-logged-in"]) assert.match(explainError("API key", err("x", code)), /^Actual refused the API key/);
});

test("the code decides first: a non-auth code is never a refused credential", () => {
  const u = "Authentication failed: server offline or unreachable";
  assert.equal(explainError("API key", err(u, "network-failure")), u);
  // even a message that sounds like auth, with a non-auth code
  assert.equal(explainError("API key", err("Authentication failed: invalid-password", "network-failure")), "Authentication failed: invalid-password");
  const e = "EACCES: permission denied, mkdir '/home/x/budget'";
  assert.equal(explainError("password", err(e, "EACCES")), e);
  assert.equal(explainError("password", new Error(e)), e);
});

test("without a code, only the library's own auth wording counts", () => {
  assert.match(explainError("API key", "Authentication failed: invalid or expired session token"), /^Actual refused the API key/);
  assert.match(explainError("password", "Authentication failed: invalid-password"), /^Actual refused the password/);
  for (const m of ["Authentication failed: server offline or unreachable", "boom", "permission denied"]) assert.equal(explainError("API key", m), m);
});

test("Could not get remote files reads as a scope problem for the method", () => {
  const e = err("Could not get remote files", "network-failure");
  assert.equal(explainError("API key", e), "Actual refused the budget list for the API key: it may belong to another budget or have been revoked; check ACTUAL_SYNC_ID or create a key for this budget. Actual said: Could not get remote files");
  assert.match(explainError("session token", e), /^Actual refused the budget list for the session token: .*Actual said: Could not get remote files$/);
  assert.match(explainError("password", e), /^Actual refused the budget list for the password: /);
});

test("after a login Actual accepted, a refusal names what ends a working credential and quotes the reason code", () => {
  const e = err('We had an unknown problem opening "0436cc0f".', "unauthorized");
  const later = { loggedIn: true };
  assert.equal(explainError("API key", e, later), "Actual accepted the API key at login but refused it later: the key was deleted (in Settings; switching the server's OpenID setting deletes every key, changing the server password every key of the password login), the budget it is for was deleted or is no longer open to your user, or your user was disabled. Check in Actual that the budget with ACTUAL_SYNC_ID still exists, then create a key for it in Actual › Settings › General › Security › API keys and update ACTUAL_API_KEY in your MCP client's config for this server. If you already did, restart this server: it keeps the key it started with. Actual's reason: unauthorized");
  assert.match(explainError("session token", err("x", "token-expired"), later), /^Actual accepted the session token at login but refused it later: .*ACTUAL_SESSION_TOKEN.*Actual's reason: token-expired$/);
  assert.match(explainError("password", err("x", "unauthorized"), later), /^Actual accepted the password at login but refused it later: .*restart this server.*Actual's reason: unauthorized$/);
  // without a code, the library's own auth wording is quoted as it is
  assert.match(explainError("API key", "Authentication failed: unauthorized", later), /Actual's reason: Authentication failed: unauthorized$/);
  // not an auth refusal: unchanged after login too
  assert.equal(explainError("API key", err("network down", "network-failure"), later), "network down");
  // without loggedIn, the refusal reads as before
  assert.match(explainError("API key", e), /^Actual refused the API key: create a new one/);
});
