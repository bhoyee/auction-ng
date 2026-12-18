# TASKS.md — Auction NG build plan

Winner slider badge (2026-12-16, owner approved): “VERIFIED WINNER” on two lines, with illustrative content retained by explicit request. Targeted browser review at 360/768/1280, lint, formatting and shared-UI types passed. Owner approved GitHub push, merge and deployment after preview; actual completed wins remain a separate integration. See docs/design/winner-badge.

Place this file at `docs/TASKS.md`. Agents work on **one task per session**, in order, unless told otherwise.
Each task lists what it depends on, what to build, and how we know it's done.
Mark status as `[ ]` todo, `[~]` in progress, `[x]` done (with PR link).

Tasks marked **MONEY/BID** need human review before merge.

---

## Milestone 0 — Foundations

### [ ] T01 — Monorepo skeleton and local services

**Depends on:** nothing
**Build:**

- pnpm workspaces + Turborepo with the layout in AGENTS.md §3 (empty but runnable apps).
- `apps/web`, `apps/admin` (Next.js + Tailwind), `apps/api` (NestJS with `/health`), `apps/realtime` (Socket.IO server with `/health`), `apps/worker` (BullMQ boot), `apps/mobile` (Expo with expo-router, one screen).
- `packages/shared`, `packages/api-client`, `packages/ui`, `packages/config` (shared ESLint, TS, Tailwind configs).
- `docker-compose.yml` with postgres 16, redis 7, meilisearch; `.env.example`.
- All root scripts from AGENTS.md §4.
- GitHub Actions CI: install, lint, typecheck, test, build.
  **Done when:**
- `pnpm install && docker compose up -d && pnpm dev` starts every app; health endpoints return 200.
- The Expo app opens in Expo Go and shows a placeholder screen.
- CI passes on a fresh clone.

### [ ] T02 — Database schema and seed

**Depends on:** T01
**Build:**

- Prisma schema for: users, wallets, ledger_entries, virtual_accounts, payments, locations, categories, lots, lot_images, bids, watchlist, invoices, invoice_lines, fulfilments, notifications, strikes, audit_log, idempotency_keys.
- Money columns as integer kobo (`BigInt` for ledger amounts).
- Indexes: `lots(status, end_at)`, `bids(lot_id, amount_kobo desc)`, unique `ledger_entries(idempotency_key)`, unique `payments(provider, provider_ref)`.
- Seed: 1 location (Lagos hub), 12 categories, 200 lots with placeholder images, each published at a different time with its own run time (12–72 hours) so end times are spread around the clock, 20 buyers, 3 staff users.
  **Done when:** `pnpm db:migrate && pnpm db:seed` works on an empty database; schema reviewed against blueprint data model.

### [ ] T03 — Shared business rules (MONEY/BID)

**Depends on:** T01
**Build in `packages/shared`:**

- `money.ts`: kobo helpers, `formatNaira()`, safe integer checks.
- `auction-rules.ts`: increment table, `minNextBid()`, soft-close constants, run-time presets and limits (1 h – 7 days, default 24 h), `endAtFor(publishAt, duration)`, all configurable.
- `proxy.ts`: pure function `resolveBid(state, newBid) → newState` implementing AGENTS.md §6.
- `fees.ts`: buyer premium, lot fee, VAT, `estimatedTotal(max)`, invoice line calculation, rounding rules.
- Zod schemas for lot, bid, user, wallet DTOs.
  **Done when:** table-driven unit tests cover every increment boundary, every proxy-bidding case (first bid, outbid, tie, raise own max, below minimum), and fee rounding; 100% line coverage on these files.

---

## Milestone 1 — Accounts and wallet

### [ ] T04 — Auth: phone OTP and roles

**Depends on:** T02
**Build:** `SmsProvider` interface with Termii implementation and a console fake for dev; request-OTP and verify-OTP endpoints; Nigerian phone normalisation; access + refresh tokens; roles guard; rate limits on OTP; profile endpoints.
**Done when:** a user can sign up and log in with OTP in dev (OTP printed to console); OTP brute force is rate-limited; tests cover expiry, reuse and wrong-code attempts.

### [ ] T05 — Ledger and wallet service (MONEY/BID)

**Depends on:** T02, T03
**Build:** `apps/api/src/ledger` with operations `topup`, `hold`, `releaseHold`, `captureHold`, `debit`, `refund`, `payout` — each idempotent, transactional, with row locks; available vs held balance; wallet history endpoint.
**Done when:** tests prove no double-spend under 50 concurrent hold requests on one wallet; replaying any operation with the same idempotency key changes nothing; balances always equal the sum of entries.

### [ ] T06 — Paystack virtual accounts and top-up (MONEY/BID)

**Depends on:** T05
**Build:** `PaymentProvider` interface + Paystack implementation (test mode); consent + BVN capture flow; create Dedicated Virtual Account; webhook endpoint with signature check and transaction re-verification; credit via ledger `topup`; nightly reconciliation job comparing Paystack transactions with ledger entries.
**Done when:** a test-mode transfer credits the wallet exactly once even if the webhook is delivered three times; a forged webhook is rejected; reconciliation reports mismatches.

---

## Milestone 2 — Catalogue

### [ ] T07 — Lots, categories and images

**Depends on:** T02
**Build:** public endpoints for lot list (filters: category, location, ending soon, price range; cursor pagination), lot detail, categories; admin endpoints to create/edit lots; image upload to R2 with presigned URLs; generated thumbnail sizes.
**Done when:** list endpoint returns 50 lots in < 100 ms locally with a fixed number of queries; images are served as WebP thumbnails ≤ 30 KB.

### [ ] T08 — Search

**Depends on:** T07
**Build:** Meilisearch index for open lots, synced on create/update/close through the worker; search endpoint with typo tolerance and the same filters as the list.
**Done when:** searching "iphnoe" finds iPhone lots; a closed lot disappears from search within 10 seconds.

---

## Milestone 3 — Live bidding

### [ ] T09 — Bid engine in Redis (MONEY/BID)

**Depends on:** T03, T05
**Build:** Lua script implementing the full accept-bid path in AGENTS.md §6; loading open lots into Redis when an auction opens; `POST /lots/:id/bids` with idempotency key; wallet hold/release integration; Redis Stream for accepted bids.
**Done when:** Lua logic matches `resolveBid()` on 10,000 random property-based cases; 500 concurrent bidders on one lot never produce two leaders or a price below the rules; p95 accept time < 50 ms locally.

### [ ] T10 — Bid persistence worker (MONEY/BID)

**Depends on:** T09
**Build:** worker that reads the bid stream and writes `bids` rows idempotently; recovers after restart from the last acknowledged entry.
**Done when:** killing the worker mid-stream and restarting loses and duplicates nothing (tested).

### [ ] T11 — Real-time gateway

**Depends on:** T09
**Build:** Socket.IO gateway with Redis adapter; rooms per lot and per user; events `lot:update` (price, leader flag, endAt), `user:outbid`, `serverTime` on connect; auth on connect; shared client hook in `packages/api-client` with auto-reconnect and resubscribe.
**Done when:** a price change reaches 1,000 simulated viewers with p95 < 500 ms locally; a dropped connection resubscribes and shows the current price.

### [ ] T12 — Lot closing and invoicing (MONEY/BID)

**Depends on:** T10, T05
**Build:** scheduler that closes lots at `endAt` (respecting soft-close extensions); freezes winner in PostgreSQL; captures hold; creates invoice and invoice lines using `fees.ts`; creates pickup fulfilment with QR token; notifies winner; releases losers' holds; handles insufficient funds (24 h to pay, then strike and relist).
**Done when:** running the closer twice on the same lot charges once; 1,000 lots closing within 10 minutes all close correctly; tests cover no-bid lots, extended lots and failed captures.

---

## Milestone 4 — Buyer apps

### [ ] D01 — Design system in code (before any screen)

**Depends on:** T01 (can run in parallel with Milestones 1–3)
**Build:**

- `packages/ui/tokens.ts`: colours, type scale, spacing, radii, shadows from `docs/DESIGN.md`, exported for Tailwind (web/admin) and as a theme object (mobile).
- Load Schibsted Grotesk on web (next/font) and mobile (expo-font).
- Web components: Button (primary, secondary, ghost, danger; sizes), Input, OTP input, Naira amount input, Select, Chip/Badge (condition grades, statuses), Live pill, Countdown, Price (with flash on change), Lot card, Lot card skeleton, Bottom sheet/Dialog, Tabs, Toast, Empty state, Error state, Offline banner, Header, Footer.
- Mobile equivalents of the same components in `apps/mobile/components/ui`, using the shared tokens.
- A `/design` page in `apps/web` (dev only) and a hidden screen in the app showing every component and state with real-looking Nigerian data.
  **Done when:** every component on the `/design` page matches DESIGN.md, passes the §8 anti-"AI-generated" checklist, meets contrast and 44 px touch-target rules, and screenshots at 360/768/1280 px are attached to the PR. The business owner approves the look before T13 starts.

### [ ] T13 — Web buyer app

**Depends on:** T07, T11, T06, D01
**Design:** follow `docs/DESIGN.md` (home page structure §9, lot card and lot page §4, bidding UX §6) and any mockups in `docs/design/`. Build only from `packages/ui`.
**Build:** home (Ending soon, categories, deals), category and search pages, lot page with gallery, live price, countdown from server time, max-bid form with estimated total, watchlist, wallet page (account number, balance, history), invoices, pickup passes, auth screens. Edge-cached catalogue pages; live data over socket only.
**Done when:** Playwright covers sign-up → top-up (test mode) → bid → outbid → win → see pickup pass; Lighthouse mobile LCP < 2.5 s on the home page; works at 360 px; every screen has loading, empty, error and offline states; screenshots of each screen at 360/768/1280 px pass the DESIGN.md §8 checklist.

### [ ] T14 — Mobile app

**Depends on:** T13 (same API features), D01
**Design:** native feel (tab bar, sticky bid bar, bottom sheets, haptics on bid placed/outbid) while keeping the same brand as web. Follow `docs/DESIGN.md`.
**Build:** same flows as T13 in Expo; FlashList for lists; image caching; push notifications for outbid and win; secure token storage; data-saver toggle; deep links to lots.
**Done when:** Maestro flow covers sign-up → bid → win on Android; cold start < 3 s on a mid-range Android; EAS preview build installs on a real phone.

---

## Milestone 5 — Operations

The admin is built in eight smaller tasks. Every one follows `docs/ADMIN_DESIGN.md` and the mockups in `docs/design/admin-*.png`.

### [ ] T15a — Admin shell, staff auth, roles and permissions

**Staff identity correction (2026-11-08):** removed the role badge beside the sidebar logo; the account menu now shows the staff name once with their email beneath in smaller 11px text. Roles and permissions are unchanged. Focused browser checks at 360/768/1280 (`docs/design/staff-account-menu/`), affected lint/types and admin build pass.
**Progress (2026-11-07):** responsive grouped shell implemented over existing staff authentication/capabilities: 248px sidebar, 72px collapsed/tablet rail, mobile drawer and permission-filtered Ctrl/⌘K section finder. Inventory retains Categories/Pickup centres and pickup heading actions remain intact. Targeted shell screenshots are in `docs/design/admin-shell/`. Overview now has scoped record search; still open elsewhere: cross-record command search, authoritative live/environment indicators, sessions/invitation completeness and the expanded per-role endpoint audit. Do not mark T15a complete yet.
**Depends on:** T04, D01
**Build:** `apps/admin` layout shell (sidebar groups, top bar, Ctrl/⌘K command palette, environment badge); staff login with email + password and independently optional authenticator 2FA (required when enabled); permission registry (`lot.publish`, `refund.approve`, …) and built-in roles from ADMIN_DESIGN.md §2; server-side permission guard on every admin endpoint; Staff and roles pages (invite, deactivate, permission matrix, sessions); audit log writer used by every admin mutation.
**Done when:** each role sees only its nav items and gets 403 on forbidden endpoints (tested per role); role changes need a reason and appear in the audit log; enrolled accounts cannot bypass 2FA; enrollment remains optional per account.

### [ ] T15b — Admin UI kit and charts

**Depends on:** T15a
**Build in `packages/ui/admin`:** KPI card with sparkline, date range + compare control (URL state, WAT, Monday weeks), data table (saved views, filters with chips, column chooser, density, bulk bar, cursor pagination with 25 rows by default and a maximum of 50, export), detail drawer, status badge map, work queue widget, activity feed, confirm-with-reason dialog, approval dialog, chart wrappers (line, bar, stacked bar, horizontal bar, funnel, heatmap) on Recharts using the palette in ADMIN_DESIGN.md §4.3. A dev-only `/design` page in admin showing all of them with loading, empty and error states.
**Done when:** every component matches ADMIN_DESIGN.md; charts have tooltips and "View as table"; screenshots at 1280 and 1440 px attached.

### [ ] T15c — Analytics aggregates and metrics

**Actual-record Overview integration (2026-11-07):** implemented SQL-managed daily/category/bidder/outcome materialised read models, single-writer BullMQ refresh, ten-second operational snapshots and five-minute historical recomputation. Overview now uses the seeded application's records with static preview disabled. Eight widgets have actual sources; expenses and stock valuation remain unavailable. Exact financial/refund, distinct-bidder, permission, concurrency, one-year read-model and UI checks pass. Full registry/report dimensions, Redis live-stat production, large-history optimisation and production-volume benchmarking remain open. See `docs/specs/overview-real-analytics.md`.

**Depends on:** T12
**Build:** `packages/shared/src/metrics.ts` (every metric in ADMIN_DESIGN.md §6 with definition, good direction, format); `metrics_daily` table and worker jobs (every 5 min for today, nightly for yesterday); weekly/monthly/yearly roll-ups; `live_auction_stats` in Redis; admin metrics API (batched KPIs, series by grain, breakdowns by category/location/staff) reading from aggregates or a read replica only.
**Done when:** unit tests check each metric on fixture data; aggregates match a direct SQL calculation on seeded data to the kobo; the Overview API answers in under 300 ms with 1 year of seeded data.

### [ ] T15d — Overview dashboards

**Unified staff navigation (2026-11-08):** removed the legacy/new sidebar switch and use one shared grouped menu and shell across every staff page and the mobile drawer. Preserve existing destinations, permission checks and nested inventory setup; keep action links from duplicating active-page highlights. Finance menu links restore the correct tab after reload. Eight focused shell/navigation browser cases cover role-filtered links, cross-page consistency, responsive screenshots and tab restoration; affected lint/types and admin build pass. T15d remains open.

**Bulk menu correction (2026-11-08):** Clear uses the shared red danger button; Actions toggles the dropdown closed on a second click. Focused toggle/clear and responsive browser checks, affected lint/types and admin build cover this correction. T15d remains open.

**Closing next bulk actions (2026-11-08):** added individual/select-all-loaded checkboxes, a selected count and right-aligned permission-filtered Actions menu for correction messages, extensions, pauses and cancellations. Reviews disclose per-lot effects, require reasons/typed confirmations and process eligible lots independently. Exact per-lot requests survive pending-result checks and workspace navigation; completed jobs never repeat. API receipts distinguish processing from completed actions. Focused runner/client, synthetic browser, existing SQL/Redis concurrency/recovery, lint/type and API/admin build checks cover this work. See `docs/specs/live-monitor-bulk-actions.md`; T15d remains open. **MONEY/BID CHANGE — needs human review.**

**Staff search border correction (2026-11-08, refined):** global staff search and Closing next search use restrained 1px slate borders that turn indigo on hover/focus, without duplicate outlines or input shadows. Focused browser assertions cover pointer/keyboard focus, responsive 360/768/1280 captures, formatting/lint, admin types and production build. T15d remains open.

**Closing next live search (2026-11-08):** added a 250ms-debounced name/item-ID search across the complete permission-protected live Redis projection before cursor pagination. Category/location filters combine with search; obsolete requests are discarded and the existing socket/silent refresh continues for matching rows. Responsive search/empty/clear/live-price browser checks, a beyond-200-row paginated API integration test, affected lint/types and admin/API builds pass. T15d remains open.

**Lot provenance and monitor hierarchy (2026-11-08):** Open lot shows the original creation-audit staff name and actual creation date/time in WAT; unrecorded legacy creators stay explicit. Closing next titles link to the permission-protected lot workspace with smaller IDs. Just closed uses larger titles, smaller IDs and compact bid-count badges while preserving five-row panel bounds. Focused provenance/authorization integration, responsive browser checks at 360/768/1280, affected lint/types and API/admin builds pass. T15d remains open.

**Website pause banner colour (2026-11-08):** changed the top pause banner to red with white text and outlined/contrasting hover action. Resume remains green. Targeted guest/browser captures at 360/768/1280, formatting and web build pass; T15d remains open.

**Global buyer pause notice (2026-11-08):** implemented the previously proposed centred popup on web and mobile, including guests and pages with no auction subscriptions. Reuse the existing control channel; keep lot resynchronisation separate from global connection status. Dismiss once per pause revision, retain a pause banner, permit manual reopening and show a short resume notice. Five focused browser checks cover guests/signed-in buyers, navigation/reload, a later pause and existing countdown/action behaviour; shared-client checks and affected types/lint pass. Native visual review requires a development reload or updated APK. T15d remains open.

**Countdown legend (2026-11-08):** Closing next uses coloured yellow/amber/red threshold badges sourced from the same shared rules as its timers. Targeted responsive/browser, admin lint/types and build checks cover the presentation change; T15d remains open. A global buyer pause popup was discussed as a recommendation, not implemented in this correction.

**Monitor closing urgency (2026-11-08):** header uses an actual thirty-minute count; shared timer rules show yellow at ≤30 minutes, amber at ≤15 and red at ≤5, with neutral timers beyond thirty minutes. Browser server-clock ticks update colours without reload; paused remaining time feeds the count too. Twenty-four targeted rules/snapshot checks, a live boundary-transition browser check, affected types/lint and API/admin builds pass. T15d remains open.

**Buyer pause correction (2026-11-08):** catalogue/home/watchlist clocks now honour the server's frozen timestamp, home grouping retains paused lots and visible item-panel notices explain the pause. Shared realtime handling immediately invalidates action state on control changes and ignores acknowledgements/updates from the prior phase. New bid/Buy Now controls, including open mobile confirmation sheets, are disabled while paused or awaiting confirmation; existing payment reconciliation remains unchanged. Focused client/Lua/home regressions and three browser pause/resume checks pass. No auction or payment rule changed; T15d remains open.

**Staff footer/live indicator (2026-11-08):** added a reduced-motion-aware green Live pill to Issues today, explicit Not recorded labels for legacy run times and a shared responsive staff footer. Read-only local inspection found 22/28 open listings missing their original duration; recorded durations remain unchanged and unknown history is not fabricated. Targeted browser, lint/types and admin build pass. T15d remains open.

**Live monitor panel polish (2026-11-08):** fixed desktop column heights align Closing next with the Just closed bottom edge; closed outcomes show five rows with keyboard-accessible internal scrolling and up to fifty recent outcomes loaded. Virtualised live rows adapt to viewport height. Shared cards have restrained hover shadows/lift, solid chart-toggle/All hover states and a yellow/ink Unsold badge; reduced motion disables movement. Targeted responsive browser checks, admin types/lint and production build pass. Other T15d work remains open.

**Issues today (2026-11-08):** connected confirmed live-bid low-wallet rejections and automatic bid-hold release errors with per-WAT-day retry deduplication, source heartbeat/availability and explicit incident definitions. Connection recovery and confirmed late settlements retain their real sources. Card clarifies Nigerian day boundaries and delayed updates; silent refresh remains enabled. Targeted Redis and bid-funding integration/concurrency checks pass; no financial or bidding rule changed. **MONEY/BID CHANGE — needs human review.** T15d remains open for the other recorded work.

**Buyer foreground messages (2026-11-08):** added dismissible, tappable staff bidder-message banners on buyer web and mobile, with a full-message dialog and item link. Existing unread messages form a sign-in baseline; foreground checks fetch only the latest unread message every five seconds. Targeted tracker/database/browser tests and affected types/builds pass. Web captures at 360/768/1280 are in `docs/design/bidder-message-banner/`; native-device visual verification remains open. This does not complete T15d.

**Global controls and bidder messaging (2026-11-08):** implemented audited administrator pause/resume with typed confirmation, revision checks, durable receipts, atomic bid/purchase/closing/launch fences, full remaining-time restoration and recovery validation. Per-item messages use a durable encrypted fifty-recipient outbox and the existing in-app/email/push pipeline. Targeted concurrency, ledger/settlement/recovery and responsive browser checks cover these workflows. Individual lot controls and remaining telemetry keep T15d open. **MONEY/BID CHANGE — needs human review.** See `docs/specs/admin-live-monitor.md`.

**Live monitor refresh correction (2026-11-08):** failed socket-room joins retry automatically; price patches also reconcile the panels and browser focus triggers a silent refresh. Five-second fallback remains. Targeted browser validation confirms price changes and closed-row removal without navigation/reload. Remaining operational controls keep T15d open.

**Live monitor integration (2026-11-07, in progress):** implemented the logo-based shared shell, six cards, virtualised closing table, chart/table/CSV, independent panel states, protected socket room/endpoints, one-second worker, incremental Redis publication, immutable original run-time snapshots, reasoned/idempotent history audits and guarded demo seed/simulator. A local 400-bid sample accepted all bids with confirmation p95 15.66 ms; a separate 3,000-row check verifies bounded delta writes. Responsive screenshots are in `docs/design/admin-live-monitor/`. Operational controls, remaining telemetry, combined production-volume validation and final authenticated review remain open. See `docs/specs/admin-live-monitor.md`; do not mark T15d complete.

**Silent updates (2026-11-07):** widgets reconcile independently every five seconds while visible/online, react to staff socket/reconnect signals and preserve confirmed content and chart/table choices. Requests are coalesced; failed authorization clears protected snapshots. Five focused browser checks, lint, admin/UI types and admin build pass. Actual production aggregate integration is still pending T15c; this does not turn labelled demo fixtures into real business data.

**Overview correction (2026-11-07):** inline permission-scoped cross-record staff search, typed page shortcuts, right-aligned Export/check-in, compact WAT range/update line and avatar-only identity. Compare is hidden for now. Supported record search types and remaining full-text limitations are documented in `docs/specs/admin-overview-redesign.md`; production analytics remain open.

**Mockup redesign (2026-11-07):** implemented the complete five-row GiddyDeal visual preview, scoped Overview shell, URL-backed WAT controls, independent widget states, metric reports and accessible chart/table/CSV alternatives. Synthetic widget sources require explicit local deployment plus the demo flag and are visibly labelled. Real mode does not substitute fixtures or query hot money/bid tables. Production aggregates, live-stat producers, real report destinations and the one-year aggregate benchmark remain open in T15c/T15d. See `docs/specs/admin-overview-redesign.md` and `docs/design/admin-overview-redesign/`.
**Earlier interim iteration (superseded by the mockup redesign):** owner requested the Overview visual update while retaining current menus. Implement the new compact six-card hierarchy, paid-sales chart/table/CSV, live summary, inventory pipeline and permission-aware work queues using existing confirmed API fields. Keep the current fourteen-day sales window explicit. Net revenue/GMV, arbitrary date ranges/comparisons, category/funnel, expenses, activity widgets and role-specific analytics still depend on T15b/T15c and remain open; this visual update does not complete T15d.
**Depends on:** T15b, T15c
**Build:** role-based Overview (admin/ops, intake, warehouse, finance, support) per ADMIN_DESIGN.md §3, matching `admin-overview.png`; alert strip rules; Live monitor page with socket updates; Reports pages (Sales, Auctions, Inventory, Buyers, Finance, Operations, Support) with range, compare, grain, group-by, export and scheduled email reports.
**Done when:** each role's Overview loads in under 1.5 s with seeded data; numbers on screen equal exported numbers; widgets fail independently.

**Reports part 4 (2026-12-11):** scheduled email reports, completing the Reports brief. Schedule on any report (`reports.manage`): daily, weekly (day) or monthly (day 1–28) at a Lagos hour, PDF and/or Excel attached, the four headline numbers in the email and a link to the live report. Only active admins receive them; only an admin may add other addresses, which get a signed stop link (`/report-unsubscribe`) instead of the staff link. Scheduled reports list on the overview and `/reports/schedules` with next send, last result, Edit, Pause/Resume, Send test (to the admin who asks), History and Delete. The worker queues one run per period (`report_runs`), sends per recipient (`report_run_deliveries`), retries 3 times and tells the owner in the bell when a send fails or partly fails; schedules pause themselves when the owner loses access. Unit tests for Lagos timing; API tests for recipients, permissions, one send per period under concurrency, partial retries, demoted admins, owner pause, unsubscribe and test sends; browser test with screenshots.

**Reports part 3 (2026-12-11):** exports. Every report has an Export menu: Excel (summary sheet, chart data, one sheet per table with totals, heatmap), PDF (A4 landscape, KPIs, chart, tables, page numbers, "Generated … by …") or one table as CSV. Files are made by the worker in the background (`report_export_jobs`, 3 attempts), announced with a toast and a staff-bell notice, kept 7 days and downloaded through five-minute signed links; requests and downloads are audited. Reports › Custom export (`reports.manage`): 11 datasets, only the columns your role may see, masked phones, filters and dates, a 50-row preview, CSV or Excel up to 1,000,000 rows. "Your exports" on the overview and builder. API tests cover the files, permissions, masking, signed links, retries, expiry and the row cap. Scheduled email reports followed in part 4.

**Reports part 2 (2026-12-10):** the other six reports on the same framework, each with four cards, a chart and its tables: Auctions (sell-through, bids per lot, unsold, relists that sold; by run time, by category, most-watched unsold, relist outcomes), Inventory (stock on hand, at cost, average age, write-offs; stock line, ageing by category, batch recovery, suppliers), Buyers (new, active, returning, average spend; new vs returning, retention by first-bid month, top buyers, buyers by lots won), Finance (net revenue, gross profit, operating profit, refunds; revenue by source, P&L by month, expenses vs budget, refunds by reason, wallet float), Operations (collected within 5 days, no-shows, items collected, lots added; pickups on time vs late, by location, staff activity) and Support (tickets, live-chat first reply, past SLA, satisfaction; by channel, category, agent, assistant flows). Each report shows only the filters it uses. Report cards on the overview. API tests check Finance = Finance overview, Support first reply = Tickets page, bidders = Overview, Auctions = Sales. Next: exports and the custom export builder (part 3), scheduled email reports (part 4).

**Reports part 1 (2026-12-10):** Insights › Reports framework (settings in the address, Lagos periods and comparisons, KPI cards, shared bar chart with dashed comparison and table view, sortable tables with totals, share bars, drill-down and CSV), the Sales report (GMV, lots sold, average hammer, recovery, by category, by location, bids heatmap) and the Reports overview, reading `report_lots_daily`. Mockup history seed: `pnpm --filter api db:seed:reports`. Unit, API (mockup numbers, Sales = Overview, permissions, under 1.5 s) and real-API browser tests. Next: the other six reports (part 2), exports and the custom export builder (part 3), scheduled email reports (part 4).

### [~] T15e — Lots, intake, schedule and inventory batches

**Lot setup (2026-11-09):** Lot setup section built (Categories with 2-level drag-ordered tree, defaults and custom item fields; Pickup locations with hours, pickup rules and staff; simple Bins with batch creation and QR labels; Conditions; Suppliers; Brands with merge). Replaces the old category/centre pages. Create lot uses category defaults, item fields, brand and bin; scheduling checks photos, required details, allowed condition, lowest start price and the location bin rule; the Lots list shows each lot's bin or a red "no bin". Free collection stays 5 working days everywhere; storage fee per day is set per location. Open: Lots table/drawer redesign, mobile intake, CSV import validation report, publish queue, inventory batches (supplier batches and spend will then fill in), buyer-site filters from item details.

**Unsold review (2026-11-13):** "Publish queue" menu renamed Unsold review with a live sidebar count; Unsold items tab lists no-bid items with no automatic relist left and lets staff with the new `lots.relist` permission relist each one (price, buy-now price, start now or later, run length, reason) through scheduling, once per item. Admins set automatic relists, run length and an optional % price cut in Settings › Fees and rules › Unsold items. Automatic relists now keep bin, brand and item details. API integration tests cover settings, rule-driven auto relists, manual relist, idempotency and a five-way concurrent relist. **MONEY/BID CHANGE — needs human review.** Still open for the publish queue: scheduling draft lots in bulk with an endings-per-hour chart.

**Unsold review bulk actions (2026-11-24):** tick some or all items, then relist them together at their current prices (typed RELIST) or delete them from the list (typed DELETE, restorable for 30 days). API tests cover prices kept, skipped items, replay, concurrent staff, relist/delete races and the 30-day limit; browser tests cover the screen at 360, 768 and 1280 px. **MONEY/BID CHANGE — needs human review.**

**Inventory batches and Suppliers (2026-11-24):** /batches (cards, tabs, filters, CSV, recovery chart, what's left, lots, attachments, activity), Add/Edit batch with inline supplier, mark received, close/reopen, write off, rebuilt Lot setup › Suppliers, batch required on every new lot, batch filter/column/bulk edit, unit cost for finance and admin, Overview stock at cost by age and recovery by supplier. Local demo data: `pnpm --filter api db:seed:batches`. Unit, API (every role) and real-API browser tests. **MONEY/BID CHANGE — needs human review** (relists now carry the batch). Reports and Expenses pages don't exist yet, so supplier recovery shows on Overview and Suppliers.

**Invoices (2026-11-24):** /orders/invoices list with drawer, full page, PDFs, combined receipts (staff and buyer web), refund requests and approval by a second person, notes, disputes through support, resend, pickup view without money, company details. API tests cover permissions, partial and full refunds, concurrent approvals and collection; browser tests use the real API. **MONEY/BID CHANGE — needs human review.**

**Lots inventory (2026-11-13):** /lots list (summary cards, status tabs with counts, saved views, filters with chips, sort, saved columns, table/grid, live countdowns, bulk edit/move/archive/delete with skip reasons, export, labels), lot view (bids with full and masked names, watchers, details, activity, invoice and pickup, journey, quick actions), one create/edit form (photos with reorder/cover/defect, category fields and defaults, autosave, leave guard, checklist, buyer preview), duplicate, archive with undo, soft delete with 30-day admin restore, per-category CSV import (2,000 rows, problem report). API tests for every role, tab counts, filters, locks, delete rules, bulk and CSV; 50,000-lot performance test (p95 under 140 ms); browser tests for the main flows. Still open: publish/schedule from Lots (bulk publish panel), Inventory batches, mobile intake.

**Publishing from the lot form (2026-11-14):** Publish (go live in about a minute) and Schedule (WAT time) buttons on drafts through the audited scheduling step; a "Where it shows" card for staff with auctions.manage: Top deals (existing endpoint) and Upcoming with a time or "Coming soon, date to be announced" (watch only, no pre-bids; web, mobile and watch list); "−N%" below-retail badge back on buyer cards and the form preview; development photo store on disk when R2 isn't set. Open: no screen to reschedule a scheduled lot.

**Depends on:** T07, T15b
**Build:** Lots table + drawer + full page (matching `admin-lots.png`); mobile intake flow (camera, offline queue); bulk CSV import with validation report; label printing; Publish queue (run time per lot, publish now or later, end-time preview, chart of endings per hour with quiet-hours warning, scheduled publishes; run time locked after first bid); Inventory batches (supplier, cost, cost allocation to lots, recovery chart, aging).
**Done when:** a warehouse user can intake 20 lots in under 15 minutes on a phone; batch margin and recovery figures match hand calculations on fixtures.

### [x] T15f — Orders, pickup desk and buyers

**Depends on:** T12, T15b
**Build:** Invoices list/detail; Pickup desk tablet screen (matching `admin-pickup.png`) with QR scan, ID check, per-item tick, problem report; Buyers list and 360° detail; strikes, suspension, fraud flags view.
**Done when:** an item cannot be marked collected without the ID check and all items ticked; every buyer action requires a reason and is audited.

**Buyers module (2026-12-01 to 2026-12-02, PRs #106–#116):**

- Email service: Brevo in production, Mailpit locally, with delivery webhooks. Includes the news-and-offers choice (sign-up, profile, app settings and Account, one-click unsubscribe) and a footer from Company details.
- Buyers list at /buyers: cards, tabs, search, filters, saved columns, export (logged). Fast at 500,000 buyers.
- Buyer page at /buyers/:id, with one link per tab:
  - header, cards and profile; notes with @mentions; a logged phone reveal
  - strikes, with reasons edited in Fees and rules
  - suspension, with an optional end date and an email to the buyer
  - refreshes itself every 15 seconds and when staff change the buyer
- Send email to one buyer: editable templates, a live preview, a test to yourself, 20 an hour per staff member per buyer.
- Email a group:
  - filters, saved groups, a live count with exclusions, lots and a button
  - scheduling between 7am and 9pm Lagos time
  - approval over a limit set in Settings
  - templates, a report per send, and search with pages
- Sign-up requires an 11-digit Nigerian phone number on web and mobile.
- Fraud flags view: built earlier in Fraud and risk.
- Every buyer action needs a reason and is audited.
- Pickup desk (owner, 2026-12-02): scanning the buyer's pickup pass is the identity check. Staff tick the items handed over, and part-collection is allowed. No separate "ID checked" tick. With this decision, T15f is done.

### [x] T15g — Finance: revenue, ledger, refunds, payouts, expenses, P&L, reconciliation (MONEY/BID)

**Depends on:** T05, T06, T15c
**Build:** Finance overview (matching `admin-finance.png`); ledger explorer (read-only); top-ups; refund/payout request → approve → pay workflow with threshold and separation of duties; `expenses` table with categories, receipts, budgets and approval; simple P&L; daily Paystack reconciliation with exceptions and day closing.
**Done when:** the requester cannot approve their own item (tested); refunds and payouts move money only through the ledger service; P&L lines reconcile to ledger and invoice totals on fixtures.
**Progress (2026-12-03):** part 1 refunds (one approval) and part 2 expenses merged. Part 3 adds Finance › Overview: KPIs with comparison, net revenue parts by month, customer wallets, simple P&L and expenses against budget, from the `finance_monthly` read model; P&L lines are tested against invoice, refund, batch-cost, expense and ledger fixtures. **MONEY/BID CHANGE — needs human review** (staff refunds record their item part). Part 4a adds Paystack reconciliation: each Lagos day matched nightly (top-ups, Buy Now, storage fees and withdrawals against the ledger), exceptions with "Credit wallet now" (the webhook's verified credit-once path), explain notes, day closing (frozen in the database, admin-only reopen), an Unreconciled KPI and overview card. **MONEY/BID CHANGE — needs human review.** The combined approvals card was done in part 3. Part 4b adds Finance › Wallets and ledger (read-only: the customer wallet float and every ledger transaction with its double-entry lines, filtered by type, buyer, reference and Lagos dates, cursor pages of 50) and a P&L CSV export for the overview's chosen months (a column per month, total, previous period, change and % of net sales; audited). T15g is complete. **Reconciliation redesign (2026-12-05):** the page follows `admin-recon.png` (calendar, Money in/out cards, exceptions with Open/Resolved tabs and one fix each: credit, admin-only correction, refund to sender, payout sync, or explain with an optional file); raw Paystack records are kept per check; three failed checks alert finance and admins; a Monday summary is emailed. **MONEY/BID CHANGE — needs human review.**

**Wallets and ledger redesign (2026-12-03), part 1 of 3:** Finance › Wallets and ledger rebuilt to the owner mockup (five cards, type chips, search by buyer, wallet or entry number or any reference, Today/Yesterday/7 days/custom, amount and made-by filters, entry drawer with both sides, cursor pages of 50 with Newer/Older) and a new one-buyer wallet page at `/finance/wallets/:id` (balances, entries with selected-entry detail, money on hold with the hold formula). Adds `ledger_journals` and `wallet_balances` written by the ledger service, a one-minute float snapshot, six hourly integrity checks with bell and email alerts, `wallets.read` for support and managers, and `pnpm --filter api db:seed:wallet-demo` (Kelechi Uba: ₦262,400.00 available, ₦110,499.25 held). Tested by unit, API integration (roles, search, paging, cache in step, checks failing on broken data) and Playwright; screenshots in `docs/screenshots/admin-ledger-*.png` and `admin-wallet-*.png`. Still to come: freeze wallet (part 2); corrections with approval, statement PDF/CSV and entries export (part 3). **MONEY/BID CHANGE — needs human review.**

**Part 2 (2026-12-04): freeze wallet.** Freeze and Unfreeze on the wallet page and in the buyer page actions (reason required; `wallets.freeze`, admins and finance). A frozen wallet can't bid, pre-bid, use Buy Now or withdraw; withdrawals not yet sent are declined and returned; top-ups, releases, existing holds settling, sent transfers and storage still post. Blue frozen bar and badge, audit rows and a buyer service email. Tested by API integration (blocked and allowed operations, stopped withdrawals, idempotent replays, roles, freeze racing bid holds) and Playwright; screenshots `docs/screenshots/admin-wallet-freeze-dialog-1440.png` and `admin-wallet-frozen-*.png`. Owner confirmed storage from a frozen wallet and wins already held settle (2026-12-04). **MONEY/BID CHANGE — needs human review.**

**Frozen wallet notices (2026-12-04).** Buyers with a frozen wallet see a hold notice on the web and mobile wallet pages and a short hold message by the bid, Buy Now, pre-bid and withdraw buttons, which are disabled (`GET /wallet/status`; no staff reason). Staff see a “Wallet frozen” badge in the buyers list and on the buyer page. Tested by API integration (status before/after freeze and unfreeze, other buyers unaffected, no reason sent, list and detail flags) and Playwright (web wallet and lot page, admin list badge); screenshots `docs/screenshots/web-wallet-on-hold-*.png`, `web-lot-wallet-on-hold-*.png`.

**Refunds and payouts (2026-12-04).** Finance › Refunds and payouts rebuilt to the owner mockups: one queue (Waiting for approval, Approved to pay, Paid, Rejected, Failed) with type, amount, requester, buyer and date filters, search by buyer, invoice or REF-/PAY- number, cursor pages of 50, and a detail panel with the refund calculation and warning, reason and ticket, or the payout breakdown and automatic checks, plus history and ledger links. Actions: approve, reject, send back, resubmit, ask for ID, retry transfer, send now (note required; nobody decides their own). Withdrawals above the admin-set approval amount (default ₦50,000, Fees and rules › Withdrawal approval) wait for one finance approval; low Paystack balance holds approved payouts with a staff alert. Staff bell: refund waiting, payout failed, low balance, and "sent back" to the requester only. Buyer withdraw text notes the daily total and that larger withdrawals may take longer. Tested by API integration (refund queue: ticket link, send back, resubmit once, one approval, double click pays once, filters and paging, support sees only their own; withdrawals: approval above the amount, ask for ID, retry once, low balance, daily cap across withdrawals) and unit tests. **MONEY/BID CHANGE — needs human review.**

### [ ] T15h — Support tickets and disputes

**Depends on:** T15b, T15f
**Build:** three-pane ticket inbox with buyer context, categories, assignment, SLA timers, canned replies, internal notes; disputes linked to invoices that trigger the refund workflow; support analytics.
**Done when:** SLA breaches show in work queues; a dispute decision creates a refund request, never a direct refund.

**Support tickets, part 1 of 4 (2026-12-05).** Support › Inbox (three columns: queue with a "Waiting for a person" group, conversation with reply and internal notes, buyer facts and ticket fields) and Support › All tickets (figures, tabs, filters, bulk changes for team leads, Team right now) to the owner mockups. Tickets T-0001 upward with states, priorities, categories, tags, history, SLA clocks in support hours, round-robin routing to online agents under their chat limit, snooze, auto-close and idle-agent away, a past-SLA bell alert for team leads (`support.lead`), and support settings. Old status/mode kept in step by a trigger for installed apps. Tested by shared unit tests (hours and SLA maths, routing, moves), API integration (routing, limits, SLA pause/resume and breach once, permissions, idempotent actions, bulk, settings, legacy columns) and Playwright; screenshots `docs/screenshots/admin-support-inbox-*.png`, `admin-tickets-*.png`. Still to come: typing, seen, presence, link cards, attachments and saved replies (part 2); assistant flows, help articles, buyer help and chat on web and mobile, ratings (part 3); inbound email and retention (part 4); disputes and analytics.

**Support tickets, part 2a of 4 (2026-12-06): live events.** Typing dots both ways (buyer → staff; staff replies → buyer; internal notes only to colleagues), relayed by the realtime server after it checks access with the typist's own session, throttled to one ping every 2 s and stopping by itself after 5 s. Buyers' online dots for the conversations on screen. "Seen" markers per side (staff see "Sent" or "Seen 14:02" under their latest reply; unread counts now follow what staff last saw). Catch-up after a reconnect fetches only newer messages (`?after=`). Typed change events (`support:message`, `support:ticket`) alongside the old one. New-message chime and "(3) Support" tab count while the tab is hidden, each switchable per agent. Keys J/K (next/previous), R (reply), N (note), E (resolve). Tested by unit tests (typing pings, merging, event shapes), API integration (seen only moves forward and never past what that side can read, catch-up, unread, typing access, the tab-count setting), a two-client realtime test (typing under 500 ms, notes never to buyers, auto-stop, refused strangers, seen and presence fan-out) and Playwright (typing, Seen, presence, keys); screenshot `docs/screenshots/admin-support-typing-1440.png`. Part 2b followed: link cards, PDF attachments and thumbnails, composer tools (saved replies with "/", insert link, emoji, send and set Waiting on buyer), edit or delete within 5 minutes, and the Saved replies page.

**Support tickets, part 2b of 4 (2026-12-06): composer, cards and files.** Links in messages are clickable (http/https only); links to other websites show the site name and are never fetched. Our own lot, invoice and wallet links show cards built for the conversation's buyer when read (`GET /support/conversations/:id/cards`): lot photo, current bid, end time and the buyer's position; their own invoice; their wallet. PDFs up to 5 MB (signature, end marker and no scripts or embedded files checked; stored encrypted; always downloaded) and images with a small encrypted preview and a full-size viewer; up to 3 files and 5 MB per message, 30 per conversation. The staff composer adds saved replies with "/" (placeholders filled from the ticket; a reply can't be sent while one is left), up to three suggested replies, insert link (`GET /admin/support/link-search`), a built-in emoji set and "Send and set Waiting on buyer". Staff can edit or delete their own message for 5 minutes (`PATCH /support/messages/:id`, audited). New Support › Saved replies page: personal replies for everyone, shared team replies for support leads (`/admin/support/saved-replies`, audited). The buyer web chat shows PDFs as downloads and edited/deleted states; the full buyer chat comes in part 3. Tested by unit tests (link detection, card lists, placeholders, suggestions, file and edit inputs), API integration (PDF checks including a 1 MB file, image previews, private-note files, the 5-minute edit and delete, card permissions, link search, saved replies sharing, versions and audit, suggestions) and Playwright (the composer end to end and the Saved replies page). Screenshots `docs/screenshots/admin-support-composer-1440.png`, `admin-support-card-1440.png`, `admin-support-composer-390.png`, `admin-saved-replies-1440.png`, `admin-saved-replies-390.png`. Still to come: part 3 (assistant flows, help articles, buyer help and chat on web and mobile, ratings) and part 4 (inbound email, retention).

**Support tickets, part 3a of 4 (2026-12-06): assistant, help articles and ratings (server and staff pages).** The guided assistant greets buyers by first name and offers topics as buttons; it checks their own top-ups (credited, received but not credited → hands over with priority High and `missed-webhook`, or not found), their next pickup, and walks a refund through order, reason and photos before handing over with everything filled in. Bids and free text get help article suggestions with "Did that help?"; yes marks the ticket solved by the assistant. Help articles live in the database (seeded from the help centre), with full-text search, public `GET /help/articles` and `/help/articles/:slug`, article cards in chat and in Insert link. New staff pages Support › Assistant (turn flows on or off, change the words, 30-day started/solved/handed-over counts) and Support › Help articles (search, topic and status filters, editor with paragraphs, steps, lists and tables, live preview, publish and archive). Buyers get `GET /support/assistant/greeting`, `GET /support/conversations/:id/status` (place in line and typical wait, closed-hours note, rating state) and `POST /support/conversations/:id/rating`. Reply emails now say who replied and quote the reply, skip buyers who are online and are bundled to one per ticket per 10 minutes; a solved ticket asks "How did we do?". The staff thread shows the new transfer, pickup and article cards and the buttons the buyer was offered. "X joined at 07:14 · waited 3m" replaces the old joined line. Tested by unit tests (every flow, closed hours, the second-reply rule), API integration (assistant on create and send, missed-webhook flag, offered-choice check, another buyer's payments never shown, articles public/lead-only/versioned/audited, ratings once and only when solved, email bundling and the online skip, plus the older support suite) and Playwright (Assistant and Help articles pages as agent and lead). Screenshots `docs/screenshots/admin-support-assistant-1440.png`, `admin-support-assistant-390.png`, `admin-help-article-editor-1440.png`, `admin-help-articles-1440.png`, `admin-help-articles-390.png`. Next: part 3b (buyer Help home and chat on web and mobile, "Need help with this order?", rating), a fresh mobile build, then part 4.

**Support tickets, part 3b of 4 (2026-12-06): buyer Help home and chat on web and mobile.** One Help home for buyers (greeting with help article search, Popular topics, Your conversations with unread badges, Chat with us with the typical reply time or the closed-hours note) and one chat: assistant in green, buyer in indigo, staff in white with name; quick replies; transfer, lot, invoice, wallet, pickup and article cards; place in line; joined line; typing dots; Sent and Seen ticks; photos (camera or gallery on the app); messages queue with Retry on weak networks; "How did we do?" stars and comment after Solved; Reopen. Website: the floating button (not on sign-in or payment pages), `/customer-service`, `/help` and new `/help/<slug>` pages from published articles, and "Need help with this order?" on invoices. App: the Customer service screen rebuilt the same way with FlashList, and the order help button on the invoice screen. New `GET /support/home`. Support and help response schemas drop unknown fields and skip unknown cards so installed apps keep working. Tested by unit tests (tolerant schemas, app chat helpers), API integration (`/support/home` buyer-only, own conversations, order, preview and unread, notes hidden; article bodies with `full=1`) and Playwright (Help home, search, assistant top-up check, hand-over and place in line, staff joins and replies, Seen, solved and rated; the floating button). Screenshots `docs/screenshots/buyer-help-home-390.png`, `buyer-help-assistant-390.png`, `buyer-help-person-390.png`, `buyer-help-rated-390.png`, `buyer-help-rated-1280.png`, `buyer-help-popup-1280.png`, `buyer-help-popup-768.png`. Next: a fresh mobile build (EAS), then part 4 (inbound email, retention).

**Support tickets, part 4 of 4 (2026-12-07): chats cleared 2 years after closing.** A job clears tickets 2 years after they close: message text, photos and PDFs (also in R2), subject, rating comment, free text in the ticket history, support email copies and the saved text of staff edits in the audit log are removed and the buyer is unlinked; ticket numbers, dates, category, priority and stars stay, so the figures don't change. Hourly, 50 tickets per run, retries failed file deletes, `SUPPORT_RETENTION_DAYS` (730) and `SUPPORT_RETENTION_ENABLED` switches; cleared tickets answer 410 and drop out of buyer and staff lists. The privacy policy says so. Tested by unit tests (what survives in ticket history, the switches) and API integration (everything cleared, numbers and figures kept, recent and open tickets untouched, buyer 404 and staff 410, idempotent rerun, failed file delete retried, pause). The email channel (support@ inbound, replies by email) is postponed by the owner: it needs reply.giddydeal.ng MX records and a Brevo inbound webhook.

**Disputes end to end and reply alerts (2026-12-07).** Fixed: the refund form never sent its support ticket, so no refund was ever linked to its dispute. The form now has a "Support ticket" field (T-0042 or SUP- reference), prefilled from the invoice's open dispute or from the ticket. The inbox side panel shows the disputed order, its payment state, refunds raised from the ticket and "Request refund", which opens the invoice's refund form for that ticket. Approve, reject and send back (from the invoice or Finance › Refunds and payouts) add a history line and a staff note to the ticket after the money step commits; an approval also tells the buyer in the chat; a ticket waiting on the buyer reopens. The assistant's refund hand-over opens a dispute on the buyer's order. Buyers now always hear about staff replies: an in-app bell notice ("Tunde replied: …") when the email is skipped, one unread per ticket, cleared by reading the chat; a phone push after 15 s unless already read; a red count on "Need help?", Customer service in the account sidebar and Account › Customer Service in the app (`GET /support/unread`). Tested by API integration (dispute → refund request by T-number → reject note only → approve paid once with a buyer chat line, replay adds nothing; assistant hand-over dispute once; detail panel; bell notice once per ticket while online, read clears it, unread count buyer-only), a push test (15 s wait, read skipped) and Playwright (red count appears on another page and clears after reading; dispute panel and its links; refund form opened from a ticket link). Screenshots `docs/screenshots/buyer-help-unread-*.png`, `admin-support-dispute-1440.png`, `refund-request-ticket-1440.png`. The app's count needs app version 1.1.3. T15h stays open for support analytics.

**Support playbook and ticket check (2026-12-17).** Support › Playbook: 20 short guides (what the buyer says, what to check, what to do, who to pass it to, what never to promise), searchable, figures read from the code's own rules. Beside each ticket a read-only ticket check lists what our records show for that buyer, each line linked to its guide, with one button to add the result as a staff note. Settings › Wallet controls has its own menu entry ("top-ups" wording). Incident plan in docs/INCIDENT_PLAN.md. No AI and no emergency switch. See docs/specs/support-playbook.md.

**Status message for buyers (2026-12-17).** Support › Status message: team leads and admins show one short plain-text message at the top of every buyer page and in the app for 1 to 72 hours (ready messages from the incident plan, preview, take down any time). The app banner reaches phones with the next app update.

### [ ] T16 — Pickup slots and storage rules

**Prepare items queue (2026-11-08):** Pickup desk now opens on a Prepare items tab listing paid, uncollected pickup items with no deadline yet, oldest payment first (read-only `GET /pickup/storage/prepare`, keyset cursor, 25/50 rows, partial index). Staff tick rows or scan/type an exact item ID (keyboard-wedge barcode scanners; QR links are normalised) and confirm up to 50 items through the existing audited `POST /pickup/storage/ready`, with preset reasons. Waiting-time badges (amber ≥24 h, red ≥48 h since payment), summary cards, per-centre disabled-policy warnings and an Overview "Items to prepare for pickup" count make missed items visible. Deadlines & storage drops the Not started view, opens on Ready and uses status chips and a table. Readiness stays a human confirmation; no deadline, charge, notice or money rule changed. Storage integration tests (22), shared unit tests, Overview tests on a fresh database, focused browser checks at 360/768/1280, affected lint/types and admin/API builds pass. Screens in `docs/design/pickup-prepare/`. Remaining T16 acceptance work stays open.

**Buyer email disclosure (2026-11-08):** winner and Buy Now receipts now resolve the buyer-owned saved pickup case at delivery and show its exact WAT deadline, five-centre-working-day rule, stored daily rate/cap and waiver/collected state. Before readiness, explain when the window starts and that the exact deadline follows in the ready notice. Payment deadlines remain separate; no date, charge or grace period is created by rendering an email. Transactional email families share the real embedded GiddyDeal logo and token-based banner. Targeted email/transport/privacy tests, responsive previews, affected types/lint and API build pass. See `docs/specs/transactional-email-branding.md`. Remaining T16 acceptance work stays open.

**Depends on:** T12, T15f
**Build:** pickup slot booking per location with capacity; reminders; storage after five centre working days, contact/review after ten working days, with notifications and the approved readiness/grace policy. Forfeiture and relisting remain blocked until refund rules are agreed.
**Done when:** slots cannot be overbooked; storage and review jobs are idempotent and tested; no forfeiture or relisting is enabled.

---

## Milestone 6 — Ship it

### [~] T17 — Production Docker and deployment

**Staging VPS (2026-11-08):** Ubuntu 24.04 VPS hardened (ufw 22/80/443, unattended security updates, fail2ban, 4 GB swap, Docker log rotation); root password login kept at the owner's request. Added a non-root production image, `docker-compose.prod.yml` (only Caddy publishes ports), Caddyfile with a coming-soon apex and `beta`/`staff`/`api` hosts, `deploy.sh` with pre-migration backup, daily verified PostgreSQL + Redis backups (14 days) with a weekly automated restore check, a forced-command GitHub Actions staging deploy and `docs/deploy.md`. Deployed `staging` (all nine services healthy); a manual backup and restore check passed. Open: DNS A records at the registrar (certificates pending), the CI deploy key (needs owner approval), off-site R2 backup bucket, Resend credentials for buyer email codes, and production cut-over.

**Depends on:** T13, T15a–T15g
**Build:** production Dockerfiles (multi-stage, non-root); production `docker-compose.yml` with Caddy; Coolify setup guide in `docs/deploy.md`; daily PostgreSQL backup to R2 and a tested restore script; health checks and restart policies.
**Done when:** a fresh VPS can be deployed by following `docs/deploy.md`; restore from last night's backup works.

### [ ] T18 — Observability

**Depends on:** T17
**Build:** Sentry in all apps; structured JSON logs; metrics for bid latency, socket connections, queue lag, closing lag; uptime checks; alert rules.
**Done when:** a forced error appears in Sentry within a minute; a dashboard shows bid p95 and queue lag.

### [ ] T19 — Load test the busiest hour

**Depends on:** T17
**Build:** k6 scripts: 5,000 viewers on one lot, 1,000 bids/s platform-wide, 1,000 lots closing in 10 minutes (worst case when many lots were published together), 24-hour soak test with lots ending continuously, run against staging.
**Done when:** budgets in AGENTS.md §7 hold on the staging VPS; results saved in `docs/load-tests/`.

### [ ] T20 — Security pass

**Depends on:** T17
**Build:** review of rate limits, auth, webhook handling, roles, secrets; dependency audit; fraud flags (shared devices/BVNs bidding on the same lot); withdrawal limits.
**Done when:** a separate review (fresh agent or human) finds no high-severity issues open.

**Bid and Buy Now confirmation (2026-11-27):** password, email code and authenticator (when on) before bids, automatic limits, pre-bids and Buy Now, then 30 minutes free per sign-in and device; checked before any money is reserved. Wallet-funded and "your bid is live" emails. API tests cover every refusal, the 30-minute window, retries, devices, sign-out and simultaneous codes; browser test covers the website flow. **MONEY/BID CHANGE — needs human review.**

**Staff access policy, part 1 of 4 (2026-12-15):** security audit done against context-based access, Zero Trust and session risk. Built: a policy check on every staff request, confirmation for sensitive actions, two-step sign-in required after 7 days, usual countries and hours per person, and address, country and session on audit entries. Next: 2) internal connections, 3) session risk scoring, 4) database protection.

### [ ] T21 — Private beta readiness

**Depends on:** T18, T19, T20
**Build:** terms, privacy policy and condition-grade pages (content from the business owner); invite-only sign-up; feedback button; admin report of daily sales and cancellation rate.
**Done when:** the full flow (top up → bid → win → pick up → refund) passes end to end five times in a row on staging with Paystack test mode.

---

## Phase 2 (after launch) — outline only

- T22 Partner delivery (`DeliveryProvider`, GIG Logistics quotes, booking, tracking webhooks)
- T23 Card payments and wallet withdrawals
- T24 Membership plan (lower premium, perks)
- T25 Buy-now and fast 60-second lots
- T26 WhatsApp notifications

**Paused countdown polish (2026-11-08):** Closing next uses a red badge with white 12px text for paused lots, independently of urgency. Targeted pause/resume browser check and responsive captures passed; T15d remains in progress.

**T15d lot-action workflow (2026-11-08):** connected the anchored menu, reason-free masked/audited Bids drawer, staff lot workspace, bidder/watcher correction notices, separate extension/pause/resume/cancel confirmations, and durable retry-safe server controls. Cancellation releases holds through the ledger and retains history; resume survives interruptions without consuming frozen time. Targeted SQL/Redis/concurrency/browser checks and affected builds pass. Batch/cost records, combined production-volume validation and final authenticated/native visual review remain open; T15d is not marked complete. See docs/specs/individual-lot-controls.md and docs/design/admin-live-monitor/actions-review.md. **MONEY/BID CHANGE - needs human review.**

**T15d lot-panel refinement (2026-11-08):** redesigned bid history with item context, bid-method badges, compact aligned rows and fixed pagination; redesigned the lot workspace with gallery/zoom, schedule/overview, details and activity timeline. Removed visible permission/audit explanation without changing enforcement. Shared web/admin/native modal close controls are red with hover/pressed feedback. Added the approved thirty-minute extension through shared UI/Zod/Lua options. Targeted validation includes the exact-once 30-minute extension/notice scenario and responsive/long-amount/close-hover checks; T15d remains in progress.

**T15d tracking clarity (2026-11-08):** Back to Live monitor uses a solid indigo background with distinct hover/focus feedback. Just closed displays each item's existing friendly reference before its bid count, preserving the fixed five-row panel. Targeted UI checks and the local admin build pass; T15d remains in progress.

Pickup camera correction (2026-11-26): camera action no longer disappears when browser scanning is unavailable; explain HTTPS/browser requirements and retain code entry. Responsive fallback checks pass at 360/768/1280px. Cross-browser decoder support and physical-device acceptance remain open; T15f is not completed by this correction.

Pickup PWA (2026-11-26): focused /pickup/desk entry, compact staff sign-in, existing queue/checklist and scan/code dialog, install manifest/icons and scoped network-only service worker. Targeted responsive/permission/logout/expiry/install-file checks pass; see docs/specs/pickup-app.md and docs/design/pickup-app/. Physical phone camera and installation require HTTPS acceptance; T15f/T16 remain open.

Pickup app discovery (2026-11-26): Pickup Desk shows an Open Pickup app action, the current staff host's full /pickup/desk address and a phone/tablet home-screen note above its tabs. Targeted responsive link checks pass at 360/768/1280px; no permission or pickup-rule changes.

Staff directory visibility (2026-11-26, T15a follow-up): default-visible database flag and index; filter ordinary staff records/global staff search before pagination and exclude hidden accounts from role display counts. Authenticated, interactive staff:directory operator command supports HIDE/SHOW with reason and audit; no public toggle. Existing access, MFA, role-safety checks and audit attribution remain intact. Production activation requires deployment/migration and operator credential entry; see docs/specs/staff-directory-visibility.md. T15a remains open.

Staff password change (2026-11-26, T15a follow-up): Account security now opens a dedicated current/new/confirm password popup, followed by email verification and enrolled authenticator/recovery proof. A staff-only typed endpoint revokes all own sessions and audits the change; other staff access is preserved. Targeted security/browser checks and responsive screenshots accompany docs/specs/staff-password-change.md. T15a remains open.

Staff and roles part 1 (2026-12-11, T15a follow-up): no new built-in roles; every function is a labelled permission an admin can give to any role (grouped role form with counts). Role-name checks became permissions (`lots.control`, `auctions.control_all`, `buyers.names`, `reconciliation.correct`, `risk.rules`, `ledger.check`; withdrawals approvals follow `withdrawals.manage`). "Manage staff and roles" and "Delete for good" start admin-only and can be delegated by an admin, with guards against self-escalation. Every staff endpoint names its permission, enforced by apps/api/tests/endpoint-permissions.test.ts. Remaining parts: two-step reminder, staff screens and sign-in security, multiple hubs and hub limits. T15a remains open.

Staff and roles part 2 (2026-12-12, T15a follow-up): calm two-step sign-in reminder for buyers (web and mobile) and staff without an authenticator; hidden for 7 days when closed, gone once enabled, opens the person's own setting. Unit and browser tests with screenshots in docs/design/two-factor-reminder/. Remaining parts: staff screens and sign-in security, multiple hubs and hub limits. T15a remains open.

Staff and roles part 3a (2026-12-12, T15a follow-up): staff lockout after 5 wrong passwords or codes (15 minutes, email), device records with masked addresses and new-device emails, and password reset by email (/reset-password). See docs/specs/staff-sign-in-security.md. Remaining parts: multiple hubs and hub limits.

Staff and roles part 3b (2026-12-12): the staff list shows two-step status and last sign-in with a Manage button; the staff member page (role, permissions, signed-in devices, lock, recent activity, deactivate); an Active sessions tab; sign out one device or everywhere, early unlock and admin-sent reset links, each with a reason and audited; deactivation hands open support chats and storage jobs back to the queue. Tested by `apps/api/tests/staff-members.test.ts` (own database) and `tests/e2e/staff-member-page.spec.ts`; screenshots in `docs/design/admin-staff-member/`.

Deleted items removed automatically (2026-12-12, part 5b): deleted lots, lot setup items, batches and archived roles are removed by a nightly job 30 or 60 days after deletion (admin setting in Archived records); records with history stay. Tested by `apps/api/tests/record-retention.test.ts` (own database), `tests/e2e/record-retention.spec.ts` and `tests/e2e/lot-setup.spec.ts`; screenshots in `docs/design/admin-record-retention/`.

Withdrawal daily limit (2026-12-12, part 5a): the daily withdrawal limit per buyer is set in Fees and rules › Withdrawal approval instead of an environment variable (default ₦500,000). Tested by `apps/api/tests/withdrawals.test.ts` (admin-set limit at confirm and finance retry, audited idempotent updates, range and permission checks), `tests/refunds-payouts.test.ts` and `tests/e2e/payout-rules.spec.ts`; screenshots in `docs/design/admin-payout-rules/`.

Staff and roles part 4 (2026-12-12): several hubs per staff member (invite form, staff page and pickup-centre page), and hub limits on lots, batches, bins, pickup centres, the pickup desk and storage. Admins and staff with no hubs keep every hub. Changes are audited and sign the person out. Tested by `apps/api/tests/staff-hubs.test.ts` (own database) and `tests/e2e/staff-member-page.spec.ts`; screenshots in `docs/design/admin-staff-hubs/`. This completes the T15a follow-ups; T15a can close once the owner confirms.

Staff inactivity (2026-11-26, T15a follow-up): fifteen-minute server-enforced inactivity limit, final-minute warning and explicit Stay signed in, preserving the eight-hour absolute limit. Activity is preserved across token rotation; polling/refresh never count. Covers the staff portal and focused Pickup app, with concurrency/HTTP/buyer regressions and responsive browser checks. Additive migration and policy are documented in docs/specs/staff-session-expiry.md. T15a remains open; production activation requires deployment/migration.

Inventory batch navigation (2026-11-26, T15e correction): selecting a batch row/code, including re-selecting the current batch or using a direct link, reveals and focuses its loaded details. Loading/error states are revealed too. Default list selection and silent updates keep the current scroll position. Targeted browser review at 360/768/1280; see docs/design/batch-detail-navigation.

Inventory batch deletion (2026-11-26, T15e correction): unused Arriving batches support reasoned, typed-code soft deletion, a permission-scoped Deleted tab and 30-day restore. The private worker removes only expired unused batches, preserving audit history; received/ever-linked stock remains protected by API and database guards. Targeted integration/concurrency, unit and responsive browser checks; see docs/specs/unused-batch-deletion.md and docs/design/batch-deletion. T15e remains open for its remaining acceptance criteria.

Buyer inactivity (2026-11-27, T04/T14 security follow-up): server-enforced fifteen-minute buyer inactivity expiry across web/mobile, one-minute continuation warning, protected-state clearing and sign-in redirect; strict typed activity/session endpoints, additive timestamp migration, restored deadline metadata, rotation/concurrency/origin/rate-limit tests, shared client deadline tests and responsive browser review. Existing staff timeout remains intact. Android/iOS bundle verification is separate from physical-device acceptance, which remains pending. See docs/specs/buyer-session-expiry.md and docs/design/buyer-idle-timeout.

Result emails (2026-11-27, owner request): every losing bidder gets a short loss email with their first name and the item photo; the winner receipt shows the photo and greets by name. Tests in apps/api/tests/watch-results.test.ts.

Recent searches (2026-11-27, search & retention step 1): guests keep 8 recent searches in the browser; signed-in buyers keep 20 on their account (8 shown) with merge on sign-in, remove one and clear all. New buyer-only `/buyers/search-history` endpoints with a `SEARCH_HISTORY_ENABLED` off switch; cookie/privacy policies updated. Tests: shared rules, API ownership/limits/validation, guest browser check at 360/768/1280. Mobile follows in the combined app release; next steps are the no-results page, saved-search alerts, guest alerts, ending-soon reminders and similar lots in result emails.

No-results page (2026-11-27, search & retention step 2): no-results panel with tips, save search (hidden until step 3 alerts), category links and closing-next deals; saved searches API with 20 per buyer. Tests in apps/api/tests/buyers.test.ts.

Saved-search alerts (2026-11-28, search & retention step 3): in-app alert per saved search when matching items go live, daily 08:00 WAT digest email, optional straight-away emails (3 a day), `/saved-searches` page, account badge, homepage row and save button on search results; `SAVED_SEARCHES_ENABLED` on. Tests in apps/api/tests/saved-search-alerts.test.ts and apps/api/tests/buyers.test.ts.

Ending-soon reminders (2026-11-28, search & retention step 5): bell notice per watched item not bid on about an hour before it ends, one phone notification and one combined email per check, Watchlist switch to turn them off. Tests in apps/api/tests/watch-ending.test.ts, native-push.test.ts and buyers.test.ts. Step 4 (guest email alerts) parked.

Mobile app 1.1.0 (2026-11-28): recent searches, save search, no-results card, Saved searches screen, Watchlist reminder switch and Account badge in the app. Tests in tests/native-mobile-search.test.ts; Android/iOS bundle export passes. APK built from main after merge.

Engineering logs and backups (2026-12-15): System logs and Database backups pages, the server collector and the daily backup alert. Tested by `tests/ops-collector.test.ts` (the real script against a stand-in Docker), `apps/api/tests/engineering-records.test.ts` and `tests/e2e/staff-engineering-records.spec.ts`; screenshots in `docs/design/admin-engineering-records/`. Mobile logs follows once a read-only Sentry token exists.

Batch page “What’s left” (2026-12-15, owner request): more than eight categories scroll inside the card. Tested by `tests/e2e/batch-detail-navigation.spec.ts`; screenshots in `docs/design/batch-categories-left/`.

Background job status on System health (2026-12-15): tested by `apps/api/tests/system-health.test.ts` and `tests/e2e/staff-engineering-records.spec.ts`; screenshots in `docs/design/admin-system-health/`.

Quiet staff page visits and more database connections (2026-12-15): tested by `tests/staff-quiet-requests.test.ts`, `apps/api/tests/engineering-records.test.ts` and `tests/e2e/staff-engineering-records.spec.ts`.

System logs kept for 30 days (2026-12-15): collector, API, period filter and page text. Tested by `tests/ops-collector.test.ts` and `apps/api/tests/engineering-records.test.ts`.

Engineering lists scroll (2026-12-15): older rows load while scrolling on System logs, Mobile logs and Database backups. Tested by `tests/silent-list.test.ts` and `tests/e2e/staff-engineering-records.spec.ts`.

Mobile logs (2026-12-15): app crashes and errors from Sentry in the staff portal's Engineering menu. Tested by `apps/api/tests/mobile-logs.test.ts` and `tests/e2e/staff-engineering-records.spec.ts`; screenshots in `docs/design/admin-engineering-records/`.

Internal connections, release A (2026-12-15): signed service keys, Caddy block and Redis sign-in. Tested by `tests/service-key.test.ts` and `apps/api/tests/internal-jobs.test.ts`. Release B removes the plain key and makes Redis require the password. See docs/specs/internal-connections.md. **MONEY/BID CHANGE — needs human review.**

Session risk (2026-12-16): recording only. Tested by `tests/session-risk-rules.test.ts`, `apps/api/tests/session-risk.test.ts` and `apps/api/tests/risk.test.ts`. Open: review two weeks of records with the owner, then decide on `SESSION_RISK_MODE=enforce`. See docs/specs/session-risk.md.

Mobile watch button (2026-12-16): the item page has the website's heart beside Share, and the home "Awaiting pickup" card always shows a number of items (paid wins and Buy Now). Reaches phones by over-the-air update.

Database login (2026-12-16): limited API login and add-only audit log. Tested by `tests/app-login-access.test.ts` and `apps/api/tests/app-login.test.ts`. Live and switched on since 2026-12-16 05:32 UTC. See docs/specs/database-login.md.

Buyer row rules (2026-12-16): a trial on wallets, withdrawals and bank details. Tested by `tests/buyer-row-rules.test.ts`, `apps/api/tests/buyer-row-rules.test.ts` and `apps/api/tests/purchases.test.ts`. See docs/specs/buyer-row-rules.md. **MONEY/BID CHANGE — needs human review.**

Account lockout (2026-12-16): longer locks for repeated wrong passwords, for buyers and staff. Tested by `tests/sign-in-lock.test.ts`, `apps/api/tests/buyer-sign-in-lock.test.ts` and `apps/api/tests/staff-sign-in-security.test.ts`. See docs/specs/sign-in-lockout.md.
