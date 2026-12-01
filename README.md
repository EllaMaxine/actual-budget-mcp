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
| `ACTUAL_SESSION_TOKEN` | a session token, for a server that logs in with OpenID |
| `ACTUAL_PASSWORD` | the server password; one of the two is required, the token wins if both are set |
| `ACTUAL_ENCRYPTION_PASSWORD` | only for an end-to-end encrypted budget |

Missing variables make it exit 1 and name what is missing. A wrong or expired token makes the tool answer
`isError` with Actual's message.

## Run

```bash
npx -y github:EllaMaxine/actual-budget-mcp#v1.0.0
```

Pins `@actual-app/api` 26.11.0 (see `npm-shrinkwrap.json`). Needs Node 22 or later.

`node check.mjs` (with the variables set) prints counts and yes/no checks, never values, to compare with Actual.
Tests: `npm test`.
