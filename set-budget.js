import { z } from "zod";
import { day, lookup, moneyFormat } from "./common.js";
import { gate } from "./writes.js";

export const name = "actual_set_budget_amount";
export const description =
  "Set how much is budgeted for one category in one month (replaces the amount, does not add to it). Amount in cents. " +
  "The first call only previews: it shows the amount before and after and a confirm token; call again with the same arguments and confirm to apply. " +
  "The answer keeps the previous amount, so the change can be undone with this tool.";
export const inputSchema = {
  category: z.string().describe("Category id or exact name (any case); actual_categories lists them."),
  amount: z.number().int().describe("Cents to budget for the month (45000 budgets 450,00)."),
  month: z.string().regex(/^\d{4}-\d{2}$/, "YYYY-MM").optional().describe("YYYY-MM (default this month)."),
  confirm: z.string().optional().describe("The confirm token from this tool's preview."),
};
export const annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const budgeted = async (api, month, id) => {
  const m = await api.getBudgetMonth(month);
  for (const g of m.categoryGroups) for (const c of g.categories ?? []) if (c.id === id) return c.budgeted ?? 0;
  return 0;
};

export async function run(api, args, today = new Date()) {
  const { amount, confirm } = args;
  const month = args.month ?? day(today).slice(0, 7);
  const { currency, money, prefs } = await moneyFormat(api);
  const category = lookup(await api.getCategories(), args.category, "category", "actual_categories");
  const tracking = prefs.budgetType === "tracking";
  if (category.is_income && !tracking) throw new Error(`"${category.name}" is an income category; an envelope budget does not budget income.`);
  const months = await api.getBudgetMonths();
  if (!months.includes(month)) throw new Error(`Actual has no budget for ${month}; it has ${months[0]} to ${months.at(-1)}.`);

  const before = await budgeted(api, month, category.id);
  const about = { month, category: category.name, category_id: category.id, budgeted_before: money(before), budgeted_after: money(amount) };
  if (before === amount) return { status: "unchanged", currency, ...about, note: "Already budgeted; nothing to write." };
  const stop = gate(name, { month, category: category.id, before, amount }, confirm, { currency, ...about, difference: money(amount - before) });
  if (stop) return stop;

  await api.setBudgetAmount(month, category.id, amount);
  const after = await budgeted(api, month, category.id);
  return {
    status: after === amount ? "written" : "not_written",
    currency,
    ...about,
    budgeted_now: money(after),
    ...(after === amount ? {} : { warning: "Actual still shows another amount; check the budget in Actual." }),
  };
}
