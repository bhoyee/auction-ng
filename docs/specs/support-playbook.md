# Support playbook, ticket check and incident plan

Owner-approved 2026-12-17. No AI and no emergency switch: the owner chose to
leave both out for now.

## Playbook (Support › Playbook)

- One short guide per common problem: what the buyer says, what to check,
  what to do, when to pass it on and to whom, and what never to promise.
- The text lives in `packages/shared/src/support-playbook.ts`. It changes only
  through a normal code update, never from the portal. Figures (sign-in lock
  times, Buy Now hold, smallest withdrawal, free pickup days) are read from
  the same rules the code uses, so a guide can't quote an old number.
- Search matches every word typed; titles count most. A category filter
  narrows the list. Each guide has its own address
  (`/?section=support&view=playbook&guide=<id>`). On phones the list and the
  guide take turns.
- Anyone with `support.manage` can read it.

## Ticket check (beside each ticket)

`GET /admin/support/tickets/:id/check` (`support.manage`, no-store, read rate
limit). It only reads records, with a fixed number of queries, and loads
separately so tickets open as fast as before. Cleared tickets answer 410.

It lists, most urgent first: bidding, top-ups or withdrawals paused for
everyone; money Paystack received that isn't in the wallet; account suspended
or closed; wallet frozen; sign-in locked and until when; emails bouncing or
marked as spam; email not verified; the withdrawal in progress and its stage,
or one that failed in the last 7 days; the last top-up in the last 7 days;
a Buy Now payment in progress; held money; paid items waiting for pickup.
With nothing to report it says so. Times are in WAT.

It never shows why a wallet was frozen, why a withdrawal is being checked, or
what held up a transfer, so it needs no `risk.read`.

Each line links to its guide. **Add as staff note** copies the result into the
ticket as an internal note, once per check (a retry reuses the same key).
There are no buttons that change anything else.

## Wallet controls

Its own menu entry, Settings › Wallet controls (`wallet.manage`, admins by
default), with "deposits" reworded to "top-ups". Same box, same rules as
`docs/specs/wallet-controls.md`. Withdrawal approval stays in Fees and rules.

## Incident plan

`docs/INCIDENT_PLAN.md`: levels, roles, the first 15 minutes, one page per kind
of incident, buyer messages and a review form. It names roles only; contact
details stay out of the repository.

## Status message for buyers (Support › Status message)

- One short message (10 to 160 characters, plain words, no links or markup)
  at the top of every page of the buyer website and in the app. Two looks:
  warning (yellow) and information (indigo). Ready messages match the
  incident plan.
- It shows for 1, 3, 6, 12, 24, 48 or 72 hours and then ends by itself. It
  can be replaced or taken down at any time.
- Every support person can see it. Only staff with `support.lead` (team leads
  and admins) can change it, and it is a sensitive action: it needs a
  confirmation from the last ten minutes, because every buyer sees it.
- `PUT /admin/support/service-notice` checks the revision, is safe to retry
  with the same key, and writes an audit log row. Table `service_notice`, one
  row (migration `20270111090000_service_notice`).
- `GET /service-notice` is public and answers only the text, the look and the
  end time (`Cache-Control: public, max-age=30`; the API also keeps it for
  5 seconds). The website reads it on the server with the same 30-second cache
  as the catalogue, so it adds no script to pages; if it can't be read, pages
  load without it. The app checks on opening, every minute and when it comes
  back to the front; a tap hides it until the message changes. The app part
  reaches phones only with the next app update.
- If the whole server is down, buyers can't see it. The incident plan covers
  that case.
