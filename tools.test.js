import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { moneyFormat, page } from "./common.js";
import * as accounts from "./accounts.js";
import * as transactions from "./transactions.js";
import * as budgetMonth from "./budget-month.js";
import * as categories from "./categories.js";
import * as payees from "./payees.js";
import * as addTransaction from "./add-transaction.js";
import * as addTransfer from "./add-transfer.js";
import * as setCategory from "./set-category.js";
import * as setBudget from "./set-budget.js";
import * as createRule from "./create-rule.js";

const today = new Date(2026, 11, 1); // 2026-12-01, local
const EUR = { "flags.currency": "true", defaultCurrencyCode: "EUR", numberFormat: "dot-comma", currencySpaceBetweenAmountAndSymbol: "true" };

function stub(prefs = EUR, over = {}) {
  const calls = { getTransactions: [], getAccountBalance: [], getBudgetMonth: [] };
  const groups = [
    { id: "g1", name: "Everyday", is_income: false, hidden: false, categories: [
      { id: "c1", name: "Groceries", group_id: "g1", hidden: false },
      { id: "c2", name: "Fun", group_id: "g1", hidden: true }] },
    { id: "g2", name: "Income", is_income: true, hidden: false, categories: [{ id: "c3", name: "Pay", group_id: "g2", is_income: true }] },
  ];
  const tx = {
    a1: [
      { id: "t1", account: "a1", date: "2026-11-24", amount: -4210, payee: "p1", notes: "milk", category: "c1", sort_order: 1 },
      { id: "t2", account: "a1", date: "2026-11-25", amount: -5000, payee: "p2", notes: null, category: null, sort_order: 2 },
      { id: "t3", account: "a1", date: "2026-11-26", amount: -3000, payee: "p1", is_parent: true, category: null, sort_order: 3,
        subtransactions: [
          { id: "t3a", amount: -1000, category: "c1", notes: "bread", payee: null },
          { id: "t3b", amount: -2000, category: "c2" },
        ] },
      { id: "t4", account: "a1", date: "2026-11-24", amount: 250000, payee: "p3", category: "c3", sort_order: 5, imported_payee: "ACME GMBH SALARY" },
    ],
    a3: [{ id: "t5", account: "a3", date: "2026-11-20", amount: -700, payee: "p1", category: "c1" }],
  };
  const api = {
    calls,
    getPreferences: async () => prefs,
    getAccounts: async () => [
      { id: "a1", name: "Giro", offbudget: false, closed: false },
      { id: "a2", name: "Spar", offbudget: true, closed: true },
      { id: "a3", name: "Cash", offbudget: false, closed: false },
    ],
    getAccountBalance: async (id, cutoff) => {
      calls.getAccountBalance.push([id, cutoff]);
      return { a1: 123456, a2: 500000, a3: -700 }[id];
    },
    getCategoryGroups: async () => groups,
    getCategories: async () => groups.flatMap((g) => g.categories),
    getPayees: async () => [
      { id: "p1", name: "REWE", transfer_acct: null },
      { id: "p2", name: "Spar", transfer_acct: "a2" },
      { id: "p3", name: "ACME", transfer_acct: null },
    ],
    getTransactions: async (account, start, end) => {
      calls.getTransactions.push([account, start, end]);
      return (tx[account] ?? []).filter((t) => t.date >= start && t.date <= end);
    },
    getBudgetMonth: async (month) => {
      calls.getBudgetMonth.push(month);
      return {
        month, totalIncome: 250000, totalBudgeted: -45000, totalSpent: -12910, totalBalance: 32090, toBudget: 205000,
        categoryGroups: [
          { id: "g1", name: "Everyday", is_income: false, budgeted: 45000, spent: -12910, balance: 32090, categories: [
            { id: "c1", name: "Groceries", budgeted: 45000, spent: -12910, balance: 32090, carryover: false },
            { id: "c2", name: "Fun", hidden: true, budgeted: 0, spent: 0, balance: 0, carryover: false }] },
          { id: "g2", name: "Income", is_income: true, received: 250000, categories: [{ id: "c3", name: "Pay", received: 250000 }] },
        ],
      };
    },
    ...over,
  };
  return api;
}

// --- money text and paging

test("money: the budget's currency, separators and symbol position", async () => {
  const { currency, money } = await moneyFormat(stub());
  assert.equal(currency, "EUR");
  assert.deepEqual(money(-4210), { cents: -4210, text: "-42,10 €" });
  assert.equal(money(123456789).text, "1.234.567,89 €");
  assert.equal(money(0).text, "0,00 €");
});

test("money: an explicit symbol position wins, no space unless asked", async () => {
  const { money } = await moneyFormat(stub({ ...EUR, currencySymbolPosition: "before", currencySpaceBetweenAmountAndSymbol: "false" }));
  assert.equal(money(-4210).text, "-€42,10");
  const usd = await moneyFormat(stub({ "flags.currency": "true", defaultCurrencyCode: "USD", numberFormat: "comma-dot" }));
  assert.equal(usd.money(-123456).text, "-$1,234.56");
});

test("money: without preferences, Actual's own defaults for the currency", async () => {
  const eur = { "flags.currency": "true", defaultCurrencyCode: "EUR" };
  assert.equal((await moneyFormat(stub(eur))).money(-123456).text, "-1.234,56€");
  assert.equal((await moneyFormat(stub({ ...eur, numberFormat: "comma-dot" }))).money(-4210).text, "-42.10€");
  assert.equal((await moneyFormat(stub({ "flags.currency": "true", defaultCurrencyCode: "CHF" }))).money(-123456).text, "-CHF1’234.56");
  const unknown = await moneyFormat(stub({ "flags.currency": "true", defaultCurrencyCode: "XYZ" }));
  assert.deepEqual([unknown.currency, unknown.money(-4210).text], [null, "-42.10"]);
});

test("money: plain numbers when the currency feature is off or no currency is set", async () => {
  for (const [prefs, text] of [[{ ...EUR, "flags.currency": "false" }, "-1.234,56"], [{ numberFormat: "space-comma" }, "-1 234,56"], [{}, "-1,234.56"], [null, "-1,234.56"]]) {
    const { currency, money } = await moneyFormat(stub(prefs));
    assert.equal(currency, null);
    assert.equal(money(-123456).text, text);
  }
});

test("page: says where the next page starts, null on the last", () => {
  assert.deepEqual(page([1, 2, 3], 2, 0), { total: 3, offset: 0, returned: 2, next_offset: 2, items: [1, 2] });
  assert.deepEqual(page([1, 2, 3], 2, 2), { total: 3, offset: 2, returned: 1, next_offset: null, items: [3] });
  assert.equal(page([1], 5, 9).returned, 0);
});

// --- accounts

test("accounts: open ones with today's balance and totals, closed counted", async () => {
  const api = stub();
  const r = await accounts.run(api, {}, today);
  assert.deepEqual(r.accounts.map((a) => a.name), ["Giro", "Cash"]);
  assert.deepEqual(r.accounts[0], { id: "a1", name: "Giro", offbudget: false, closed: false, balance: { cents: 123456, text: "1.234,56 €" } });
  assert.equal(r.closed_not_shown, 1);
  assert.deepEqual(r.totals.on_budget, { cents: 122756, text: "1.227,56 €" });
  assert.equal(r.totals.off_budget.cents, 0);
  assert.equal(api.calls.getAccountBalance[0][1], today);
});

test("accounts: include_closed lists closed ones but keeps them out of the totals", async () => {
  const r = await accounts.run(stub(), { include_closed: true }, today);
  assert.equal(r.accounts.length, 3);
  assert.equal(r.closed_not_shown, 0);
  assert.equal(r.accounts[1].closed, true);
  assert.equal(r.totals.off_budget.cents, 0);
});

// --- transactions

test("transactions: newest first, splits as parts, names resolved next to ids", async () => {
  const api = stub();
  const r = await transactions.run(api, {}, today);
  assert.deepEqual(r.transactions.map((t) => t.id), ["t3a", "t3b", "t2", "t4", "t1", "t5"]);
  assert.deepEqual(r.transactions[0], {
    id: "t3a", date: "2026-11-26", amount: { cents: -1000, text: "-10,00 €" }, account: "Giro", account_id: "a1",
    payee: "REWE", payee_id: "p1", category: "Groceries", category_id: "c1", notes: "bread", split_of: "t3",
  });
  assert.deepEqual(r.transactions[2], {
    id: "t2", date: "2026-11-25", amount: { cents: -5000, text: "-50,00 €" }, account: "Giro", account_id: "a1",
    payee: "Spar", payee_id: "p2", category: null, category_id: null, notes: null, transfer_account: "Spar", transfer_account_id: "a2",
  });
  assert.equal(r.currency, "EUR");
  assert.deepEqual(api.calls.getTransactions, [["a1", "1970-01-01", "2026-12-01"], ["a2", "1970-01-01", "2026-12-01"], ["a3", "1970-01-01", "2026-12-01"]]);
});

test("transactions: small default page, next_offset until the end", async () => {
  const first = await transactions.run(stub(), { limit: 4 }, today);
  assert.deepEqual([first.total, first.returned, first.next_offset], [6, 4, 4]);
  const second = await transactions.run(stub(), { limit: 4, offset: first.next_offset }, today);
  assert.deepEqual(second.transactions.map((t) => t.id), ["t1", "t5"]);
  assert.equal(second.next_offset, null);
  const many = { a1: Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, account: "a1", date: "2026-11-01", amount: -1, sort_order: i })) };
  const big = await transactions.run(stub(EUR, { getTransactions: async (a) => many[a] ?? [] }), {}, today);
  assert.deepEqual([big.returned, big.next_offset, big.total], [20, 20, 30]);
  assert.equal(big.transactions[0].id, "x29");
});

test("transactions: account, payee and category by name (any case) or id", async () => {
  const api = stub();
  const r = await transactions.run(api, { account: "cash" }, today);
  assert.deepEqual(r.transactions.map((t) => t.id), ["t5"]);
  assert.deepEqual(api.calls.getTransactions.map((c) => c[0]), ["a3"]);
  assert.deepEqual((await transactions.run(stub(), { payee: "rewe" }, today)).transactions.map((t) => t.id), ["t3a", "t3b", "t1", "t5"]);
  assert.deepEqual((await transactions.run(stub(), { category: "Groceries" }, today)).transactions.map((t) => t.id), ["t3a", "t1", "t5"]);
  assert.deepEqual((await transactions.run(stub(), { category: "c2", account: "a1" }, today)).transactions.map((t) => t.id), ["t3b"]);
});

test("transactions: amount range is signed cents, text searches notes and payees", async () => {
  const spentAtLeast20 = await transactions.run(stub(), { max_amount: -2000 }, today);
  assert.deepEqual(spentAtLeast20.transactions.map((t) => t.id), ["t3b", "t2", "t1"]);
  const between = await transactions.run(stub(), { min_amount: -2000, max_amount: -700 }, today);
  assert.deepEqual(between.transactions.map((t) => t.id), ["t3a", "t3b", "t5"]);
  assert.deepEqual((await transactions.run(stub(), { text: "MILK" }, today)).transactions.map((t) => t.id), ["t1"]);
  assert.deepEqual((await transactions.run(stub(), { text: "salary" }, today)).transactions.map((t) => t.id), ["t4"]);
});

test("transactions: dates are passed to the library", async () => {
  const api = stub();
  const r = await transactions.run(api, { start_date: "2026-11-24", end_date: "2026-11-25" }, today);
  assert.deepEqual(r.transactions.map((t) => t.id), ["t2", "t4", "t1"]);
  assert.deepEqual(api.calls.getTransactions[0], ["a1", "2026-11-24", "2026-11-25"]);
});

test("transactions: an unknown name says which tool lists them", async () => {
  await assert.rejects(transactions.run(stub(), { account: "Nope" }, today), { message: /No account with the id or name "Nope"\. actual_accounts lists them\./ });
  await assert.rejects(transactions.run(stub(), { category: "Nope" }, today), { message: /actual_categories/ });
});

test("transactions: a name two categories share asks for an id", async () => {
  const twice = stub(EUR, { getCategories: async () => [{ id: "c1", name: "Fun" }, { id: "c2", name: "fun" }] });
  await assert.rejects(transactions.run(twice, { category: "FUN" }, today), { message: 'More than one category is named "FUN" (ids c1, c2); pass one id.' });
  assert.deepEqual((await transactions.run(twice, { category: "c2" }, today)).transactions.map((t) => t.id), ["t3b"]);
});

test("transactions: a transfer payee by its account name; split parent notes are searched", async () => {
  assert.deepEqual((await transactions.run(stub(), { payee: "spar" }, today)).transactions.map((t) => t.id), ["t2"]);
  assert.deepEqual((await transactions.run(stub(), { text: "spar" }, today)).transactions.map((t) => t.id), ["t2"]);
  const withMemo = stub(EUR, { getTransactions: async (a) => (a === "a1" ? [{ id: "t9", account: "a1", date: "2026-11-01", amount: -300, payee: "p1",
    notes: "weekly shop", is_parent: true, subtransactions: [{ id: "t9a", amount: -100, category: "c1" }, { id: "t9b", amount: -200, category: "c2" }] }] : []) });
  const sameName = stub(EUR, { getPayees: async () => [{ id: "p1", name: "Spar", transfer_acct: null }, { id: "p2", name: "Spar", transfer_acct: "a2" }] });
  assert.deepEqual((await transactions.run(sameName, { payee: "spar" }, today)).transactions.map((t) => t.id), ["t3a", "t3b", "t1", "t5"]);
  assert.deepEqual((await transactions.run(sameName, { payee: "p2" }, today)).transactions.map((t) => t.id), ["t2"]);
  assert.deepEqual((await transactions.run(withMemo, { text: "WEEKLY" }, today)).transactions.map((t) => t.id), ["t9a", "t9b"]);
});

// --- budget month

test("budget month: this month by default, totals, zero categories left out", async () => {
  const api = stub();
  const r = await budgetMonth.run(api, {}, today);
  assert.deepEqual(api.calls.getBudgetMonth, ["2026-12"]);
  assert.equal(r.month, "2026-12");
  assert.equal(r.budget_type, "envelope");
  assert.deepEqual(r.totals.budgeted, { cents: 45000, text: "450,00 €" });
  assert.deepEqual(r.totals.to_budget, { cents: 205000, text: "2.050,00 €" });
  assert.equal(r.totals.spent.text, "-129,10 €");
  assert.equal(r.zero_categories_left_out, 1);
  assert.deepEqual(r.groups[0].categories, [{
    id: "c1", name: "Groceries",
    budgeted: { cents: 45000, text: "450,00 €" }, spent: { cents: -12910, text: "-129,10 €" }, balance: { cents: 32090, text: "320,90 €" },
  }]);
  assert.deepEqual(r.groups[1], { id: "g2", name: "Income", income: true, received: { cents: 250000, text: "2.500,00 €" },
    categories: [{ id: "c3", name: "Pay", received: { cents: 250000, text: "2.500,00 €" } }] });
});

test("budget month: a category in a hidden group shows as hidden", async () => {
  const r = await budgetMonth.run(stub(EUR, { getBudgetMonth: async (month) => ({ month, totalIncome: 0, totalBudgeted: 0, totalSpent: -100, totalBalance: -100, toBudget: 0,
    categoryGroups: [{ id: "g9", name: "Old", hidden: true, categories: [{ id: "c9", name: "Gym", budgeted: 0, spent: -100, balance: -100 }] }] }) }), {}, today);
  assert.equal(r.groups[0].categories[0].hidden, true);
  assert.equal(r.groups[0].hidden, true);
});

test("budget month: the month asked for; a library error passes through", async () => {
  const api = stub();
  await budgetMonth.run(api, { month: "2026-01" }, today);
  assert.deepEqual(api.calls.getBudgetMonth, ["2026-01"]);
  const bad = stub(EUR, { getBudgetMonth: async (m) => { throw new Error(`No budget exists for month: ${m}`); } });
  await assert.rejects(budgetMonth.run(bad, { month: "1999-01" }, today), { message: "No budget exists for month: 1999-01" });
});

test("budget month: a tracking budget keeps its total budgeted as is and has no to_budget", async () => {
  const r = await budgetMonth.run(stub({ ...EUR, budgetType: "tracking" }, { getBudgetMonth: async (month) => ({
    month, totalIncome: 0, totalBudgeted: 45000, totalSpent: 0, totalBalance: 45000, toBudget: 0, categoryGroups: [] }) }), {}, today);
  assert.equal(r.budget_type, "tracking");
  assert.deepEqual(Object.keys(r.totals), ["income", "budgeted", "spent", "balance"]);
  assert.equal(r.totals.budgeted.cents, 45000);
});

// --- categories and payees

test("categories: all with group, filtered by category or group name", async () => {
  const r = await categories.run(stub());
  assert.equal(r.total, 3);
  assert.deepEqual(r.categories[1], { id: "c2", name: "Fun", group: "Everyday", group_id: "g1", income: false, hidden: true });
  assert.deepEqual((await categories.run(stub(), { name: "groc" })).categories.map((c) => c.id), ["c1"]);
  assert.deepEqual((await categories.run(stub(), { name: "income" })).categories.map((c) => c.id), ["c3"]);
  const p = await categories.run(stub(), { limit: 2 });
  assert.deepEqual([p.returned, p.next_offset], [2, 2]);
});

test("payees: sorted, transfers name their account, filtered, paged", async () => {
  const r = await payees.run(stub());
  assert.deepEqual(r.payees.map((p) => p.id), ["p3", "p1", "p2"]);
  assert.deepEqual(r.payees[2], { id: "p2", name: "Spar", transfer_account: "Spar", transfer_account_id: "a2" });
  assert.deepEqual((await payees.run(stub(), { name: "spar" })).payees.map((p) => p.id), ["p2"]);
  assert.deepEqual((await payees.run(stub(), { name: "Re" })).payees.map((p) => p.id), ["p1"]);
  const p = await payees.run(stub(), { limit: 1, offset: 1 });
  assert.deepEqual([p.total, p.returned, p.next_offset, p.payees[0].id], [3, 1, 2, "p1"]);
});

test("every tool has a name, a description and an input schema", () => {
  for (const t of [accounts, transactions, budgetMonth, categories, payees, addTransaction, addTransfer, setCategory, setBudget, createRule]) {
    assert.match(t.name, /^actual_[a-z_]+$/);
    assert.ok(t.description.length > 20);
    assert.equal(typeof t.inputSchema, "object");
  }
  for (const t of [addTransaction, addTransfer, setCategory, setBudget, createRule]) {
    assert.equal(t.annotations.readOnlyHint, false, t.name);
    assert.ok(t.inputSchema.confirm, `${t.name} takes a confirm token`);
  }
});

// Starts the server over stdio with placeholder credentials (it never opens the budget for a listing) and answers its tools.
async function listedTools(extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./index.js", import.meta.url))],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ACTUAL_SERVER_URL: "http://127.0.0.1:9", ACTUAL_SYNC_ID: "x", ACTUAL_PASSWORD: "x", ...extraEnv },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}
const READ = ["actual_accounts", "actual_budget_month", "actual_categories", "actual_payees", "actual_snapshot", "actual_transactions"];
const WRITE = ["actual_add_transaction", "actual_add_transfer", "actual_create_rule", "actual_set_budget_amount", "actual_set_transaction_category"];

test("the server lists every tool without opening the budget: reads read-only, writes marked as writes", async () => {
  const tools = await listedTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...READ, ...WRITE].sort());
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, READ.includes(t.name), t.name);
  const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort();
  assert.deepEqual(destructive, ["actual_set_budget_amount", "actual_set_transaction_category"]);
});

test("ACTUAL_READ_ONLY hides every write tool, also when it is mistyped", async () => {
  for (const value of ["1", "ja"]) assert.deepEqual((await listedTools({ ACTUAL_READ_ONLY: value })).map((t) => t.name).sort(), READ, value);
  assert.equal((await listedTools({ ACTUAL_READ_ONLY: "0" })).length, READ.length + WRITE.length);
});

test("dates must exist: 2026-02-30 and 2026-13-45 are refused, a leap day is not", async () => {
  const { isoDate } = await import("./common.js");
  for (const bad of ["2026-02-30", "2026-13-45", "2026-00-10", "2025-02-29"]) assert.equal(isoDate.safeParse(bad).success, false, bad);
  for (const ok of ["2026-12-31", "2028-02-29"]) assert.equal(isoDate.safeParse(ok).success, true, ok);
});
