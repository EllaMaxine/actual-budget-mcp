// Run by the person with their own env; prints counts and yes/no checks only, never values.
//   ACTUAL_SERVER_URL=... ACTUAL_SYNC_ID=... (ACTUAL_API_KEY | ACTUAL_SESSION_TOKEN | ACTUAL_PASSWORD)=... node check.mjs
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const p = spawn("node", [fileURLToPath(new URL("./index.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
let allJson = true;
const waiting = new Map();
createInterface({ input: p.stdout }).on("line", (l) => {
  let m;
  try { m = JSON.parse(l); } catch { allJson = false; return; }
  waiting.get(m.id)?.(m);
  waiting.delete(m.id);
});
p.on("exit", (c) => { if (waiting.size) { console.log(`bridge exited with code ${c} before answering`); process.exit(1); } });
const send = (o) => p.stdin.write(JSON.stringify(o) + "\n");
const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); send({ jsonrpc: "2.0", id, method, params }); });

await call(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "check", version: "0" } });
send({ jsonrpc: "2.0", method: "notifications/initialized" });
const reply = await call(2, "tools/call", { name: "actual_snapshot", arguments: {} });
const r = reply.result ?? { isError: true, content: [{ text: `JSON-RPC error ${reply.error?.code}: ${reply.error?.message}` }] };
const text = r.content?.[0]?.text ?? "";
console.log("isError:", !!r.isError);
if (r.isError) {
  console.log("error message:", text);
} else {
  const s = JSON.parse(text);
  const ids = new Set(s.accounts.map((a) => a.id));
  console.log("accounts:", s.accounts.length, "categories:", s.categories.length, "transactions:", s.transactions.length);
  const future = s.transactions.filter((t) => t.date > s.today).length;
  console.log("transactions dated after today (expect 0; Actual's own count may include these, the bridge leaves them out):", future);
  console.log("transfers with transfer_account:", s.transactions.filter((t) => t.transfer_account).length);
  console.log("rows without an account:", s.transactions.filter((t) => !t.account || !ids.has(t.account)).length);
  console.log("non-integer amounts:", s.transactions.filter((t) => !Number.isInteger(t.amount)).length);
  console.log("accounts with a null balance:", s.accounts.filter((a) => a.balance == null).length);
  console.log("budget items:", s.budgets.items.length);
}
console.log("every stdout line was JSON:", allJson ? "yes" : "no");
p.kill();
