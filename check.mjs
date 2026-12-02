// Run by the person with their own env; prints counts and yes/no checks only, never values.
//   ACTUAL_SERVER_URL=... ACTUAL_SYNC_ID=... (ACTUAL_API_KEY | ACTUAL_SESSION_TOKEN | ACTUAL_PASSWORD)=... node check.mjs
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Always read-only: the check runs against the person's real budget and must not be able to write to it.
const p = spawn("node", [fileURLToPath(new URL("./index.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ACTUAL_READ_ONLY: "1" } });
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

const listed = (await call(2, "tools/list", {})).result?.tools ?? [];
console.log("tools listed:", listed.length, "write tools among them (expect 0, the check runs read-only):", listed.filter((t) => !t.annotations?.readOnlyHint).length);

let nextId = 3;
// Calls a tool; answers its parsed JSON, or null after printing the error.
async function tool(name, args = {}) {
  const reply = await call(nextId++, "tools/call", { name, arguments: args });
  const r = reply.result ?? { isError: true, content: [{ text: `JSON-RPC error ${reply.error?.code}: ${reply.error?.message}` }] };
  const text = r.content?.[0]?.text ?? "";
  if (r.isError) console.log(`${name} isError: true\nerror message:`, text);
  return r.isError ? null : JSON.parse(text);
}
// Every row of a paged list tool, following next_offset; null if a page fails.
async function all(name, key) {
  const rows = [];
  for (let offset = 0; offset != null; ) {
    const page = await tool(name, { limit: 200, offset });
    if (!page) return null;
    rows.push(...page[key]);
    offset = page.next_offset;
  }
  return rows;
}
const yn = (b) => (b ? "yes" : "no");
// Money as the tools answer it: integer cents, and a text whose digits are exactly those cents.
const moneyOk = (m) => Number.isInteger(m?.cents) && m.text.replace(/\D/g, "").replace(/^0+/, "") === String(Math.abs(m.cents)).replace(/^0+/, "");
const moneyIn = (x) => (x && typeof x === "object" ? ("cents" in x && "text" in x ? [x] : Object.values(x).flatMap(moneyIn)) : []);

console.log("--- actual_snapshot");
const s = await tool("actual_snapshot");
if (s) {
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

console.log("--- actual_accounts");
const acc = await tool("actual_accounts", { include_closed: true });
if (acc) {
  console.log("accounts:", acc.accounts.length, "closed:", acc.accounts.filter((a) => a.closed).length, "currency set:", yn(acc.currency));
  console.log("every amount has integer cents and matching text:", yn(moneyIn(acc).every(moneyOk)));
  if (s) {
    const bal = new Map(s.accounts.map((a) => [a.id, a.balance]));
    console.log("balances match actual_snapshot:", yn(acc.accounts.length === s.accounts.length && acc.accounts.every((a) => bal.get(a.id) === a.balance.cents)));
    const sum = (off) => s.accounts.filter((a) => !a.closed && !!a.offbudget === off).reduce((n, a) => n + a.balance, 0);
    console.log("totals match the open accounts:", yn(acc.totals.on_budget.cents === sum(false) && acc.totals.off_budget.cents === sum(true)));
  }
}

console.log("--- actual_transactions");
const t1 = await tool("actual_transactions", { limit: 100 });
if (t1) {
  console.log("total:", t1.total, "first page:", t1.returned, "split parts on it:", t1.transactions.filter((t) => t.split_of).length);
  console.log("first page newest first:", yn(t1.transactions.every((t, i, a) => !i || a[i - 1].date >= t.date)));
  console.log("every amount has integer cents and matching text:", yn(moneyIn(t1.transactions).every(moneyOk)));
  console.log("rows with an account name:", t1.transactions.filter((t) => t.account).length, "of", t1.returned);
  if (s) {
    const sid = new Set(s.transactions.map((t) => t.id));
    console.log("total matches actual_snapshot:", yn(t1.total === s.transactions.length));
    console.log("every row is in actual_snapshot:", yn(t1.transactions.every((t) => sid.has(t.id))));
  }
  if (t1.next_offset != null) {
    const t2 = await tool("actual_transactions", { limit: 100, offset: t1.next_offset });
    const seen = new Set(t1.transactions.map((t) => t.id));
    if (t2) console.log("second page has no rows from the first:", yn(t2.transactions.every((t) => !seen.has(t.id))));
  }
}

console.log("--- actual_budget_month");
const bm = await tool("actual_budget_month");
if (bm) {
  const shown = bm.groups.flatMap((g) => g.categories);
  console.log("budget type:", bm.budget_type, "groups:", bm.groups.length, "categories shown:", shown.length, "left out as zero:", bm.zero_categories_left_out);
  console.log("every amount has integer cents and matching text:", yn(moneyIn(bm).every(moneyOk)));
  if (s) {
    console.log("shown + left out = all categories:", yn(shown.length + bm.zero_categories_left_out === s.categories.length));
    const budgeted = new Map(s.budgets.items.map((i) => [i.category, i.budgeted]));
    console.log("budgeted matches actual_snapshot:", yn(shown.every((c) => (c.budgeted?.cents ?? 0) === (budgeted.get(c.id) ?? 0))));
  }
}

console.log("--- actual_categories");
const cats = await all("actual_categories", "categories");
if (cats) {
  console.log("total:", cats.length, "hidden:", cats.filter((c) => c.hidden).length, "income:", cats.filter((c) => c.income).length);
  if (s) console.log("total matches actual_snapshot:", yn(cats.length === s.categories.length));
}

console.log("--- actual_payees");
const pays = await all("actual_payees", "payees");
if (pays) {
  const transfers = pays.filter((p) => p.transfer_account_id);
  console.log("total:", pays.length, "transfer payees:", transfers.length, "of them without a name of their own:", transfers.filter((p) => !p.name).length);
  // A payee's own name wins over an account name, so try an account no payee is named after.
  const own = new Set(pays.map((p) => p.name?.toLowerCase()).filter(Boolean));
  const tp = transfers.find((p) => p.transfer_account && !own.has(p.transfer_account.toLowerCase()));
  if (tp) {
    const byName = await tool("actual_transactions", { payee: tp.transfer_account, limit: 100 });
    if (byName) console.log("a transfer payee found by its account name:", yn(byName.transactions.every((t) => t.payee_id === tp.id)), "rows:", byName.total);
  }
}

console.log("--- resources and prompts");
const res = (await call(nextId++, "resources/list", {})).result?.resources ?? [];
for (const r of res) {
  const reply = await call(nextId++, "resources/read", { uri: r.uri });
  const text = reply.result?.contents?.[0]?.text;
  console.log(`${r.uri}:`, text ? `read, ${text.split("\n").length} lines, ${text.length} characters` : `error ${reply.error?.message}`);
}
const prompts = (await call(nextId++, "prompts/list", {})).result?.prompts ?? [];
for (const pr of prompts) {
  const reply = await call(nextId++, "prompts/get", { name: pr.name, arguments: {} });
  const text = reply.result?.messages?.[0]?.content?.text;
  console.log(`${pr.name}:`, text ? `built, ${text.split("\n").length} lines, ${text.length} characters` : `error ${reply.error?.message}`);
}

console.log("every stdout line was JSON:", allJson ? "yes" : "no");
p.kill();
