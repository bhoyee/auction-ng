# Incident plan

What to do when something goes wrong on GiddyDeal. It lives on GitHub so it
can still be read when our own sites are down. Owner-approved 2026-12-17.

This file names roles, not people. Keep the contact list (names, phone
numbers, who is on call) in a private place the whole team can reach, never
in this repository. No passwords or keys here either.

## Roles

| Role          | Who                                                | Decides                                                                                   |
| ------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Owner         | The business owner                                 | Anything that affects buyers’ money, going public about a problem, law and police matters |
| Incident lead | The first admin to respond, until they hand over   | What to pause, who does what, when it is over                                             |
| Engineer      | Whoever can reach the server (`ssh giddydeal-vps`) | Rollback, restarts, fixes                                                                 |
| Finance       | Staff with finance access                          | Checking and correcting money, with Paystack                                              |
| Support lead  | Senior support staff                               | What buyers are told, and when                                                            |

One person can hold more than one role. If the incident lead can’t reach the
owner within 30 minutes on a level 1 incident, they act and tell the owner as
soon as they can.

## How serious is it?

| Level           | Examples                                                                                                  | Respond           |
| --------------- | --------------------------------------------------------------------------------------------------------- | ----------------- |
| **1: stop now** | Money added or taken wrongly, a suspected break-in or data leak, the site down while auctions are closing | At once, any hour |
| **2: urgent**   | Top-ups not arriving, bidding stuck on some lots, the app failing for many buyers, the disk nearly full   | Within 1 hour     |
| **3: fix soon** | One feature broken with a way round it, slow pages, one buyer affected                                    | Next working day  |

When unsure, treat it as the higher level.

## First 15 minutes

1. **Write down the time** and what you saw, and start a running log (time, what was done, by whom). Use it for the review.
2. **Tell the incident lead and the owner** through the private contact list.
3. **Check how wide it is:** staff portal › Engineering › System health and System logs; Sentry for errors; GitHub › Actions for a failed deploy or an Uptime watchdog alert; ask support what buyers are reporting.
4. **Stop the damage, using the controls that already exist** (smallest first):
   - One lot wrong: Auctions › Live monitor › the lot’s menu › **Pause lot**.
   - Bidding wrong everywhere: Auctions › Live monitor › **Pause all bidding** (admin; type PAUSE and a reason). Every lot keeps its remaining time; resume with **Resume all bidding**.
   - Money coming in or going out wrongly: Settings › **Wallet controls** (admin). Pause new top-ups, new withdrawals or both, with a reason. Payments and withdrawals already started still finish, and money sent to a buyer’s own top-up account number is still added. Bidding is not affected.
   - One buyer’s money at risk: Buyers › the buyer › **Freeze wallet**.
   - A bad update: roll back (see below).
5. **Tell buyers** if they can see the problem: Support › **Status message** (support team leads and admins) shows a short message at the top of every page and in the app, using the ready messages below. If our site is down, use email and social media instead. Support uses the playbook guides for single questions.
6. **Don’t delete anything:** no records, logs, backups or Docker volumes. They are the evidence and the way back.

## Playbooks

### Site or app down

- Check whether it is one service or the whole server: from GitHub, the Uptime watchdog run; on the server, `docker compose -f docker-compose.prod.yml --env-file .env.production ps` in `/opt/lotvanta`.
- Whole server unreachable (Cloudflare 522/523): the watchdog restarts it through Contabo by itself, once an hour at most. If not, restart it from the Contabo panel.
- One service unhealthy: read its log (`$C logs --tail=200 api`), then `$C restart <service>`. A deploy never replaces a healthy service with an unhealthy one, so a failed deploy leaves the old version serving.
- After it comes back: check that bids, top-ups and the closing worker caught up (Live monitor, Finance › Reconciliation, System health).
- Buyers can’t see our site at all, so post on our social pages and email if it lasts more than 15 minutes.

### Bidding stuck or wrong

- **Pause all bidding** first if prices, times or winners look wrong on many lots. Bids and held money stay as they are.
- Look at System health (Redis, worker, closing) and the worker log.
- Bids live in PostgreSQL and Redis together; never delete bids or reset Redis by hand. Restore only from backups, and only with the engineer and owner agreeing.
- Resume only when new bids are accepted correctly on a test lot.

### Paystack problems (top-ups not arriving, transfers failing)

- Check the Paystack status page and the Paystack dashboard.
- If top-ups or withdrawals are failing for everyone, pause them in **Wallet controls** so buyers aren’t charged into a broken flow.
- Money Paystack received but we didn’t add appears in Finance › Reconciliation. Finance credits each one once, from there only.
- Never credit or debit wallets by hand in the database. Corrections go through Finance › Reconciliation › Post correction.

### Wrong balances

- Level 1. Pause new top-ups and withdrawals in **Wallet controls**. If bids could be affected, **Pause all bidding** too.
- Freeze the wallets involved (Buyers › Freeze wallet).
- Finance compares with Paystack in Finance › Reconciliation and the ledger. The ledger is the record; never edit it directly.
- Keep the pre-deploy and daily backups; don’t restore over live money data without the owner’s yes.

### Suspected break-in or leaked data

- Level 1. Tell the owner at once.
- Keep the evidence: don’t restart or wipe anything before taking notes, and save the System logs and the staff portal’s Audit log.
- Shut the way in: on the staff member’s page (Settings › Staff and roles) use **Sign out everywhere**, then **Deactivate**; freeze affected wallets, and pause withdrawals in **Wallet controls** so money can’t be sent out.
- Change any secret that may have leaked: the server’s environment file, the Paystack keys (Paystack dashboard), Cloudflare and GitHub tokens. Redeploy afterwards.
- If buyers’ personal data may have leaked, the owner decides how to tell them and the regulator. Under the Nigeria Data Protection Act 2023 the Nigeria Data Protection Commission must be told within 72 hours of finding a breach that puts people at risk; get legal advice.

### Disk nearly full

- `df -h` on the server. Docker images and logs are the usual cause.
- Remove only old images (`docker image prune` keeps the ones in use), never volumes and never `/var/backups/lotvanta`.
- If the database disk fills, PostgreSQL stops writing; treat it as level 1.

### Bad update

- Roll back: GitHub › Actions › **Deploy to VPS** › Run workflow with the last good commit. On the server, `/opt/lotvanta/infra/deploy/deploy.sh <commit>` works for the last three versions.
- Database migrations only go forward. If a migration must be undone, restore the pre-deploy backup with `infra/backup/restore.sh replace <file>`; it asks you to type RESTORE. This loses everything since the backup, so only with the owner’s yes.
- Phone app updates: publish the last good app code again with `pnpm mobile:update` from that commit (see `docs/deploy.md`, Mobile app updates).

## Messages for buyers

Keep them short, true and calm. Don’t blame anyone, and don’t give a time you
aren’t sure of.

- **Site slow or down:** “Some pages aren’t loading right now. We’re fixing it. Your wallet and bids are safe.”
- **Bidding paused:** “Bidding is paused for a short while to fix a problem. Every item keeps its remaining time, and your bids and held money are safe.”
- **Top-ups paused:** “Top-ups are paused for a short while. Money you have already sent will still be added. Your balance is safe.”
- **Withdrawals paused:** “New withdrawals are paused for a short while. Withdrawals already on their way will still be paid.”
- **Fixed:** “Everything is working again. Thanks for your patience. If something still looks wrong, contact support.”

## Ending it

The incident lead says when it is over: the cause is fixed or safely
contained, paused controls are back on, and money is reconciled. Tell buyers
it is fixed.

## Review (within 5 working days)

Copy this into a private note and fill it in:

- What happened, and how buyers were affected (how many, how long, any money).
- Timeline from the running log.
- What worked, and what slowed us down.
- The cause.
- Actions, each with one owner and a date.

No blame: the aim is to make the next one smaller.
