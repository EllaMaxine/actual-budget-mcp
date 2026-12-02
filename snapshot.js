const pad = (n) => String(n).padStart(2, "0");
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Maps what @actual-app/api answers to the snapshot contract (version 1, see README). Imports nothing.
export async function snapshot(api, today) {
  const date = day(today);
  const month = date.slice(0, 7);
  const accounts = await api.getAccounts();
  const groups = await api.getCategoryGroups();
  const payees = new Map((await api.getPayees()).map((p) => [p.id, p]));

  const out = {
    version: 1,
    today: date,
    accounts: [],
    categories: groups.flatMap((g) =>
      (g.categories ?? []).map((c) => ({ id: c.id, name: c.name, group: g.name, income: !!g.is_income })),
    ),
    transactions: [],
    budgets: { month, items: [] },
  };

  for (const a of accounts) {
    out.accounts.push({
      id: a.id,
      name: a.name,
      offbudget: !!a.offbudget,
      closed: !!a.closed,
      balance: await api.getAccountBalance(a.id, today),
    });
    for (const t of await api.getTransactions(a.id, "1970-01-01", date)) {
      for (const p of t.is_parent ? (t.subtransactions ?? []) : [t]) {
        const payee = payees.get(p.payee ?? t.payee);
        out.transactions.push({
          id: p.id,
          account: t.account,
          date: t.date,
          amount: p.amount,
          payee: payee?.name ?? null,
          notes: p.notes ?? "",
          category: p.category ?? null,
          transfer_account: payee?.transfer_acct ?? null,
        });
      }
    }
  }

  const m = await api.getBudgetMonth(month);
  for (const g of m.categoryGroups)
    for (const c of g.categories ?? []) if (c.budgeted) out.budgets.items.push({ category: c.id, budgeted: c.budgeted });
  return out;
}
