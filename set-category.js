import { z } from "zod";
import { lookup, moneyFormat } from "./common.js";
import { describe, findById, gate, names, transactionsById } from "./writes.js";

export const name = "actual_set_transaction_category";
export const description =
  "Change the category of one or several transactions (ids from actual_transactions). " +
  "The first call only previews: it lists each transaction with its category before and after, and a confirm token; " +
  "call again with the same arguments and confirm to apply. Every id is checked first: if one cannot take a category, nothing changes. " +
  "The answer keeps each previous category, so the change can be undone with this tool.";
export const inputSchema = {
  transactions: z.array(z.string()).min(1).max(100).describe("Transaction ids (for a split, the ids of its parts)."),
  category: z.string().nullable().describe("Category id or exact name (any case); null leaves the transactions uncategorized."),
  confirm: z.string().optional().describe("The confirm token from this tool's preview."),
};
export const annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export async function run(api, args) {
  const ids = [...new Set(args.transactions)];
  const { currency, money } = await moneyFormat(api);
  const n = await names(api);
  const category = args.category == null ? null : lookup(n.categories, args.category, "category", "actual_categories");
  const offbudget = new Set(n.accounts.filter((a) => a.offbudget).map((a) => a.id));
  const rows = await transactionsById(api, ids);

  // the other side of each transfer, in one query: only a transfer that leaves the budget may have a category
  const others = await findById(api, rows.filter((t) => t.transfer_id).map((t) => t.transfer_id)).catch(() => new Map());
  const problems = [];
  for (const t of rows) {
    if (t.is_parent) problems.push(`${t.id} is a split; change its parts (actual_transactions lists them with split_of ${t.id})`);
    else if (offbudget.has(t.account)) problems.push(`${t.id} is in the off-budget account "${n.account.get(t.account)}", which has no categories`);
    else if (t.transfer_id) {
      const other = others.get(t.transfer_id);
      if (!other) problems.push(`${t.id} is a transfer whose other side cannot be read; check it in Actual`);
      else if (!offbudget.has(other.account)) problems.push(`${t.id} is a transfer between two on-budget accounts, which has no category`);
    }
  }
  if (problems.length) throw new Error(`Nothing changed: ${problems.join("; ")}.`);

  const to = category?.id ?? null;
  const change = rows.filter((t) => (t.category ?? null) !== to);
  const list = (ts) => ts.map((t) => ({ ...describe(t, n, money), category_before: n.category.get(t.category) ?? null, category_before_id: t.category ?? null }));
  if (!change.length) return { status: "unchanged", currency, category: category?.name ?? null, note: "Every transaction already has this category; nothing to write.", transactions: list(rows) };

  const plan = { category: to, changes: change.map((t) => [t.id, t.category ?? null]) };
  const stop = gate(name, plan, args.confirm, {
    currency,
    category_after: category?.name ?? null,
    category_after_id: to,
    would_change: list(change),
    ...(change.length < rows.length ? { already_in_category: rows.length - change.length } : {}),
  });
  if (stop) return stop;

  // Actual has no batch update in its API: one by one. If one fails, the answer still says which changed, so nothing is lost track of.
  let error = null;
  for (const t of change) {
    try {
      await api.updateTransaction(t.id, { category: to });
    } catch (e) {
      error = e;
      break;
    }
  }
  const now = await transactionsById(api, change.map((t) => t.id));
  const failed = now.filter((t) => (t.category ?? null) !== to).map((t) => t.id);
  const before = new Map(change.map((t) => [t.id, t]));
  return {
    status: !failed.length ? "written" : failed.length === now.length ? "not_written" : "partly_written",
    currency,
    category: category?.name ?? null,
    category_id: to,
    changed: now.filter((t) => !failed.includes(t.id)).map((t) => ({ ...describe(t, n, money), category_before: n.category.get(before.get(t.id).category) ?? null, category_before_id: before.get(t.id).category ?? null })),
    ...(failed.length ? { not_changed: failed, warning: `Actual kept the old category on these${error ? ` (${error.message})` : ""}; check them in Actual.` } : {}),
  };
}
