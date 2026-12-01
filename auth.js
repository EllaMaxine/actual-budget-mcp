// Login choice and error wording. Pure, imports nothing; credential values never appear in any text here.
export const METHODS = [
  { method: "API key", env: "ACTUAL_API_KEY", init: "sessionToken" }, // Actual passes an API key as the session token
  { method: "session token", env: "ACTUAL_SESSION_TOKEN", init: "sessionToken" },
  { method: "password", env: "ACTUAL_PASSWORD", init: "password" },
];

export function startupMissing(env) {
  const missing = ["ACTUAL_SERVER_URL", "ACTUAL_SYNC_ID"].filter((k) => !env[k]);
  if (!METHODS.some((m) => env[m.env])) missing.push("one of ACTUAL_API_KEY, ACTUAL_SESSION_TOKEN or ACTUAL_PASSWORD");
  return missing;
}

// The first method that is set wins. Returns {method, env, auth} where auth is the credential part of init's options.
export function pickLogin(env) {
  const m = METHODS.find((x) => env[x.env]);
  return m && { method: m.method, env: m.env, auth: { [m.init]: env[m.env] } };
}

const FIX = {
  "API key": "create a new one in Actual › Settings › Security › API keys and enter it in Accounts",
  "session token": "it may have expired; log in to Actual again, copy the new session token and enter it in Accounts",
  password: "check it in Accounts; a server that logs in with OpenID only accepts an API key or a session token",
};

const REFUSED = /unauthori[sz]ed|forbidden|token-expired|invalid-token|invalid-password|not-logged-in|permission|Authentication failed/i;
const NOT_AUTH = /offline or unreachable|network-failure/i;

export function explainError(method, message) {
  if (!method || !REFUSED.test(message) || NOT_AUTH.test(message)) return message;
  return `Actual refused the ${method}: ${FIX[method]}. Actual said: ${message}`;
}
