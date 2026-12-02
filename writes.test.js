// The write tools against Actual's real engine: a throwaway local budget in a temp dir, no server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { day } from "./common.js";
import { confirmToken, gate, readOnly } from "./writes.js";
import * as addTransaction from "./add-transaction.js";
import * as addTransfer from "./add-transfer.js";
import * as setCategory from "./set-category.js";
import * as setBudget from "./set-budget.js";
import * as createRule from "./create-rule.js";

// --- pure parts

test("read-only switch: on, off, and a typo stays read-only", () => {
  for (const v of ["1", "true", "YES", " on "]) assert.deepEqual(readOnly(v), { readOnly: true });
  for (const v of [undefined, "", "0", "false", "No", "off"]) assert.deepEqual(readOnly(v), { readOnly: false });
  const typo = readOnly("ja");
  assert.equal(typo.readOnly, true);
  assert.match(typo.warning, /ACTUAL_READ_ONLY="ja"/);
});

test("gate: a preview hands out a token; only that token lets the write through", () => {
  const plan = { a: 1 };
  const p = gate("t", plan, undefined, { x: 1 });
  assert.equal(p.status, "preview");
  assert.equal(p.confirm, confirmToken("t", plan));
  assert.match(p.next, /call t again with the same arguments and confirm: "[0-9a-f]{16}"/);
  assert.equal(gate("t", plan, p.confirm, {}), null);
  assert.notEqual(confirmToken("t", { a: 2 }), p.confirm);
  assert.notEqual(confirmToken("u", plan), p.confirm);
  const unkeyed = createHash("sha256").update(JSON.stringify(["t", plan])).digest("hex").slice(0, 16);
  assert.notEqual(gate("t", plan, unkeyed, {}), null, "a token cannot be computed from the plan alone");
  const stale = gate("t", { a: 2 }, p.confirm, {});
  assert.match(stale.stale, /changed since that preview/);
  assert.notEqual(stale.confirm, p.confirm);
});

// --- the real engine

let api;
let dir;
const ids = {};
const today = new Date();
const date = day(today);
const month = date.slice(0, 7);
const tx = async (account) => api.getTransactions(account, "1970-01-01", "2999-12-31");

before(async () => {
  for (const m of ["log", "info", "warn", "debug"]) console[m] = () => {};
  api = await import("@actual-app/api");
  dir = mkdtempSync(join(tmpdir(), "actual-budget-mcp-test-"));
  await api.init({ dataDir: dir, verbose: false });
  await api.runImport("test", async () => {
    ids.giro = await api.createAccount({ name: "Giro", offbudget: false }, 0);
    ids.cash = await api.createAccount({ name: "Cash", offbudget: false }, 0);
    ids.spar = await api.createAccount({ name: "Spar", offbudget: true }, 0);
    ids.old = await api.createAccount({ name: "Old", offbudget: false }, 0);
    const g = await api.createCategoryGroup({ name: "Everyday" });
    ids.food = await api.createCategory({ name: "Food", group_id: g });
    ids.fun = await api.createCategory({ name: "Fun", group_id: g });
    ids.rewe = await api.createPayee({ name: "REWE" });
  });
  // closing an account without transactions deletes it, so give it some that add up to zero
  await api.addTransactions(ids.old, [{ date: "2026-01-01", amount: 100 }, { date: "2026-01-02", amount: -100 }]);
  await api.closeAccount(ids.old);
  ids.income = (await api.getCategories()).find((c) => c.is_income).id;
});

after(async () => {
  await api?.shutdown();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("add transaction: written with its id; the same again needs a confirm", async () => {
  const args = { account: "giro", amount: -4210, date, payee: "rewe", category: "Food", notes: "milk" };
  const r = await addTransaction.run(api, args, today);
  assert.equal(r.status, "written");
  assert.deepEqual({ ...r.transaction, id: undefined }, {
    id: undefined, date, amount: { cents: -4210, text: "-42.10" }, account: "Giro", account_id: ids.giro,
    payee: "REWE", payee_id: ids.rewe, category: "Food", category_id: ids.food, notes: "milk",
  });
  assert.ok((await tx(ids.giro)).some((t) => t.id === r.transaction.id));

  const again = await addTransaction.run(api, args, today);
  assert.equal(again.status, "preview");
  assert.deepEqual(again.possible_duplicates.map((t) => t.id), [r.transaction.id]);
  assert.equal((await tx(ids.giro)).length, 1, "a preview writes nothing");
  const forced = await addTransaction.run(api, { ...args, confirm: again.confirm }, today);
  assert.equal(forced.status, "written");
  assert.deepEqual(forced.added_despite, [r.transaction.id]);
  assert.equal((await tx(ids.giro)).length, 2);
});

test("add transaction: a new payee is created only after a confirm, similar ones are shown", async () => {
  const args = { account: "Cash", amount: -999, date, payee: "Rewe Markt" };
  const p = await addTransaction.run(api, args, today);
  assert.equal(p.status, "preview");
  assert.equal(p.new_payee, "Rewe Markt");
  assert.deepEqual(p.similar_payees, [{ id: ids.rewe, name: "REWE" }]);
  assert.equal((await api.getPayees()).some((x) => x.name === "Rewe Markt"), false);
  const w = await addTransaction.run(api, { ...args, confirm: p.confirm }, today);
  assert.equal(w.status, "written");
  assert.equal(w.payee_created, true);
  assert.equal(w.transaction.payee, "Rewe Markt");
});

test("add transaction: refuses an account as payee, a category off budget, a closed account", async () => {
  await assert.rejects(addTransaction.run(api, { account: "Giro", amount: -1, payee: "Spar" }, today), /actual_add_transfer/);
  await assert.rejects(addTransaction.run(api, { account: "Spar", amount: -1, category: "Food" }, today), /off budget/);
  await assert.rejects(addTransaction.run(api, { account: "Old", amount: -1 }, today), /closed/);
  await assert.rejects(addTransaction.run(api, { account: "Nope", amount: -1 }, today), /actual_accounts lists them/);
});

test("add transaction: a payee named like an account is the payee, not a transfer", async () => {
  const cashPayee = await api.createPayee({ name: "cash" });
  const r = await addTransaction.run(api, { account: "Giro", amount: -5, date, payee: "Cash" }, today);
  assert.equal(r.status, "written");
  assert.equal(r.transaction.payee_id, cashPayee);
  const [row] = (await tx(ids.giro)).filter((t) => t.id === r.transaction.id);
  assert.equal(row.transfer_id, null);
  await api.deletePayee(cashPayee);
});

test("add transaction: a rule that moves the date is reported, not an error; a payee name is trimmed", async () => {
  const rule = await api.createRule({ stage: null, conditionsOp: "and", conditions: [{ field: "notes", op: "is", value: "backdate" }],
    actions: [{ op: "set", field: "date", value: "2026-01-15" }] });
  const r = await addTransaction.run(api, { account: "Giro", amount: -77, date, payee: " rewe ", notes: "backdate" }, today);
  assert.equal(r.status, "written");
  assert.equal(r.transaction.date, "2026-01-15");
  assert.equal(r.transaction.payee_id, ids.rewe);
  assert.deepEqual(r.changed_by_rules, ["date"]);
  await api.deleteRule(rule.id);
});

test("add transfer: both sides, linked; a category only when it leaves the budget", async () => {
  const r = await addTransfer.run(api, { from_account: "Giro", to_account: "Spar", amount: 10000, date, category: "Fun" }, today);
  assert.equal(r.status, "written");
  assert.deepEqual([r.from.amount.cents, r.from.account, r.from.category, r.to.amount.cents, r.to.account], [-10000, "Giro", "Fun", 10000, "Spar"]);
  const [out] = (await tx(ids.giro)).filter((t) => t.id === r.from.id);
  assert.equal(out.transfer_id, r.to.id);

  await assert.rejects(addTransfer.run(api, { from_account: "Giro", to_account: "Cash", amount: 1, category: "Fun" }, today), /only applies/);
  await assert.rejects(addTransfer.run(api, { from_account: "Giro", to_account: "giro", amount: 1 }, today), /same account/);
  const again = await addTransfer.run(api, { from_account: "Giro", to_account: "Spar", amount: 10000, date, category: "Fun" }, today);
  assert.equal(again.status, "preview");
  assert.deepEqual(again.possible_duplicates.map((t) => t.id), [r.from.id]);
});

test("set category: preview first, then exactly that change; the old category is kept for an undo", async () => {
  const a = await addTransaction.run(api, { account: "Cash", amount: -111, date, payee: "REWE", category: "Food" }, today);
  const b = await addTransaction.run(api, { account: "Cash", amount: -222, date, payee: "REWE" }, today);
  const ids2 = [a.transaction.id, b.transaction.id];
  const p = await setCategory.run(api, { transactions: ids2, category: "fun" });
  assert.equal(p.status, "preview");
  assert.deepEqual(p.would_change.map((t) => [t.category_before, t.category]), [["Food", "Food"], [null, null]]);
  assert.equal(p.category_after, "Fun");
  assert.equal((await tx(ids.cash)).find((t) => t.id === a.transaction.id).category, ids.food, "a preview writes nothing");

  const w = await setCategory.run(api, { transactions: ids2, category: "fun", confirm: p.confirm });
  assert.equal(w.status, "written");
  assert.deepEqual(w.changed.map((t) => [t.id, t.category, t.category_before]), [[a.transaction.id, "Fun", "Food"], [b.transaction.id, "Fun", null]]);
  const again = await setCategory.run(api, { transactions: ids2, category: ids.fun });
  assert.equal(again.status, "unchanged");

  const undo = await setCategory.run(api, { transactions: [a.transaction.id], category: "Food" });
  await setCategory.run(api, { transactions: [a.transaction.id], category: "Food", confirm: undo.confirm });
  assert.equal((await tx(ids.cash)).find((t) => t.id === a.transaction.id).category, ids.food);
});

test("set category: a token goes stale when the transaction changed since the preview", async () => {
  const a = await addTransaction.run(api, { account: "Cash", amount: -333, date, payee: "REWE", category: "Food" }, today);
  const p = await setCategory.run(api, { transactions: [a.transaction.id], category: null });
  await api.updateTransaction(a.transaction.id, { category: ids.fun }); // someone changes it in the app meanwhile
  const r = await setCategory.run(api, { transactions: [a.transaction.id], category: null, confirm: p.confirm });
  assert.equal(r.status, "preview");
  assert.match(r.stale, /changed since that preview/);
  assert.equal((await tx(ids.cash)).find((t) => t.id === a.transaction.id).category, ids.fun);
});

test("set category: refuses splits, on-budget transfers, unknown ids, all or nothing", async () => {
  const keep = await addTransaction.run(api, { account: "Cash", amount: -444, date, payee: "REWE", category: "Food" }, today);
  const split = crypto.randomUUID();
  await api.addTransactions(ids.cash, [{ id: split, date, amount: -300, subtransactions: [{ amount: -100, category: ids.food }, { amount: -200 }] }]);
  await assert.rejects(setCategory.run(api, { transactions: [keep.transaction.id, split], category: "Fun" }), /is a split; change its parts/);
  const t = await addTransfer.run(api, { from_account: "Giro", to_account: "Cash", amount: 50, date }, today);
  await assert.rejects(setCategory.run(api, { transactions: [t.from.id], category: "Fun" }), /two on-budget accounts/);
  await assert.rejects(setCategory.run(api, { transactions: ["nope"], category: "Fun" }), /No transaction with the id nope/);
  assert.equal((await tx(ids.cash)).find((x) => x.id === keep.transaction.id).category, ids.food);
});

test("set budget amount: preview, then written; unchanged needs no confirm", async () => {
  const p = await setBudget.run(api, { category: "Food", amount: 45000, month }, today);
  assert.equal(p.status, "preview");
  assert.deepEqual([p.budgeted_before.cents, p.budgeted_after.cents, p.difference.cents], [0, 45000, 45000]);
  const w = await setBudget.run(api, { category: "Food", amount: 45000, confirm: p.confirm }, today);
  assert.equal(w.status, "written");
  assert.equal(w.budgeted_now.cents, 45000);
  const cat = (await api.getBudgetMonth(month)).categoryGroups.flatMap((g) => g.categories ?? []).find((c) => c.id === ids.food);
  assert.equal(cat.budgeted, 45000);
  assert.equal((await setBudget.run(api, { category: "Food", amount: 45000 }, today)).status, "unchanged");
});

test("set budget amount: refuses income in an envelope budget and months Actual does not have", async () => {
  await assert.rejects(setBudget.run(api, { category: ids.income, amount: 1 }, today), /income category/);
  await assert.rejects(setBudget.run(api, { category: "Food", amount: 1, month: "1990-01" }, today), /no budget for 1990-01/);
});

test("create rule: by payee or by text; the same condition again needs a confirm; it applies to new transactions", async () => {
  await assert.rejects(createRule.run(api, { category: "Food" }), /exactly one of payee or text/);
  await assert.rejects(createRule.run(api, { category: "Food", payee: "REWE", text: "x" }), /exactly one/);
  await assert.rejects(createRule.run(api, { category: "Food", payee: "Lidl" }), /No payee .* use text/);
  await assert.rejects(createRule.run(api, { category: "Food", payee: "Spar" }), /is an account/);
  const r = await createRule.run(api, { category: "Fun", text: "kino" });
  assert.equal(r.status, "written");
  assert.deepEqual(r.rule.condition, { field: "imported_payee", op: "contains", value: "kino" });
  const byPayee = await createRule.run(api, { category: "Food", payee: "rewe" });
  assert.deepEqual(byPayee.rule.condition, { field: "payee", op: "is", value: "REWE", payee_id: ids.rewe });

  const dup = await createRule.run(api, { category: "Food", text: "KINO" });
  assert.equal(dup.status, "preview");
  assert.deepEqual(dup.rules_with_this_condition, [{ id: r.rule.id, sets: [{ field: "category", value: "Fun" }] }]);
  const n = (await api.getRules()).length;
  const forced = await createRule.run(api, { category: "Food", text: "KINO", confirm: dup.confirm });
  assert.equal(forced.status, "written");
  assert.equal((await api.getRules()).length, n + 1);

  const viaRule = await addTransaction.run(api, { account: "Giro", amount: -1200, date, payee: "REWE" }, today);
  assert.equal(viaRule.transaction.category, "Food");
  assert.deepEqual(viaRule.changed_by_rules, ["category"]);
});

test("set category: a transfer whose other side cannot be read is refused, not let through", async () => {
  const t1 = { id: "t1", account: "a1", amount: -100, date: "2026-12-01", transfer_id: "gone", category: null };
  const stub = {
    getPreferences: async () => ({}),
    getAccounts: async () => [{ id: "a1", name: "Giro", offbudget: false }],
    getPayees: async () => [],
    getCategories: async () => [{ id: "c1", name: "Fun" }],
    q: () => ({ filter(f) { this.ids = f.id.$oneof; return this; }, select() { return this; }, options() { return this; } }),
    aqlQuery: async (q) => ({ data: q.ids.includes("t1") ? [t1] : [] }),
  };
  await assert.rejects(setCategory.run(stub, { transactions: ["t1"], category: "Fun" }), /other side cannot be read/);
});
