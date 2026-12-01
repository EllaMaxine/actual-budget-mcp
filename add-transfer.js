import { randomUUID } from "node:crypto";
import { z } from "zod";
import { day, lookup, moneyFormat } from "./common.js";
import { describe, gate, names, openAccount, readBack, sameDayAmount } from "./writes.js";

export const name = "actual_add_transfer";
export const description =
  "Move money from one account to another: Actual adds the outflow in from_account and the matching inflow in to_account, linked as a transfer. " +
  "Amount in cents, positive (the amount moved). If from_account already has an outflow of that amount on that day, nothing is written: " +
  "the answer shows it and a confirm token; call again with the same arguments and confirm to add it anyway. Answers both ids.";
export const inputSchema = {
  from_account: z.string().describe("Account the money leaves: id or exact name (any case)."),
  to_account: z.string().describe("Account the money goes to: id or exact name (any case)."),
  amount: z.number().int().min(1).describe("Cents moved, positive (5000 moves 50,00)."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional().describe("YYYY-MM-DD (default today)."),
  category: z.string().optional().describe("Only for a transfer from an on-budget to an off-budget account (it counts as spending): category id or exact name."),
  notes: z.string().optional(),
  confirm: z.string().optional().describe("The confirm token from this tool's previous answer, to add despite a possible duplicate."),
};
export const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export async function run(api, args, today = new Date()) {
  const { amount, confirm } = args;
  const notes = args.notes?.trim() || null;
  const date = args.date ?? day(today);
  const { currency, money } = await moneyFormat(api);
  const n = await names(api);
  const from = openAccount(n.accounts, args.from_account);
  const to = openAccount(n.accounts, args.to_account);
  if (from.id === to.id) throw new Error("from_account and to_account are the same account.");
  const category = args.category ? lookup(n.categories, args.category, "category", "actual_categories") : null;
  if (category && (from.offbudget || !to.offbudget))
    throw new Error("A category only applies to a transfer from an on-budget to an off-budget account; Actual drops it otherwise. Leave category out.");
  const payee = n.payees.find((p) => p.transfer_acct === to.id);
  if (!payee) throw new Error(`Actual has no transfer payee for "${to.name}"; open the account once in Actual and try again.`);

  const duplicates = await sameDayAmount(api, from.id, date, -amount);
  const plan = { from: from.id, to: to.id, date, amount, category: category?.id ?? null, notes, duplicates: duplicates.map((t) => t.id) };
  if (duplicates.length) {
    const stop = gate(name, plan, confirm, {
      currency,
      would_add: { date, amount: money(amount), from_account: from.name, from_account_id: from.id, to_account: to.name, to_account_id: to.id, category: category?.name ?? null, notes },
      possible_duplicates: duplicates.map((t) => describe(t, n, money)),
    });
    if (stop) return stop;
  }

  const id = randomUUID();
  await api.addTransactions(from.id, [{ id, date, amount: -amount, payee: payee.id, category: category?.id ?? null, notes }], { runTransfers: true, learnCategories: false });
  const out = await readBack(api, id);
  if (!out) return { status: "unknown", currency, id, warning: `Actual accepted the transfer but cannot find it by its id; check "${from.name}" in Actual before adding it again.` };
  const back = out.transfer_id ? await readBack(api, out.transfer_id) : null;
  return {
    status: "written",
    currency,
    from: describe(out, n, money),
    to: back ? describe(back, n, money) : null,
    ...(back ? {} : { warning: `Actual did not add the inflow in "${to.name}"; check both accounts in Actual.` }),
    ...(duplicates.length ? { added_despite: duplicates.map((t) => t.id) } : {}),
  };
}
