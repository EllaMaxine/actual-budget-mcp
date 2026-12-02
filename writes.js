// Shared by the write tools: the confirm step, transactions by id, the read-only switch. Pure apart from the api calls passed in.
import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "./common.js";

// ACTUAL_READ_ONLY: 1/true/yes/on hides the write tools; unset, empty, 0/false/no/off shows them.
// Any other value also hides them (a typo must not switch writes on) and says so.
export function readOnly(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (["", "0", "false", "no", "off"].includes(v)) return { readOnly: false };
  if (["1", "true", "yes", "on"].includes(v)) return { readOnly: true };
  return { readOnly: true, warning: `ACTUAL_READ_ONLY="${value}" is not 1/true/yes/on or 0/false/no/off; write tools stay hidden` };
}

// The token a preview hands out: an HMAC of the tool and everything the write depends on (the request and the data it changes),
// so a confirm only applies the change that was previewed, and goes stale when the budget changes in between. The key is random
// per process, so a token can only come from a preview (not be computed from the plan), and tokens end with a restart.
const KEY = randomBytes(32);
export const confirmToken = (tool, plan) => createHmac("sha256", KEY).update(JSON.stringify([tool, plan])).digest("hex").slice(0, 16);

// Returns null when confirm matches the plan (go ahead and write), otherwise the preview answer: nothing written, and how to apply.
export function gate(tool, plan, confirm, preview) {
  const token = confirmToken(tool, plan);
  if (confirm === token) return null;
  return {
    status: "preview",
    ...preview,
    ...(confirm ? { stale: "The confirm token does not match this change: the request or the budget changed since that preview. This is a fresh preview." } : {}),
    confirm: token,
    next: `Nothing is written yet. To apply exactly this, call ${tool} again with the same arguments and confirm: "${token}".`,
  };
}

// Transactions (split parents and parts too) by id, in one query, as a Map; ids Actual does not have are left out.
export async function findById(api, ids) {
  if (!ids.length) return new Map();
  const { data } = await api.aqlQuery(api.q("transactions").filter({ id: { $oneof: ids } }).select("*").options({ splits: "all" }));
  return new Map(data.map((t) => [t.id, t]));
}

// Transactions by id, in the order asked; throws naming any id Actual does not have.
export async function transactionsById(api, ids) {
  const byId = await findById(api, ids);
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`No transaction with the id ${missing.join(", ")}. actual_transactions finds them.`);
  return ids.map((id) => byId.get(id));
}

// One transaction just written, as stored (rules may have changed it, its date too), or null.
export async function readBack(api, id) {
  const { data } = await api.aqlQuery(api.q("transactions").filter({ id }).select("*").options({ splits: "all" }));
  return data[0] ?? null;
}

// Transactions already in the account on that day with that amount (a split counts by its total).
export async function sameDayAmount(api, account, date, amount) {
  return (await api.getTransactions(account, date, date)).filter((t) => t.amount === amount);
}

// A payee for a new transaction or a rule, by id or own name (any case). Transfer payees are left out (Actual names them after their
// account, so a payee and an account may share a name): {payee}, {account} when it names an account instead, or {unknown} for a new name.
export function findPayee(payees, accounts, idOrName) {
  const own = payees.filter((p) => !p.transfer_acct);
  const name = idOrName.trim();
  const want = name.toLowerCase();
  if (own.some((p) => p.id === name || p.name?.toLowerCase() === want)) return { payee: lookup(own, name, "payee", "actual_payees") };
  const transfer = payees.find((p) => p.transfer_acct && p.id === name);
  const account = accounts.find((a) => a.id === name || a.id === transfer?.transfer_acct || a.name.toLowerCase() === want);
  if (account) return { account };
  return { unknown: name };
}

// An open account by id or name.
export function openAccount(accounts, idOrName) {
  const a = lookup(accounts, idOrName, "account", "actual_accounts");
  if (a.closed) throw new Error(`The account "${a.name}" is closed; reopen it in Actual first.`);
  return a;
}

// Name maps for describing transactions: account, payee (a transfer payee by its account) and category names by id.
export async function names(api) {
  const accounts = await api.getAccounts();
  const account = new Map(accounts.map((a) => [a.id, a.name]));
  const payees = await api.getPayees();
  const payee = new Map(payees.map((p) => [p.id, p.name || account.get(p.transfer_acct) || null]));
  const categories = await api.getCategories();
  const category = new Map(categories.map((c) => [c.id, c.name]));
  return { accounts, payees, categories, account, payee, category };
}

// One transaction as the write tools answer it: names next to ids, amount as money.
export function describe(t, n, money) {
  return {
    id: t.id,
    date: t.date,
    amount: money(t.amount),
    account: n.account.get(t.account) ?? null,
    account_id: t.account ?? null,
    payee: n.payee.get(t.payee) ?? null,
    payee_id: t.payee ?? null,
    category: n.category.get(t.category) ?? null,
    category_id: t.category ?? null,
    notes: t.notes || null,
  };
}
