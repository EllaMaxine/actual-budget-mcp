import { z } from "zod";
import { contains, page } from "./common.js";

export const name = "actual_payees";
export const description =
  "List payees by name, optionally filtered by part of the name. Transfer payees name their account. " +
  "Answers one page: when next_offset is not null, call again with offset=next_offset.";
export const inputSchema = {
  name: z.string().optional().describe("Part of the payee name (any case)."),
  limit: z.number().int().min(1).max(200).optional().describe("Rows per page (default 50)."),
  offset: z.number().int().min(0).optional().describe("Rows to skip; use next_offset from the previous answer."),
};

export async function run(api, { name: q, limit = 50, offset = 0 } = {}) {
  const accountName = new Map((await api.getAccounts()).map((a) => [a.id, a.name]));
  const rows = (await api.getPayees())
    .map((p) => {
      const row = { id: p.id, name: p.name || null };
      if (p.transfer_acct) Object.assign(row, { transfer_account: accountName.get(p.transfer_acct) ?? null, transfer_account_id: p.transfer_acct });
      return row;
    })
    .filter((r) => contains(r.name, q) || contains(r.transfer_account, q))
    .sort((a, b) => (a.name ?? a.transfer_account ?? "").localeCompare(b.name ?? b.transfer_account ?? "") || a.id.localeCompare(b.id));
  const { items, ...paging } = page(rows, limit, offset);
  return { ...paging, payees: items };
}
