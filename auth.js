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

const WHERE = "update the variable where the bridge runs (in the assistant: Settings › Accounts)";
const FIX = {
  "API key": `create a new one in Actual › Settings › Security › API keys and ${WHERE.replace("the variable", "ACTUAL_API_KEY")}`,
  "session token": `it may have expired; log in to Actual again, copy the new session token and ${WHERE.replace("the variable", "ACTUAL_SESSION_TOKEN")}`,
  password: `check ACTUAL_PASSWORD (${WHERE.replace("update the variable", "update it")}); a server that logs in with OpenID only accepts an API key or a session token`,
};
const SCOPE = {
  "API key": "it may belong to another budget or have been revoked; check ACTUAL_SYNC_ID or create a key for this budget",
  "session token": "it may have expired, or the account may lack access to this budget; check ACTUAL_SYNC_ID or log in again",
  password: "the server may refuse the budget list; check ACTUAL_SYNC_ID and that this login may open the budget",
};

// Codes the library attaches (withErrorCode): these mean the login was refused. Others (network-failure, EACCES, ...) are not auth.
const AUTH_CODES = new Set(["token-expired", "unauthorized", "invalid-password", "not-logged-in"]);
// Fallback for an error without a code, matched on the library's own wording only.
const AUTH_TEXT = /^Authentication failed: (invalid or expired session token|invalid-password|token-expired|unauthorized|not-logged-in)/i;
const REMOTE_FILES = "Could not get remote files"; // download-budget: the server refused the file list

// err: the thrown Error (or {code, message}); a plain string is a message without a code.
export function explainError(method, err) {
  const message = typeof err === "string" ? err : (err?.message ?? String(err));
  const code = typeof err === "string" ? undefined : err?.code;
  if (!method) return message;
  if (message === REMOTE_FILES) return `Actual refused the budget list for the ${method}: ${SCOPE[method]}. Actual said: ${message}`;
  const refused = code ? AUTH_CODES.has(code) : AUTH_TEXT.test(message);
  return refused ? `Actual refused the ${method}: ${FIX[method]}. Actual said: ${message}` : message;
}
