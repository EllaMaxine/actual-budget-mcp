// MCP resources: short readable text a client can attach as context. Built on the read tools, so the figures match theirs.
import * as accounts from "./accounts.js";
import * as budgetMonth from "./budget-month.js";
import * as categories from "./categories.js";
import { day, moneyFormat } from "./common.js";

const plus = (m) => (m ? m.text : "–");
// Spending reads better as a positive figure; Actual stores it negative.
const spentText = (money, m) => (m ? money(-m.cents).text : "–");

// This month's budget (or the month given): totals, then budgeted / spent / left per category group, then categories over budget.
export async function budgetSummary(api, today, month) {
  const { money } = await moneyFormat(api);
  const r = await budgetMonth.run(api, month ? { month } : {}, today);
  const t = r.totals;
  const lines = [
    `Budget for ${r.month} (${r.budget_type} budget${r.currency ? `, ${r.currency}` : ""})`,
    `Income received: ${plus(t.income)}`,
    `Budgeted ${plus(t.budgeted)} · spent ${spentText(money, t.spent)} · left ${plus(t.balance)}${t.to_budget ? ` · to budget ${t.to_budget.text}` : ""}`,
  ];
  const expense = r.groups.filter((g) => !g.income);
  if (expense.length) {
    lines.push("", "By group (budgeted / spent / left):");
    for (const g of expense) lines.push(`- ${g.name}${g.hidden ? " (hidden)" : ""}: ${plus(g.budgeted)} / ${spentText(money, g.spent)} / ${plus(g.balance)}`);
  }
  const over = expense.flatMap((g) => g.categories.filter((c) => c.balance?.cents < 0).map((c) => ({ ...c, group: g.name })));
  over.sort((a, b) => a.balance.cents - b.balance.cents);
  lines.push("", over.length ? `Over budget: ${over.map((c) => `${c.name} (${c.group}) by ${money(-c.balance.cents).text}`).join("; ")}` : "Over budget: none");
  if (r.zero_categories_left_out) lines.push(`(${r.zero_categories_left_out} categories with nothing budgeted, spent or left are not counted above)`);
  return lines.join("\n");
}

// Open accounts with today's balance, on budget first.
export async function accountsSummary(api, today) {
  const r = await accounts.run(api, {}, today);
  const lines = [`Accounts on ${day(today)}${r.currency ? ` (${r.currency})` : ""}`];
  for (const [off, label] of [[false, "On budget"], [true, "Off budget"]]) {
    const list = r.accounts.filter((a) => a.offbudget === off);
    if (!list.length) continue;
    lines.push("", `${label}: ${r.totals[off ? "off_budget" : "on_budget"].text}`);
    for (const a of list) lines.push(`- ${a.name}: ${a.balance.text}`);
  }
  if (r.closed_not_shown) lines.push("", `(${r.closed_not_shown} closed account${r.closed_not_shown > 1 ? "s" : ""} not shown)`);
  return lines.join("\n");
}

// Every category by group: the names the tools accept. A name used twice carries its id, since the tools then ask for one.
export async function categoriesSummary(api) {
  const all = [];
  for (let offset = 0; offset != null; ) {
    const p = await categories.run(api, { limit: 200, offset });
    all.push(...p.categories);
    offset = p.next_offset;
  }
  const count = new Map();
  for (const c of all) count.set(c.name.toLowerCase(), (count.get(c.name.toLowerCase()) ?? 0) + 1);
  const groups = new Map();
  for (const c of all) {
    const key = c.group_id;
    if (!groups.has(key)) groups.set(key, { name: c.group, income: c.income, items: [] });
    groups.get(key).items.push(`${c.name}${count.get(c.name.toLowerCase()) > 1 ? ` [id ${c.id}]` : ""}${c.hidden ? " (hidden)" : ""}`);
  }
  const lines = ["Categories by group. The tools accept these names (any case); hidden ones are marked."];
  for (const g of groups.values()) lines.push(`- ${g.name}${g.income ? " (income)" : ""}: ${g.items.join(", ")}`);
  return lines.join("\n");
}

export const RESOURCES = [
  {
    name: "budget-this-month",
    uri: "actual://budget/this-month",
    title: "This month's budget",
    description: "This month's budget in a few lines: totals, budgeted / spent / left per category group, categories over budget.",
    read: (api, today) => budgetSummary(api, today),
  },
  {
    name: "accounts",
    uri: "actual://accounts",
    title: "Accounts",
    description: "Open accounts with today's balance, on and off budget, with totals.",
    read: (api, today) => accountsSummary(api, today),
  },
  {
    name: "categories",
    uri: "actual://categories",
    title: "Categories",
    description: "Every category by group, by the names the tools accept.",
    read: (api) => categoriesSummary(api),
  },
];
