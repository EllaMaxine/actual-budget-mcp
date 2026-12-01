import { test } from "node:test";
import assert from "node:assert/strict";
import { snapshot } from "./snapshot.js";

const today = new Date(2026, 11, 1); // 2026-12-01, local

function stub(over = {}) {
  const calls = { getTransactions: [], getAccountBalance: [], getBudgetMonth: [] };
  const api = {
    calls,
    getAccounts: async () => [
      { id: "a1", name: "Giro", offbudget: false, closed: false },
      { id: "a2", name: "Spar", offbudget: true, closed: true },
    ],
    getAccountBalance: async (id, cutoff) => {
      calls.getAccountBalance.push([id, cutoff]);
      return id === "a1" ? 123456 : 0;
    },
    getCategoryGroups: async () => [
      { id: "g1", name: "Everyday", is_income: false, categories: [
        { id: "c1", name: "Groceries" }, { id: "c2", name: "Fun" }] },
      { id: "g2", name: "Income", is_income: true, categories: [{ id: "c3", name: "Pay" }] },
    ],
    getPayees: async () => [
      { id: "p1", name: "REWE", transfer_acct: null },
      { id: "p2", name: "Transfer: Spar", transfer_acct: "a2" },
    ],
    getTransactions: async (account, start, end) => {
      calls.getTransactions.push([account, start, end]);
      if (account !== "a1") return [];
      return [
        { id: "t1", account: "a1", date: "2026-11-24", amount: -4210, payee: "p1", notes: "x", category: "c1", is_parent: false },
        { id: "t2", account: "a1", date: "2026-11-25", amount: -5000, payee: "p2", notes: null, category: null, is_parent: false },
        { id: "t3", account: "a1", date: "2026-11-26", amount: -3000, payee: "p1", is_parent: true, category: null,
          subtransactions: [
            { id: "t3a", amount: -1000, category: "c1", notes: "a" },
            { id: "t3b", amount: -2000, category: "c2" },
          ] },
      ];
    },
    getBudgetMonth: async (month) => {
      calls.getBudgetMonth.push(month);
      return { categoryGroups: [
        { categories: [{ id: "c1", budgeted: 45000 }, { id: "c2", budgeted: 0 }] },
        { categories: [{ id: "c3", budgeted: 0 }] },
      ] };
    },
    ...over,
  };
  return api;
}

test("a split parent becomes its parts, each with its own id and category", async () => {
  const s = await snapshot(stub(), today);
  const ids = s.transactions.map((t) => t.id);
  assert.deepEqual(ids, ["t1", "t2", "t3a", "t3b"]);
  const [a, b] = s.transactions.slice(2);
  assert.deepEqual(a, { id: "t3a", account: "a1", date: "2026-11-26", amount: -1000, payee: "REWE", notes: "a", category: "c1", transfer_account: null });
  assert.equal(b.category, "c2");
  assert.equal(b.notes, "");
});

test("transfer_account comes from the payee", async () => {
  const s = await snapshot(stub(), today);
  assert.equal(s.transactions[1].transfer_account, "a2");
  assert.equal(s.transactions[0].transfer_account, null);
});

test("getTransactions covers all history up to today", async () => {
  const api = stub();
  await snapshot(api, today);
  assert.deepEqual(api.calls.getTransactions, [["a1", "1970-01-01", "2026-12-01"], ["a2", "1970-01-01", "2026-12-01"]]);
});

test("amounts and balances pass through as integers, balance cut off at today", async () => {
  const api = stub();
  const s = await snapshot(api, today);
  assert.deepEqual(s.transactions.map((t) => t.amount), [-4210, -5000, -1000, -2000]);
  assert.equal(s.accounts[0].balance, 123456);
  assert.equal(api.calls.getAccountBalance[0][1], today);
});

test("shape: version, today, accounts, categories", async () => {
  const s = await snapshot(stub(), today);
  assert.equal(s.version, 1);
  assert.equal(s.today, "2026-12-01");
  assert.deepEqual(s.accounts[1], { id: "a2", name: "Spar", offbudget: true, closed: true, balance: 0 });
  assert.deepEqual(s.categories[2], { id: "c3", name: "Pay", group: "Income", income: true });
});

test("budgets drop zero amounts", async () => {
  const api = stub();
  const s = await snapshot(api, today);
  assert.deepEqual(api.calls.getBudgetMonth, ["2026-12"]);
  assert.deepEqual(s.budgets, { month: "2026-12", items: [{ category: "c1", budgeted: 45000 }] });
});

test("an api failure rejects with the same message", async () => {
  const api = stub({ getAccounts: async () => { throw new Error("Authentication failed: expired"); } });
  await assert.rejects(snapshot(api, today), { message: "Authentication failed: expired" });
});
