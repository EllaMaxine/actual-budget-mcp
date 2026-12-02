import { randomUUID } from "node:crypto";
import { z } from "zod";
import { day, lookup, moneyFormat } from "./common.js";
import { describe, findPayee, gate, names, openAccount, readBack, sameDayAmount } from "./writes.js";

export const name = "actual_add_transaction";
export const description =
  "Add one transaction to an account. Amount in cents, signed: spending is negative (-4210 is 42,10 spent). " +
  "If the account already has a transaction on that day with that amount, or the payee is new, nothing is written: the answer shows " +
  "what it found and a confirm token; call again with the same arguments and confirm to add it anyway. " +
  "Actual's rules run on it, as in the app. Answers what was written, with its id. For money between two accounts use actual_add_transfer.";
export const inputSchema = {
  account: z.string().describe("Account id or exact name (any case); actual_accounts lists them."),
  amount: z.number().int().describe("Cents, signed: spending negative, income positive."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional().describe("YYYY-MM-DD (default today)."),
  payee: z.string().optional().describe("Payee id or exact name (any case). A name Actual does not know creates that payee (after a confirm)."),
  category: z.string().optional().describe("Category id or exact name (any case); actual_categories lists them. Not for an off-budget account."),
  notes: z.string().optional(),
  confirm: z.string().optional().describe("The confirm token from this tool's previous answer, to add despite a possible duplicate or a new payee."),
};
export const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export async function run(api, args, today = new Date()) {
  const { amount, confirm } = args;
  const notes = args.notes?.trim() || null;
  const date = args.date ?? day(today);
  const { currency, money } = await moneyFormat(api);
  const n = await names(api);
  const account = openAccount(n.accounts, args.account);
  const category = args.category ? lookup(n.categories, args.category, "category", "actual_categories") : null;
  if (category && account.offbudget) throw new Error(`"${account.name}" is off budget, so its transactions have no category; leave category out.`);

  const found = args.payee ? findPayee(n.payees, n.accounts, args.payee) : {};
  if (found.account) throw new Error(`"${args.payee}" is an account; for money between two accounts use actual_add_transfer.`);
  if (found.unknown === "") throw new Error("payee is empty; leave it out for no payee.");
  const payee = found.payee ?? null;
  const newPayee = found.unknown ?? null;

  const duplicates = await sameDayAmount(api, account.id, date, amount);
  const plan = { account: account.id, date, amount, payee: payee?.id ?? null, new_payee: newPayee, category: category?.id ?? null, notes, duplicates: duplicates.map((t) => t.id) };
  if (duplicates.length || newPayee) {
    const similar = newPayee ? n.payees.filter((p) => p.name && !p.transfer_acct && (p.name.toLowerCase().includes(newPayee.toLowerCase()) || (p.name.length >= 3 && newPayee.toLowerCase().includes(p.name.toLowerCase())))) : [];
    const stop = gate(name, plan, confirm, {
      currency,
      would_add: { date, amount: money(amount), account: account.name, account_id: account.id, payee: payee?.name ?? newPayee, payee_id: payee?.id ?? null, category: category?.name ?? null, category_id: category?.id ?? null, notes },
      ...(duplicates.length ? { possible_duplicates: duplicates.map((t) => describe(t, n, money)) } : {}),
      ...(newPayee ? { new_payee: newPayee, similar_payees: similar.slice(0, 5).map((p) => ({ id: p.id, name: p.name })) } : {}),
    });
    if (stop) return stop;
  }

  const id = randomUUID();
  const tx = { id, date, amount, category: category?.id ?? null, notes, ...(payee ? { payee: payee.id } : newPayee ? { payee_name: newPayee } : {}) };
  await api.addTransactions(account.id, [tx], { runTransfers: true, learnCategories: false });
  const stored = await readBack(api, id);
  if (!stored) return { status: "unknown", currency, id, warning: `Actual accepted the transaction but cannot find it by its id; check "${account.name}" in Actual before adding it again.` };
  const after = newPayee ? await names(api) : n;
  const changedByRules = ["category", "notes", "date", "amount"].filter((f) => (stored[f] ?? null) !== (tx[f] ?? null));
  if (payee ? stored.payee !== payee.id : newPayee && after.payee.get(stored.payee)?.toLowerCase() !== newPayee.toLowerCase()) changedByRules.push("payee");
  if (stored.account !== account.id) changedByRules.push("account");
  return {
    status: "written",
    currency,
    transaction: describe(stored, after, money),
    ...(newPayee ? { payee_created: true } : {}),
    ...(changedByRules.length ? { changed_by_rules: changedByRules } : {}),
    ...(duplicates.length ? { added_despite: duplicates.map((t) => t.id) } : {}),
  };
}
