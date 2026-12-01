import { z } from "zod";
import { lookup } from "./common.js";
import { findPayee, gate } from "./writes.js";

export const name = "actual_create_rule";
export const description =
  "Create a rule in Actual that sets a category: either for one payee, or for transactions whose bank payee text (or notes) contains some text. " +
  "Give exactly one of payee or text. Rules apply to transactions added or imported from now on; existing ones keep their category " +
  "(change those with actual_set_transaction_category). If a rule with the same condition exists, nothing is written: the answer shows it and " +
  "a confirm token; call again with the same arguments and confirm to add another. Answers the new rule's id.";
export const inputSchema = {
  category: z.string().describe("Category id or exact name (any case) the rule sets."),
  payee: z.string().optional().describe("Payee id or exact name (any case): the rule matches this payee."),
  text: z.string().optional().describe("Text the rule looks for (any case), e.g. part of the payee name as the bank sends it."),
  text_in: z.enum(["imported_payee", "notes"]).optional().describe("Where text is looked for: imported_payee, the payee text as the bank sent it (default; also set when a transaction is added with a new payee), or notes."),
  confirm: z.string().optional().describe("The confirm token from this tool's previous answer, to add a rule with the same condition anyway."),
};
export const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export async function run(api, args) {
  const { confirm, text_in = "imported_payee" } = args;
  const text = args.text?.trim();
  if (!!args.payee === !!text) throw new Error("Give exactly one of payee or text.");
  const categories = await api.getCategories();
  const category = lookup(categories, args.category, "category", "actual_categories");
  let payee = null;
  if (args.payee) {
    const found = findPayee(await api.getPayees(), await api.getAccounts(), args.payee);
    if (found.account) throw new Error(`"${args.payee}" is an account, not a payee; a rule here matches a payee.`);
    if (found.unknown != null) throw new Error(`No payee with the id or name "${args.payee}". actual_payees lists them; or use text to match part of a name.`);
    payee = found.payee;
  }
  const condition = payee ? { field: "payee", op: "is", value: payee.id } : { field: text_in, op: "contains", value: text };
  const shown = payee ? { field: "payee", op: "is", value: payee.name, payee_id: payee.id } : condition;

  const same = (c) => c.field === condition.field && c.op === condition.op && String(c.value).toLowerCase() === String(condition.value).toLowerCase();
  const existing = (await api.getRules()).filter((r) => r.conditions?.length === 1 && same(r.conditions[0]));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const plan = { condition, category: category.id, existing: existing.map((r) => r.id) };
  if (existing.length) {
    const stop = gate(name, plan, confirm, {
      would_create: { condition: shown, sets_category: category.name, category_id: category.id },
      rules_with_this_condition: existing.map((r) => ({
        id: r.id,
        sets: r.actions.map((a) => ({ field: a.field, value: a.field === "category" ? (categoryName.get(a.value) ?? a.value) : a.value })),
      })),
    });
    if (stop) return stop;
  }

  const rule = await api.createRule({ stage: null, conditionsOp: "and", conditions: [condition], actions: [{ op: "set", field: "category", value: category.id }] });
  return {
    status: "written",
    rule: { id: rule.id, condition: shown, sets_category: category.name, category_id: category.id },
    note: "Applies to transactions added or imported from now on.",
    ...(existing.length ? { added_despite: existing.map((r) => r.id) } : {}),
  };
}
