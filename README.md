# actual-budget-mcp

A small MCP server (stdio) with one read-only tool, `actual_snapshot`. It opens an
[Actual Budget](https://actualbudget.org) file through `@actual-app/api` and answers one JSON text block:
accounts with balances, categories, all transactions (splits replaced by their parts), and this month's budgeted amounts.
Transactions are up to today (future-dated ones are left out). Amounts are integer cents. The budget is cached in `$HOME/budget` and synced before every answer.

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

`node check.mjs` (with the variables set) prints counts and yes/no checks, never values, to compare with Actual.
Tests: `npm test`.
