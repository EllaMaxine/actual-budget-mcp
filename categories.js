import { z } from "zod";
import { contains, page } from "./common.js";

export const name = "actual_categories";
export const description =
  "List categories with their group, optionally filtered by part of the category or group name. " +
  "Answers one page: when next_offset is not null, call again with offset=next_offset.";
export const inputSchema = {
  name: z.string().optional().describe("Part of the category or group name (any case)."),
  limit: z.number().int().min(1).max(200).optional().describe("Rows per page (default 50)."),
  offset: z.number().int().min(0).optional().describe("Rows to skip; use next_offset from the previous answer."),
};

export async function run(api, { name: q, limit = 50, offset = 0 } = {}) {
  const rows = (await api.getCategoryGroups()).flatMap((g) =>
    (g.categories ?? [])
      .filter((c) => contains(c.name, q) || contains(g.name, q))
      .map((c) => ({ id: c.id, name: c.name, group: g.name, group_id: g.id, income: !!g.is_income, hidden: !!(c.hidden || g.hidden) })),
  );
  const { items, ...paging } = page(rows, limit, offset);
  return { ...paging, categories: items };
}
