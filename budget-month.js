import { z } from "zod";
import { day, moneyFormat } from "./common.js";

export const name = "actual_budget_month";
export const description =
  "One month of the budget: per category budgeted, spent and balance (income categories: received), grouped, with the month's totals. " +
  "Categories with nothing budgeted, spent or left are left out (zero_categories_left_out counts them). " +
  "Amounts: cents (integer, spending negative) and text in the budget's currency.";
export const inputSchema = {
  month: z.string().regex(/^\d{4}-\d{2}$/, "YYYY-MM").optional().describe("Month as YYYY-MM (default: this month)."),
};

const FIELDS = ["budgeted", "spent", "received", "balance"];

export async function run(api, { month } = {}, today = new Date()) {
  month ??= day(today).slice(0, 7);
  const { currency, money } = await moneyFormat(api);
  const m = await api.getBudgetMonth(month);
  const amounts = (row) => Object.fromEntries(FIELDS.filter((f) => typeof row[f] === "number").map((f) => [f, money(row[f])]));
  let left = 0;
  const groups = [];
  for (const g of m.categoryGroups) {
    const categories = [];
    for (const c of g.categories ?? []) {
      if (FIELDS.every((f) => !c[f])) left++;
      else categories.push({ id: c.id, name: c.name, ...(c.hidden ? { hidden: true } : {}), ...amounts(c) });
    }
    if (categories.length) groups.push({ id: g.id, name: g.name, income: !!g.is_income, ...amounts(g), categories });
  }
  return {
    month: m.month,
    currency,
    totals: {
      income: money(m.totalIncome),
      budgeted: money(m.totalBudgeted),
      spent: money(m.totalSpent),
      balance: money(m.totalBalance),
      to_budget: money(m.toBudget),
    },
    groups,
    zero_categories_left_out: left,
  };
}
