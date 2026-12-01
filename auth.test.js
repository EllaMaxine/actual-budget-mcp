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

test("auth refusals name the method and the fix, and keep Actual's message", () => {
  const m = "Authentication failed: invalid or expired session token";
  assert.equal(explainError("API key", m), `Actual refused the API key: create a new one in Actual › Settings › Security › API keys and enter it in Accounts. Actual said: ${m}`);
  assert.match(explainError("session token", m), /^Actual refused the session token: it may have expired; .*Actual said: Authentication failed/);
  const p = explainError("password", "Authentication failed: invalid-password");
  assert.match(p, /^Actual refused the password: .*only accepts an API key or a session token\. Actual said: Authentication failed: invalid-password$/);
  assert.match(explainError("API key", "unauthorized"), /^Actual refused the API key/);
});

test("other errors pass through unchanged", () => {
  for (const m of ["Authentication failed: server offline or unreachable", "Could not get remote files", "boom"])
    assert.equal(explainError("API key", m), m);
});
