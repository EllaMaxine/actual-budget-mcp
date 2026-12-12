# actual-budget-mcp

A small MCP server (stdio, or HTTP with a bearer token) for an [Actual Budget](https://actualbudget.org) file, through `@actual-app/api`: read tools, and write tools
that preview first (switched off with `ACTUAL_READ_ONLY=1`).
The budget is cached in `~/.cache/actual-budget-mcp` (or `ACTUAL_DATA_DIR`) and synced before every answer. It never uploads the whole budget file (changes reach the server as sync messages): Actual's server refuses an API key for that upload, and the library would then drop the key, so every later sync failed as "unauthorized" once the cached copy was a week old. Every tool answers one JSON text block.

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

### Write tools

| Tool | Parameters | Writes |
|---|---|---|
| `actual_add_transaction` | `account`, `amount` (signed cents), optional `date` (default today), `payee`, `category`, `notes`, `confirm` | one transaction; Actual's rules run on it as in the app |
| `actual_add_transfer` | `from_account`, `to_account`, `amount` (positive cents moved), optional `date`, `category` (only on-budget → off-budget), `notes`, `confirm` | the outflow and the linked inflow |
| `actual_set_transaction_category` | `transactions` (1–100 ids), `category` (id or name, or null for none), `confirm` | the category of each; every id is checked first, and if one cannot take a category nothing changes |
| `actual_set_budget_amount` | `category`, `amount` (cents), optional `month` (default this month), `confirm` | the month's budgeted amount for the category (replaces it) |
| `actual_create_rule` | `category` and one of `payee` or `text` (with `text_in`: `imported_payee`, the default, or `notes`), `confirm` | a rule "payee is …" or "… contains text" → set category; applies from now on |

So that writes can be trusted:

> The confirm step guards against stale and duplicate writes. It is **not** a human approval: the model receives the token and can
> call again on its own. To approve each write yourself, use your MCP client's per-tool approval, or set `ACTUAL_READ_ONLY=1`.

- **Preview first.** A write that changes existing data (`actual_set_transaction_category`, `actual_set_budget_amount`) answers
  `"status": "preview"` with the before and after, writes nothing, and hands out a `confirm` token. Calling again with the same arguments and
  that token applies exactly the previewed change. The token is an HMAC of the request and the data it changes, keyed with a secret made
  when the server starts, so it can only come from a preview, and it goes stale (a fresh preview, `stale` says why) when the budget changed
  in between or the server restarted. Nothing else is kept on the server.
- **Duplicate check.** `actual_add_transaction` and `actual_add_transfer` preview instead of writing when the account already has a transaction
  on that day with that amount (`possible_duplicates`), and so does `actual_add_transaction` for a payee Actual does not know yet (`new_payee`,
  with `similar_payees`, so a typo does not become a payee). `actual_create_rule` does the same when a rule with the same condition exists.
- **Read-only switch.** `ACTUAL_READ_ONLY=1` (or `true`, `yes`, `on`) leaves the write tools out of the tool list, so a client cannot offer them.
  Any value other than those and `0`/`false`/`no`/`off` also keeps them out, and stderr says so.
- **Clear answers.** `"status": "written"` with the ids written (both sides of a transfer, the new rule) and, for a change, the previous
  value (`category_before`, `budgeted_before`), so it can be undone with the same tool. When Actual's rules changed a new transaction,
  `changed_by_rules` names the fields. After a write the budget is synced again, so the change is on the server when the answer comes.
  Tool calls run one at a time, so a sync never lands in the middle of another call.
  A call that gets no answer within 120 s (a server or sync that hangs) answers `isError` instead of waiting forever; a write may still
  land when it finishes, so read it back before trying again. On SIGINT, SIGTERM or the client closing stdin, the server lets the running call
  finish and closes the budget, which also signs a password session out.
- Refused with a message, nothing written: closed accounts, an account as a payee (use a transfer), a category for an off-budget account or for
  a transfer between two on-budget accounts, a split as a whole (change its parts), income in an envelope budget, a month Actual has no budget for.

### Resources and prompts

Besides tools, the server offers MCP **resources** (read-only context a client can attach) and **prompts** (ready-made requests a client can
offer). Both are short plain text built on the read tools, so their figures are the same; spending reads as a positive figure there.

| Resource | |
|---|---|
| `actual://budget/this-month` | this month's totals (income, budgeted, spent, left, to budget), budgeted / spent / left per category group, categories over budget |
| `actual://accounts` | open accounts with today's balance, on and off budget, with totals |
| `actual://categories` | every category by group, by the names the tools accept (a name used twice carries its id) |

| Prompt | Arguments (all optional) | Hands the model |
|---|---|---|
| `monthly_review` | `month` (YYYY-MM) | the month's budget summary, spending per category with the average of the up to 3 months before (those with any spending), and payments that stand out: at least twice the payee's usual (median of 2+ payments before), or a new payee among the month's 10 largest |
| `where_did_the_money_go` | `start`, `end` (YYYY-MM-DD, or YYYY-MM for a whole month; default this month to today), `category` | spending by category and top payees, or by payee within the category, and the largest payments |
| `budget_check` | `month` | what is left per category: overspent, nearly used up (under 10% left), still available; days left in the month |

Spending here means money out of on-budget accounts, net of refunds in expense categories, without income categories, money in without a
category, or transfers between your own accounts (a transfer to an off-budget account with a category counts). Each prompt asks for a short answer and names the tools for more detail.

### `actual_snapshot`

Built for a sync, not for a chat: accounts with balances, categories, all transactions (splits replaced by their parts), and this month's
budgeted amounts, as one JSON object (contract version 1). Transactions are up to today (future-dated ones are left out). Amounts are integer cents.

## Variables

| Variable | |
|---|---|
| `ACTUAL_SERVER_URL` | required, the Actual server's address |
| `ACTUAL_SYNC_ID` | required, the budget's sync ID |
| `ACTUAL_API_KEY` | recommended: an API key from Actual › Settings › General › Security › API keys. Needs Actual 26.12 or newer |
| `ACTUAL_SESSION_TOKEN` | a session token, for a server that logs in with OpenID |
| `ACTUAL_PASSWORD` | the server password (Actual has no username) |
| `ACTUAL_ENCRYPTION_PASSWORD` | only for an end-to-end encrypted budget |
| `ACTUAL_READ_ONLY` | `1` hides the write tools (see above); unset, they are listed |
| `ACTUAL_DATA_DIR` | where the decrypted budget is cached, `~/.cache/actual-budget-mcp` by default (created private to the user) |
| `TZ` | the time zone for "today" (default dates, this month, future transactions left out). Set it to yours, e.g. `Europe/Amsterdam`, when the server runs in UTC, as containers usually do |

One of the three logins is required. If several are set, the first in the order API key, session token, password is used and one line on stderr names it (never the value).

Missing variables make it exit 1 and name what is missing. When Actual refuses the login, the tool answers `isError` with the method, the fix and Actual's own message. A login Actual accepted when the budget was opened and refused later (a key revoked or deleted, a session ended, the budget deleted, uploaded again or no longer open to that user) says so, with the checks for that case and Actual's reason code instead of its generic "unknown problem opening" text.

## HTTP

Over stdio by default. For a client that connects to an address instead of starting a process, the server can speak
[MCP streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) instead:

| Variable | |
|---|---|
| `MCP_HTTP_PORT` | switches HTTP on, at this port (`--http` also switches it on, at port 3000) |
| `MCP_BEARER_TOKEN` | required with HTTP, at least 16 characters (e.g. `openssl rand -hex 32`); every request needs `Authorization: Bearer <token>` |
| `MCP_HTTP_HOST` | the address to listen on, `127.0.0.1` by default. Anything else makes it reachable from the network: a deliberate choice, and then put TLS in front of it |

```bash
MCP_HTTP_PORT=3000 MCP_BEARER_TOKEN=$(openssl rand -hex 32) npx -y @ellamaxine/actual-budget-mcp@1.0.0
# actual-budget-mcp: MCP over HTTP at http://127.0.0.1:3000/mcp (bearer token required)
```

- The endpoint is `POST /mcp`. A request without the right token gets 401, whatever its path; with it, other paths get 404 and other methods 405.
- There is no unauthenticated mode: without a token (or with a shorter one) it exits 1 and says why. The token is never logged.
- Stateless: each request gets its own MCP server, answers JSON (no streams, no MCP sessions). All requests share one open budget,
  synced before every answer as over stdio, and tool calls run one at a time so a sync never lands in the middle of another call.
- No OAuth sign-in yet (for hosted connectors).

## Run

```bash
npx -y @ellamaxine/actual-budget-mcp@1.0.0
```

The unscoped `actual-budget-mcp` on npm is a different project. Straight from GitHub, without npm's registry: `npx -y github:EllaMaxine/actual-budget-mcp#v1.0.0`.
MCP clients that read the [MCP registry](https://registry.modelcontextprotocol.io) find it as `io.github.EllaMaxine/actual-budget-mcp`.
Each [release](https://github.com/EllaMaxine/actual-budget-mcp/releases) names the `@actual-app/api` version it pins, which should match your Actual server's version.

Pins `@actual-app/api` 26.12.0 and its direct dependencies exactly; a clone with `npm ci` also pins every transitive one (`package-lock.json`, not published: a shrinkwrap made npm compile `better-sqlite3` instead of using its prebuilt binary). Needs Node 22 or later.

`node check.mjs` (with the variables set) calls every read tool and prints counts and yes/no checks, never values: to compare with Actual, and to cross-check the tools against `actual_snapshot`.
It always runs the server with `ACTUAL_READ_ONLY=1`, so it cannot write to the budget.
Tests: `npm test`. The write tools, resources and prompts are tested against Actual's own engine on a throwaway local budget (no server needed); the call path in `server.js` (sync, warnings, retry, timeout, cancellation, shutdown) against a fake api.

To release: `npm version <version> --no-git-tag-version`, the same version twice in `server.json` (`npm test` checks they agree), merge, then push a tag `v<version>`.
The `release` workflow tests that commit, publishes it to npm with provenance (npm's trusted publishing, no token), makes the GitHub release and publishes `server.json` to the MCP registry. An npm version can never be published again, so a fix needs a new version.
