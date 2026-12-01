# actual-budget-mcp

A small, read-only MCP server (stdio) for an [Actual Budget](https://actualbudget.org) file, through `@actual-app/api`.
The budget is cached in `$HOME/budget` and synced before every answer. Every tool answers one JSON text block.

## Tools

Small tools for a model in a chat. Each answer is small by default and says when more exists:
lists answer `total`, `offset`, `returned` and `next_offset` (null on the last page; otherwise call again with `offset` set to it).

Amounts come as `{"cents": -4210, "text": "-42,10 €"}`: exact integer cents (spending negative) and the text the budget would show,
in its currency, number format, symbol position and spacing as set in Actual (always two decimals). Answers carry `currency` (`"EUR"`),
or `null` with plain numbers when Actual's currency feature is off or no currency is set. IDs are resolved to names, with the IDs kept alongside.

| Tool | Parameters (all optional) | Answers |
|---|---|---|
| `actual_accounts` | `include_closed` (default false) | accounts with today's balance, `offbudget`, `closed`; `totals` of open accounts on and off budget; `closed_not_shown` |
| `actual_transactions` | `start_date`, `end_date` (YYYY-MM-DD; default all history up to today), `account`, `payee`, `category` (id or exact name, any case; a transfer payee also by its account name), `min_amount`, `max_amount` (signed cents: `max_amount: -5000` is "spent 50 or more"), `text` (in notes, for a split part also the whole split's, payee or transfer account name, or imported payee), `limit` (default 20, at most 100), `offset` | newest first; a split shows as its parts with `split_of`; transfers name `transfer_account` |
| `actual_budget_month` | `month` (YYYY-MM, default this month) | per group and category: `budgeted`, `spent`, `balance` (income: `received`); `budget_type`; `totals` (income, budgeted, spent, balance, and to_budget for an envelope budget); categories that are all zero are left out and counted in `zero_categories_left_out` |
| `actual_categories` | `name` (part of the category or group name), `limit` (default 50), `offset` | categories with group, income and hidden |
| `actual_payees` | `name` (part of the name), `limit` (default 50), `offset` | payees by name (a transfer payee by its account name); transfer payees name their account |

An unknown account, payee or category name answers `isError` and names the tool that lists them; a name shared by several asks for an id.

### `actual_snapshot`

Built for a sync, not for a chat: accounts with balances, categories, all transactions (splits replaced by their parts), and this month's
budgeted amounts, as one JSON object (contract version 1). Transactions are up to today (future-dated ones are left out). Amounts are integer cents.

## Variables

| Variable | |
|---|---|
| `ACTUAL_SERVER_URL` | required, the Actual server's address |
| `ACTUAL_SYNC_ID` | required, the budget's sync ID |
| `ACTUAL_API_KEY` | recommended: an API key from Actual › Settings › Security › API keys. Needs Actual 26.12 or newer |
| `ACTUAL_SESSION_TOKEN` | a session token, for a server that logs in with OpenID |
| `ACTUAL_PASSWORD` | the server password (Actual has no username) |
| `ACTUAL_ENCRYPTION_PASSWORD` | only for an end-to-end encrypted budget |

One of the three logins is required. If several are set, the first in the order API key, session token, password is used and one line on stderr names it (never the value).

Missing variables make it exit 1 and name what is missing. When Actual refuses the login, the tool answers `isError` with the method, the fix and Actual's own message.

## Run

```bash
npx -y github:EllaMaxine/actual-budget-mcp#v1.0.0
```

Pins `@actual-app/api` 26.12.0 (see `npm-shrinkwrap.json`). Needs Node 22 or later.

`node check.mjs` (with the variables set) calls every tool and prints counts and yes/no checks, never values: to compare with Actual, and to cross-check the tools against `actual_snapshot`.
Tests: `npm test`.
