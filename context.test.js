// Resources and prompts against Actual's real engine: a throwaway local budget with four months of history, no server.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { day } from "./common.js";
import { accountsSummary, budgetSummary, categoriesSummary } from "./resources.js";
import { addMonths, budgetCheck, monthlyReview, whereMoneyWent } from "./prompts.js";

let api;
let dir;
const ids = {};
const today = new Date();
const month = day(today).slice(0, 7);
const m = (k) => addMonths(month, k);

before(async () => {
  for (const x of ["log", "info", "warn", "debug"]) console[x] = () => {};
  api = await import("@actual-app/api");
  dir = mkdtempSync(join(tmpdir(), "actual-budget-mcp-context-"));
  await api.init({ dataDir: dir, verbose: false });
  await api.runImport("test", async () => {
    ids.giro = await api.createAccount({ name: "Giro", offbudget: false }, 0);
    ids.cash = await api.createAccount({ name: "Cash", offbudget: false }, 0);
    ids.depot = await api.createAccount({ name: "Depot", offbudget: true }, 0);
    const everyday = await api.createCategoryGroup({ name: "Everyday" });
    ids.groceries = await api.createCategory({ name: "Groceries", group_id: everyday });
    ids.fun = await api.createCategory({ name: "Fun", group_id: everyday });
    const home = await api.createCategoryGroup({ name: "Home" });
    ids.rent = await api.createCategory({ name: "Rent", group_id: home });
    ids.fun2 = await api.createCategory({ name: "fun", group_id: home }); // same name in another group
    ids.rewe = await api.createPayee({ name: "REWE" });
    ids.landlord = await api.createPayee({ name: "Landlord" });
  });
  const cats = await api.getCategories();
  ids.salary = cats.find((c) => c.is_income).id;
  const payees = await api.getPayees();
  const toCash = payees.find((p) => p.transfer_acct === ids.cash).id;
  const tx = [];
  for (const k of [-3, -2, -1]) {
    tx.push({ date: `${m(k)}-05`, amount: -4000, payee: ids.rewe, category: ids.groceries });
    tx.push({ date: `${m(k)}-12`, amount: -4400, payee: ids.rewe, category: ids.groceries });
    tx.push({ date: `${m(k)}-01`, amount: -80000, payee: ids.landlord, category: ids.rent });
  }
  tx.push(
    { date: `${month}-01`, amount: 250000, payee_name: "ACME", category: ids.salary },
    { date: `${month}-01`, amount: -80000, payee: ids.landlord, category: ids.rent },
    { date: `${month}-01`, amount: -4200, payee: ids.rewe, category: ids.groceries },
    { date: `${month}-01`, amount: -12000, payee: ids.rewe, category: ids.groceries, notes: "party" },
    { date: `${month}-01`, amount: 1000, payee: ids.rewe, category: ids.groceries, notes: "refund" },
    { date: `${month}-01`, amount: -8000, payee_name: "Kino", category: ids.fun },
    { date: `${month}-01`, amount: -25000, payee_name: "Electronics Shop", category: null },
    { date: `${month}-01`, amount: -10000, payee: toCash }, // a transfer between own accounts is not spending
  );
  await api.addTransactions(ids.giro, tx, { runTransfers: true });
  // next month (after the figures checked below): pay without a category, and a payment without a payee
  await api.addTransactions(ids.cash, [
    { date: `${m(1)}-02`, amount: 300000, payee_name: "Employer" },
    { date: `${m(1)}-02`, amount: -500, category: ids.groceries },
  ]);
  await api.addTransactions(ids.depot, [{ date: `${month}-01`, amount: -99999, payee_name: "Broker" }]); // off budget: not spending
  for (const [c, v] of [[ids.groceries, 30000], [ids.fun, 5000], [ids.rent, 80000]]) await api.setBudgetAmount(month, c, v);
});

after(async () => {
  await api?.shutdown();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// --- resources

test("resource budget: totals, groups as budgeted / spent / left, categories over budget", async () => {
  const text = await budgetSummary(api, today);
  const lines = text.split("\n");
  assert.equal(lines[0], `Budget for ${month} (envelope budget)`);
  assert.match(text, /^Income received: 2,500\.00$/m);
  // the 250.00 without a category is not in any category's spending
  assert.match(text, /^Budgeted 1,150\.00 · spent 1,032\.00 · left 118\.00 · to budget -?[\d,]+\.\d\d$/m);
  assert.match(text, /^- Everyday: 350\.00 \/ 232\.00 \/ 118\.00$/m);
  assert.match(text, /^- Home: 800\.00 \/ 800\.00 \/ 0\.00$/m);
  assert.match(text, /^Over budget: Fun \(Everyday\) by 30\.00$/m);
  assert.ok(text.length < 1000, "small");
});

test("resource accounts: open ones by on and off budget with totals", async () => {
  const text = await accountsSummary(api, today);
  // Giro: 3 months of 884.00, then this month 2,500.00 in and 1,382.00 out, of which 100.00 to Cash
  assert.match(text, /^On budget: -1,434\.00$/m);
  assert.match(text, /^- Giro: -1,534\.00$/m);
  assert.match(text, /^- Cash: 100\.00$/m);
  assert.match(text, /^Off budget: -999\.99$/m);
});

test("resource categories: by group, a shared name carries its id", async () => {
  const text = await categoriesSummary(api);
  // in Actual's own order
  assert.match(text, new RegExp(`^- Everyday: Fun \\[id ${ids.fun}\\], Groceries$`, "m"));
  assert.match(text, new RegExp(`^- Home: fun \\[id ${ids.fun2}\\], Rent$`, "m"));
  assert.match(text, /\(income\): /);
});

// --- prompts

test("prompt monthly review: spending against the months before, and payments that stand out", async () => {
  const text = await monthlyReview(api, {}, today);
  assert.match(text, new RegExp(`^Write a short monthly review of my budget for ${month}`));
  assert.match(text, /\(share; average of the 3 months before\):\n- Rent: 800\.00 \(62%\); before 800\.00$/m);
  assert.match(text, /^- Uncategorized: 250\.00 \(20%\); before 0\.00$/m);
  assert.match(text, /^- Groceries: 152\.00 \(12%\); before 84\.00$/m, "net of the refund; 3-month average");
  assert.match(text, /^- Fun: 80\.00/m);
  assert.doesNotMatch(text, /Cash: 100|Broker|ACME/, "no transfers, off-budget or income");
  assert.match(text, /^- \S+ Electronics Shop: 250\.00 \(new payee in the last 3 months\)$/m);
  assert.match(text, /^- \S+ REWE: 120\.00 \[Groceries\] "party" \(usually about 42\.00\)$/m);
  assert.doesNotMatch(text, /REWE: 42\.00 \[Groceries\] \(/, "a usual payment does not stand out");
  assert.match(text, /^Over budget: Fun \(Everyday\) by 30\.00$/m);
});

test("prompts: money in without a category is not spending; a payment without a payee does not stand out", async () => {
  const review = await monthlyReview(api, { month: m(1) }, today);
  assert.doesNotMatch(review, /Employer|-3,000/);
  assert.match(review, /^- Groceries: 5\.00 \(100%\); before 106\.67$/m, "(84.00 + 84.00 + 152.00) / 3");
  assert.match(review, /^Payments that stand out:\n- none$/m);
  const where = await whereMoneyWent(api, { start: m(1) }, today);
  assert.match(where, /: 5\.00 in 1 payment$/m);
});

test("prompt monthly review: a young budget is averaged over the months it has, and nothing is new without history", async () => {
  const first = await monthlyReview(api, { month: m(-3) }, today);
  assert.match(first, /\(share; no spending in the 3 months before\):\n- Rent: 800\.00 \(90%\)$/m);
  assert.match(first, /^Payments that stand out:\n- none$/m);
  const second = await monthlyReview(api, { month: m(-2) }, today);
  assert.match(second, /\(share; average of the month before\):\n- Rent: 800\.00 \(90%\); before 800\.00$/m);
});

test("prompt where did the money go: by category, payees and largest payments; or inside one category", async () => {
  const text = await whereMoneyWent(api, { start: m(-3), end: month }, today);
  assert.match(text, new RegExp(`^Spent from ${m(-3)}-01 to ${month}-\\d\\d: 3,934\\.00 in 14 payments$`, "m"));
  assert.match(text, /^- Rent: 3,200\.00 \(81%\)$/m);
  assert.match(text, /^Top payees:\n- Landlord: 3,200\.00/m);
  const inside = await whereMoneyWent(api, { start: month, category: "groceries" }, today);
  assert.match(inside, /in the category Groceries/);
  assert.match(inside, /^By payee:\n- REWE: 152\.00 \(100%\)$/m);
  assert.doesNotMatch(inside, /Top payees/);
  await assert.rejects(whereMoneyWent(api, { start: "2026-12-31", end: "2026-01-01" }, today), /after end/);
  await assert.rejects(whereMoneyWent(api, { category: "fun" }, today), /More than one category/);
});

test("prompt budget check: overspent, nearly used up, still available", async () => {
  const text = await budgetCheck(api, {}, today);
  assert.match(text, /^Overspent:\n- Fun \(Everyday\): over by 30\.00 \(budgeted 50\.00\)$/m);
  assert.match(text, /^Nearly used up \(under 10% left\):\n- Rent \(Home\): 0\.00 left of 800\.00 budgeted, spent 800\.00$/m);
  assert.match(text, /^Still available:\n- Groceries \(Everyday\): 148\.00 left of 300\.00 budgeted, spent 152\.00$/m);
  assert.match(text, /days? left including today/);
});

// --- over stdio

test("the server lists the resources and prompts without opening the budget; a read that fails says why", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("./index.js", import.meta.url))],
    env: { PATH: process.env.PATH, HOME: dir, ACTUAL_SERVER_URL: "http://127.0.0.1:9", ACTUAL_SYNC_ID: "x", ACTUAL_PASSWORD: "x" },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    const { resources } = await client.listResources();
    assert.deepEqual(resources.map((r) => r.uri).sort(), ["actual://accounts", "actual://budget/this-month", "actual://categories"]);
    const { prompts } = await client.listPrompts();
    assert.deepEqual(prompts.map((p) => p.name).sort(), ["budget_check", "monthly_review", "where_did_the_money_go"]);
    assert.deepEqual(prompts.find((p) => p.name === "where_did_the_money_go").arguments.map((a) => a.name), ["start", "end", "category"]);
    await assert.rejects(client.readResource({ uri: "actual://accounts" }), /network-failure/);
  } finally {
    await client.close();
  }
});
