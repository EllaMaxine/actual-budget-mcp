import { z } from "zod";
import { moneyFormat } from "./common.js";

export const name = "actual_accounts";
export const description =
  "List the budget's accounts with today's balance, on/off budget and closed. Closed accounts are left out unless include_closed is true. Amounts: cents (integer) and text in the budget's currency.";
export const inputSchema = {
  include_closed: z.boolean().optional().describe("Also list closed accounts (default false)."),
};

export async function run(api, { include_closed = false } = {}, today = new Date()) {
  const { currency, money } = await moneyFormat(api);
  const all = await api.getAccounts();
  const shown = all.filter((a) => include_closed || !a.closed);
  const out = { currency, accounts: [], totals: { on_budget: 0, off_budget: 0 }, closed_not_shown: all.length - shown.length };
  for (const a of shown) {
    const balance = await api.getAccountBalance(a.id, today);
    out.accounts.push({ id: a.id, name: a.name, offbudget: !!a.offbudget, closed: !!a.closed, balance: money(balance) });
    if (!a.closed) out.totals[a.offbudget ? "off_budget" : "on_budget"] += balance;
  }
  out.totals = { on_budget: money(out.totals.on_budget), off_budget: money(out.totals.off_budget) };
  return out;
}
