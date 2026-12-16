# Database login and audit log

Owner-approved 2026-12-15, after a security audit. Part 4 of 4, first half. The trial of row rules on wallets, withdrawals and bank details is a separate change.

## Two logins

| Login           | Used by                                           | Can do                                                                                                      |
| --------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER` | Migrations, backups, restores, server scripts     | Everything (owner)                                                                                          |
| `giddydeal_app` | The API, the only app that connects to PostgreSQL | Read, add and change rows; delete only from listed tables; never change history, tables, triggers or logins |

Before this, the API used the owner's login. Anyone who got the API to run their SQL could have switched off the ledger's safety triggers, emptied tables or read files on the database server. The limited login can't. It is not a defence against changing ordinary rows, which the API must be able to do.

The rights are in `apps/api/prisma/app-login-access.ts`:

- `deletableTables`: where the code really deletes. **Add a table there in the change that starts deleting from it.** `tests/app-login-access.test.ts` fails otherwise.
- `addOnlyTables`: the audit log, ledger, bids and other history. Rows there can't be changed or locked.
- `ownerFunctions`: two small jobs that need the owner's rights: refreshing the report views and emptying old support text. Each accepts only fixed work.

`pnpm --filter api db:app-login` makes the login and gives it exactly these rights again. It runs after every migration, so new tables are covered, and it is safe while the API is running.

## Audit log

Entries can be added and read, never changed or deleted. Triggers enforce it for every login, the owner's included. One exception: the saved text of a support chat is emptied when the chat is cleared (docs/decisions.md 2026-12-07), at least 364 days after it closed. Who did what, and when, stays.

The API's login can change when a chat closed, so someone controlling the API could empty saved support text early. The entries themselves would stay.

Someone with the owner's login on the server could still remove the triggers. The daily copies off the server are the protection against that.

## Turning it on and off

On the server:

```
/opt/lotvanta/infra/deploy/database-login.sh status
/opt/lotvanta/infra/deploy/database-login.sh on
/opt/lotvanta/infra/deploy/database-login.sh off
```

`on` makes a password if there is none, makes the login, tries it, then starts a new API copy next to the old one. The old copy stops only when the new one is healthy; otherwise the setting goes back and nothing changes. `off` moves the API back to the owner's login the same way. The audit log stays protected either way.

Don't use `docker compose restart api` for this: it keeps the old settings.

**New password:** use a new name, because the running API needs the old password until it is replaced. Set `APP_DATABASE_USER` to a new name (for example `giddydeal_app2`), empty `APP_DATABASE_PASSWORD`, then run `database-login.sh on`. Afterwards remove the old login as the owner with `DROP OWNED BY giddydeal_app; DROP ROLE giddydeal_app;`.

A missing right shows as `permission denied for table …` (code 42501) in Engineering › System logs.

## Backups

Backups leave the rights out, so one also restores on a new server that has no `giddydeal_app` login yet. `restore.sh replace` runs `migrate` afterwards, which gives the rights back. It stops before touching anything if the running version's image is missing.

Tests: `tests/app-login-access.test.ts` and `apps/api/tests/app-login.test.ts`.
