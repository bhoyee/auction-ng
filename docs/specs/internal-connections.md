# Internal connections

Owner-approved 2026-12-15, after a security audit. Part 2 of 4 (part 1: [staff access policy](staff-access-policy.md)).

The worker asks the API to run jobs: saving bids, closing lots, withdrawals, emails, reconciliation and others. These 24 routes used to be open to the internet behind one long-lived key that was sent with every call and opened almost all of them.

## Three layers

1. **Caddy** answers 404 for `/internal/*`, `/payments/reconcile*` and `/pickup/storage/maintain*` on the API host. Provider webhooks (`/payments/webhook`, `/webhooks/brevo/email`) stay open and check their own signatures.
2. **The API** answers 404 to any of these calls that came through Caddy (it always adds `X-Client-IP`), so a lost Caddy rule does not reopen them.
3. **A signed service key** is required on every call.

## Service keys

`packages/shared/src/service-key.ts` signs, `apps/api/src/security/internal-job.ts` checks.

```
Authorization: Service v1.<issued at>.<nonce>.<HMAC-SHA-256>
```

The signature covers the method, the path, the time, the nonce and a hash of the body. So a copied key:

- works for one job only, with exactly that body;
- works once: used nonces are remembered until they expire;
- stops working after 60 seconds, or when the API restarts.

The secret itself is never sent. `RECONCILIATION_TOKEN`, `SEARCH_SYNC_TOKEN`, `SUPPORT_DELIVERY_TOKEN` and `BID_MAINTENANCE_TOKEN` are still separate, so a search key cannot run a money job.

Used nonces are kept in the API's memory, so saving bids gains no new dependency. During a deploy two API copies run for up to a minute, and one does not know the other's nonces. The private network, the 60-second life and the jobs' own idempotency cover that gap.

## Adding a job

Use `@InternalJob('BID_MAINTENANCE_TOKEN')` instead of `@Public()`, put the route under `/internal/`, and call it with `serviceAuthorization(secret, path, body)`. Never compare keys in a controller. `apps/api/tests/internal-jobs.test.ts` finds every such route, attacks it over HTTP and fails if Caddy does not block it.

## Redis password

Redis holds live bids and had no password. It only listens on the private Docker network, but anything that got into that network could have changed bids.

`REDIS_PASSWORD` is used by the API, live prices and the worker. It is turned on in two releases, because Redis starts before the apps in a deploy and a one-step change would cut off the running ones:

Set `REDIS_PASSWORD` in the server's `.env.production` before release A is merged (`openssl rand -hex 32`; done on the live server 2026-12-15). Without it every `docker compose` command stops, including the nightly backup.

1. **Release A:** the apps sign in as `default` with the password. An open Redis accepts any password for that user, so nothing changes yet.
2. **Release B:** Redis requires the password. Its health check and `infra/backup/backup.sh` sign in through `REDISCLI_AUTH` in the Redis container.

Release A also accepted the old plain `Bearer` key, because the API is updated before the worker and bids must keep saving in between. Release B refuses it. To go back past release A, first go back to release A.
