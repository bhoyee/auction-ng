# Buyer row rules

Owner-approved 2026-12-15, after a security audit. Part 4 of 4, second half. A trial on the tables that matter most.

## What it does

Every query is meant to say whose records it wants. If one forgets, a buyer could see or change another buyer's money records. With row rules, PostgreSQL checks this itself: while the API answers a signed-in buyer, only that buyer's rows exist in

- `wallets`
- `withdrawals`
- `withdrawal_banks` and `withdrawal_bank_changes`
- `virtual_accounts` (top-up account numbers)

Other buyers' rows can't be read, changed or locked, and a row can't be added in their name. Joins and plain SQL are covered too.

It protects against mistakes in our code. It does not stop someone who can run any SQL they like as the API, because they could name another buyer. The other tables, the ledger's among them, rely on the code as before.

## How it works

1. The guard (`apps/api/src/auth/auth-guard.ts`) notes the buyer's id for the request.
2. `apps/api/src/database/buyer-rows.ts` names that buyer in `auction_ng.buyer_id` at the start of every transaction. The name ends with the transaction, so no connection remembers it. A query on these tables outside a transaction gets one of its own.
3. The `buyer_own_rows` policy on each table compares `user_id` with that name.

If nobody is named, every row shows. That is the case for staff, workers, webhooks, public pages, server tools and older versions of the API. The owner's login is never limited, so the rules need the limited login (docs/specs/database-login.md). Local development uses the owner's login; tests make a limited one with `apps/api/tests/limited-login.ts`.

## Work on other buyers' records

A few buyer requests must touch someone else's rows:

| Request                   | Why                                                 |
| ------------------------- | --------------------------------------------------- |
| Buy Now                   | Gives the other bidders their held money back       |
| Adding or changing a bank | Checks that the account isn't another buyer's       |
| Getting a top-up account  | Checks that Paystack's answer isn't another buyer's |

They use `acrossBuyers`, or `acrossBuyersIn` inside a transaction. Keep the work inside as small as possible. When new work like this is missed, the row is not found: the ledger stops with "Wallet not found." and moves nothing.

**Adding a table:** give it `user_id`, add the policy in a migration, and add it to the three lists in `buyer-rows.ts`. `tests/buyer-row-rules.test.ts` checks that they match the schema.

## Turning it off

On the server, set `BUYER_ROW_RULES=off` in `/opt/lotvanta/.env.production`, then run

```
/opt/lotvanta/infra/deploy/database-login.sh on
```

That starts a new API copy with the new setting before it stops the old one. Nothing in the database changes.

Tests: `tests/buyer-row-rules.test.ts`, `apps/api/tests/buyer-row-rules.test.ts` and the last Buy Now cases in `apps/api/tests/purchases.test.ts`.
