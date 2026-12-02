import { z } from "zod";
import { contains, day, isoDate, lookup, moneyFormat, page } from "./common.js";

export const name = "actual_transactions";
export const description =
  "Search transactions, newest first. All filters are optional and combine. Without dates it searches all history up to today. " +
  "A split shows as its parts (split_of names the parent). Amounts: cents (integer, spending negative) and text in the budget's currency. " +
  "Answers one page: when next_offset is not null, more match; call again with offset=next_offset.";
const date = isoDate;
export const inputSchema = {
  start_date: date.optional().describe("First day, YYYY-MM-DD (default: all history)."),
  end_date: date.optional().describe("Last day, YYYY-MM-DD (default: today). Use a later date to include future-dated transactions."),
  account: z.string().optional().describe("Account id or exact name (any case)."),
  payee: z.string().optional().describe("Payee id or exact name (any case); a transfer also by its account's name. For part of a name use text."),
  category: z.string().optional().describe("Category id or exact name (any case)."),
  min_amount: z.number().int().optional().describe("Smallest amount in cents, signed: spending is negative, so -5000 means 'spent at most 50'."),
  max_amount: z.number().int().optional().describe("Largest amount in cents, signed: max_amount -5000 means 'spent 50 or more'."),
  text: z.string().optional().describe("Words found in the notes (for a split part, also the whole split's notes), the payee name, a transfer's account name or the imported payee (any case)."),
  limit: z.number().int().min(1).max(100).optional().describe("Rows per page (default 20, at most 100)."),
  offset: z.number().int().min(0).optional().describe("Rows to skip; use next_offset from the previous answer."),
};

// Every matching row, newest first, amounts in cents; run() pages it. Also used by the prompts.
export async function search(api, args = {}, today = new Date()) {
  const { start_date = "1970-01-01", end_date = day(today), min_amount, max_amount, text } = args;
  const { currency, money } = await moneyFormat(api);
  const accounts = await api.getAccounts();
  const payees = await api.getPayees();
  const categories = await api.getCategories();
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const payeeById = new Map(payees.map((p) => [p.id, p]));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const account = args.account && lookup(accounts, args.account, "account", "actual_accounts");
  // A transfer payee goes by its account's name (Actual answers it that way). A payee and an account may both be called "Cash":
  // then the payee's own name wins, and the transfer is found by its id or by a name no other payee has.
  const payeeLabel = (p) => p?.name || accountName.get(p?.transfer_acct) || null;
  const labeled = payees.map((p) => ({ id: p.id, name: payeeLabel(p), transfer: !!p.transfer_acct }));
  const key = args.payee?.trim().toLowerCase();
  const own = labeled.filter((p) => !p.transfer);
  const payee = args.payee && lookup(own.some((p) => p.name?.toLowerCase() === key) ? own : labeled, args.payee, "payee", "actual_payees");
  const category = args.category && lookup(categories, args.category, "category", "actual_categories");

  const parents = [];
  for (const a of account ? [account] : accounts) parents.push(...(await api.getTransactions(a.id, start_date, end_date)));
  parents.sort((x, y) => y.date.localeCompare(x.date) || (y.sort_order ?? 0) - (x.sort_order ?? 0) || x.id.localeCompare(y.id));

  const rows = [];
  for (const t of parents) {
    for (const p of t.is_parent ? (t.subtransactions ?? []) : [t]) {
      const pay = payeeById.get(p.payee ?? t.payee);
      if (payee && pay?.id !== payee.id) continue;
      if (category && p.category !== category.id) continue;
      if (min_amount != null && p.amount < min_amount) continue;
      if (max_amount != null && p.amount > max_amount) continue;
      if (text && ![p.notes, p !== t ? t.notes : null, payeeLabel(pay), t.imported_payee].some((s) => contains(s, text))) continue;
      const row = {
        id: p.id,
        date: t.date,
        amount: p.amount,
        account: accountName.get(t.account) ?? null,
        account_id: t.account,
        payee: pay?.name || null,
        payee_id: pay?.id ?? null,
        category: categoryName.get(p.category) ?? null,
        category_id: p.category ?? null,
        notes: p.notes || null,
      };
      if (pay?.transfer_acct) Object.assign(row, { transfer_account: accountName.get(pay.transfer_acct) ?? null, transfer_account_id: pay.transfer_acct });
      if (p !== t) row.split_of = t.id;
      rows.push(row);
    }
  }
  return { currency, money, rows };
}

export async function run(api, args = {}, today = new Date()) {
  const { currency, money, rows } = await search(api, args, today);
  const { items, ...paging } = page(rows, args.limit ?? 20, args.offset ?? 0);
  return { currency, ...paging, transactions: items.map((r) => ({ ...r, amount: money(r.amount) })) };
}
