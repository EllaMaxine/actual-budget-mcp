// MCP prompts: ready-made requests. Each fetches the figures it needs through the read tools and hands them to the model with the
// question, so the answer starts from the budget's own numbers even in a client that does not call tools by itself.
import { z } from "zod";
import * as budgetMonth from "./budget-month.js";
import { day, lookup, moneyFormat } from "./common.js";
import { budgetSummary } from "./resources.js";
import { search } from "./transactions.js";

const MONTH = /^\d{4}-\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, "0");
// month + k months, as YYYY-MM
export const addMonths = (month, k) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + k, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};
const lastDay = (month) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${pad(new Date(y, m, 0).getDate())}`;
};
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// Spending rows: on-budget accounts, not income categories, not a plain transfer between own accounts, not money in without a category
// (pay or a friend paying back, not yet categorized; a refund counts once it has an expense category). Amounts made positive (spent).
async function spendingRows(api, start, end, today, category) {
  const accounts = await api.getAccounts();
  const offbudget = new Set(accounts.filter((a) => a.offbudget).map((a) => a.id));
  const income = new Set((await api.getCategoryGroups()).filter((g) => g.is_income).flatMap((g) => (g.categories ?? []).map((c) => c.id)));
  const { currency, money, rows } = await search(api, { start_date: start, end_date: end, ...(category ? { category } : {}) }, today);
  const spent = rows
    .filter((r) => !offbudget.has(r.account_id) && !income.has(r.category_id) && !(r.transfer_account_id && !r.category_id) && !(r.amount > 0 && !r.category_id))
    .map((r) => ({ ...r, spent: -r.amount }));
  return { currency, money, rows: spent };
}

// Net spent per key, biggest first, without the ones that net to zero or less (refunds only).
function byKey(rows, key) {
  const sums = new Map();
  for (const r of rows) sums.set(key(r), (sums.get(key(r)) ?? 0) + r.spent);
  return [...sums].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
}

const share = (part, total) => (total > 0 ? ` (${Math.round((part / total) * 100)}%)` : "");
const payment = (money, r) => `${r.date} ${r.payee ?? r.transfer_account ?? "no payee"}: ${money(r.spent).text}${r.category ? ` [${r.category}]` : ""}${r.notes ? ` "${r.notes}"` : ""}`;

// Monthly review: the budget summary, spending per category against the 3 months before, and payments that stand out.
export async function monthlyReview(api, { month } = {}, today = new Date()) {
  month ||= day(today).slice(0, 7);
  const first = addMonths(month, -3);
  const { money, rows } = await spendingRows(api, `${first}-01`, lastDay(month), today);
  const now = rows.filter((r) => r.date.startsWith(month));
  const before = rows.filter((r) => !r.date.startsWith(month));
  const total = now.reduce((n, r) => n + r.spent, 0);
  // averaged over the months before that have any spending at all, so a young budget is not divided by 3
  const months = new Set(before.map((r) => r.date.slice(0, 7))).size;
  const avg = new Map(byKey(before, (r) => r.category ?? "Uncategorized").map(([k, v]) => [k, Math.round(v / months)]));
  const span = months ? `average of the ${months === 1 ? "month" : `${months} months`} before` : "no spending in the 3 months before";

  const lines = [await budgetSummary(api, today, month), "", `Spending in ${month} by category (share; ${span}):`];
  const cats = byKey(now, (r) => r.category ?? "Uncategorized");
  for (const [k, v] of cats.slice(0, 12)) lines.push(`- ${k}: ${money(v).text}${share(v, total)}${months ? `; before ${money(avg.get(k) ?? 0).text}` : ""}`);
  if (cats.length > 12) lines.push(`- … ${cats.length - 12} more categories`);
  if (!cats.length) lines.push("- no spending");

  // A payment stands out when it is at least twice the payee's usual (median of 2+ payments before), or the payee is new and it is
  // among the month's 10 largest. A payment without a payee has no usual to compare with, so it is left out.
  const prev = new Map();
  for (const r of before) if (r.payee_id && r.spent > 0) prev.set(r.payee_id, [...(prev.get(r.payee_id) ?? []), r.spent]);
  const largest = new Set([...now].filter((r) => r.spent > 0).sort((a, b) => b.spent - a.spent).slice(0, 10).map((r) => r.id));
  const unusual = [];
  for (const r of now) {
    if (r.spent <= 0 || !r.payee_id) continue;
    const p = prev.get(r.payee_id) ?? [];
    if (p.length >= 2 && r.spent >= 2 * median(p)) unusual.push({ r, why: `usually about ${money(Math.round(median(p))).text}` });
    else if (!p.length && months && largest.has(r.id)) unusual.push({ r, why: "new payee in the last 3 months" });
  }
  unusual.sort((a, b) => b.r.spent - a.r.spent);
  lines.push("", "Payments that stand out:");
  for (const { r, why } of unusual.slice(0, 10)) lines.push(`- ${payment(money, r)} (${why})`);
  if (!unusual.length) lines.push("- none");

  return [
    `Write a short monthly review of my budget for ${month}, in plain language:`,
    "1. where the money went (the biggest categories, and how they compare with the months before);",
    "2. which categories are over budget, and by how much;",
    "3. the payments that stand out, each with one line on why it may be worth a look.",
    "Use the figures below as given. actual_transactions and actual_budget_month have more detail if a point needs it.",
    "",
    lines.join("\n"),
  ].join("\n");
}

// Where the money went in a period, optionally in one category: by category (or by payee within the category), and the largest payments.
export async function whereMoneyWent(api, { start, end, category } = {}, today = new Date()) {
  const thisMonth = day(today).slice(0, 7);
  const from = !start ? `${thisMonth}-01` : MONTH.test(start) ? `${start}-01` : start;
  const to = !end ? (start && MONTH.test(start) ? lastDay(start) : from > day(today) ? lastDay(from.slice(0, 7)) : day(today)) : MONTH.test(end) ? lastDay(end) : end;
  if (!DATE.test(from) || !DATE.test(to)) throw new Error("start and end are YYYY-MM-DD or YYYY-MM.");
  if (from > to) throw new Error(`start ${from} is after end ${to}.`);
  const cat = category?.trim() ? lookup(await api.getCategories(), category, "category", "actual_categories") : null;
  const { money, rows } = await spendingRows(api, from, to, today, cat?.id);
  const total = rows.reduce((n, r) => n + r.spent, 0);
  const count = rows.filter((r) => r.spent > 0).length;
  const lines = [`Spent from ${from} to ${to}${cat ? ` in ${cat.name}` : ""}: ${money(total).text} in ${count} payment${count === 1 ? "" : "s"}`];
  const groups = cat ? byKey(rows, (r) => r.payee ?? r.transfer_account ?? "no payee") : byKey(rows, (r) => r.category ?? "Uncategorized");
  lines.push("", cat ? "By payee:" : "By category:");
  for (const [k, v] of groups.slice(0, 15)) lines.push(`- ${k}: ${money(v).text}${share(v, total)}`);
  if (groups.length > 15) lines.push(`- … ${groups.length - 15} more`);
  if (!cat) {
    lines.push("", "Top payees:");
    for (const [k, v] of byKey(rows, (r) => r.payee ?? r.transfer_account ?? "no payee").slice(0, 10)) lines.push(`- ${k}: ${money(v).text}${share(v, total)}`);
  }
  lines.push("", "Largest payments:");
  for (const r of [...rows].sort((a, b) => b.spent - a.spent).slice(0, 10)) lines.push(`- ${payment(money, r)}`);
  return [
    `Where did my money go from ${from} to ${to}${cat ? ` in the category ${cat.name}` : ""}? Answer briefly, biggest first, and point out anything surprising.`,
    "Use the figures below as given; actual_transactions can list the payments behind any line.",
    "",
    lines.join("\n"),
  ].join("\n");
}

// What is left to spend per category this month (or the month given), overspent and nearly used up first.
export async function budgetCheck(api, { month } = {}, today = new Date()) {
  const current = day(today).slice(0, 7);
  month ||= current;
  const { money } = await moneyFormat(api);
  const r = await budgetMonth.run(api, { month }, today);
  const cats = r.groups.filter((g) => !g.income).flatMap((g) => g.categories.map((c) => ({ ...c, group: g.name })));
  const left = (c) => c.balance?.cents ?? 0;
  const over = cats.filter((c) => left(c) < 0).sort((a, b) => left(a) - left(b));
  const low = cats.filter((c) => left(c) >= 0 && (c.budgeted?.cents ?? 0) > 0 && left(c) < 0.1 * c.budgeted.cents);
  const rest = cats.filter((c) => !over.includes(c) && !low.includes(c) && left(c) > 0).sort((a, b) => left(b) - left(a));
  const line = (c) => `- ${c.name} (${c.group}): ${money(left(c)).text} left of ${c.budgeted?.text ?? "nothing"} budgeted, spent ${money(-(c.spent?.cents ?? 0)).text}`;
  const daysLeft = month === current ? Number(lastDay(month).slice(8)) - today.getDate() + 1 : null;
  const lines = [
    `Budget check for ${month}${daysLeft != null ? `, ${daysLeft} day${daysLeft === 1 ? "" : "s"} left including today` : ""}: ${r.totals.balance.text} left in total`,
    "",
    "Overspent:", ...(over.length ? over.map((c) => `- ${c.name} (${c.group}): over by ${money(-left(c)).text} (budgeted ${c.budgeted?.text ?? "nothing"})`) : ["- none"]),
    "", "Nearly used up (under 10% left):", ...(low.length ? low.map(line) : ["- none"]),
    "", "Still available:", ...(rest.length ? rest.map(line) : ["- none"]),
  ];
  return [
    `What do I have left to spend${month === current ? " this month" : ` in ${month}`}? Answer per category in a few lines: overspent first, then the ones nearly used up, then the rest briefly${daysLeft != null ? ", and what that means per day for the days left" : ""}.`,
    "Use the figures below as given.",
    "",
    lines.join("\n"),
  ].join("\n");
}

// "" counts as left out: some clients send unfilled prompt arguments as empty strings.
const month = z.string().regex(MONTH, "YYYY-MM").or(z.literal("")).optional().describe("YYYY-MM (default this month)");
const when = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/, "YYYY-MM-DD or YYYY-MM").or(z.literal("")).optional();
export const PROMPTS = [
  {
    name: "monthly_review",
    title: "Monthly review",
    description: "Where the money went this month, categories over budget, and payments that stand out compared with the 3 months before.",
    argsSchema: { month },
    build: monthlyReview,
  },
  {
    name: "where_did_the_money_go",
    title: "Where did the money go?",
    description: "Spending in a period by category (or by payee within one category), with the largest payments.",
    argsSchema: {
      start: when.describe("First day, YYYY-MM-DD, or a whole month YYYY-MM (default: the 1st of this month)"),
      end: when.describe("Last day, YYYY-MM-DD, or YYYY-MM for the month's last day (default: today, or the end of start's month)"),
      category: z.string().optional().describe("Category name or id, to look inside one category"),
    },
    build: whereMoneyWent,
  },
  {
    name: "budget_check",
    title: "Budget check",
    description: "What is left to spend this month per category: overspent, nearly used up, still available.",
    argsSchema: { month },
    build: budgetCheck,
  },
];
