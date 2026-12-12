# Wallet withdrawals — implementation specification

Status: implementation available for local test-mode review. Production activation,
real-provider KYC acceptance and stamp-duty reversal reconciliation remain open.

## Approved by the owner, 2026-10-30

- Withdraw from available wallet funds only, never active bid/purchase reservations.
- Pay a verified Nigerian bank account belonging to the buyer.
- Require password reauthentication and a purpose-bound email code before sending.
- The buyer pays disclosed transfer fees and applicable levy. Show bank credit,
  fee/levy lines and total wallet deduction before confirmation.
- Configurable minimum bank credit: 100,000 kobo (NGN 1,000).
- Daily withdrawal limit per buyer: 50,000,000 kobo (NGN 500,000) by default. Since 2026-12-12 admins change it in Fees and rules › Withdrawal approval (`payout_rules.daily_limit_kobo`, ₦1,000 to ₦100m); it applies to withdrawals confirmed after the change.
- Bank-funded money is eligible for automatic processing; card-funded money needs
  review. Unknown funding provenance must not be treated as bank-funded.
- Start processing automatically, but do not promise instant bank credit.
- Use Paystack test credentials during development. Production activation and
  human money-code review remain separate requirements.

## Further owner approvals, 2026-10-30

BVN + bank-account verification is required before the first withdrawal. Spending
and reservations use bank-funded money before card/review money. Profile names
remain editable and are not identity evidence. Beneficiary identity is an
immutable, encrypted snapshot verified through a signed matching callback plus
provider re-fetch. Owner approval now permits self-service bank changes using
password plus a purpose-bound email code, verification against the existing BVN,
and a block while a withdrawal is outstanding. Original bank snapshots are retained.

## Implementation

1. Add shared withdrawal schemas, integer fee calculations and configurable limits
   in `packages/shared`, with table-driven tests first.
2. Add new Prisma migrations for encrypted verified beneficiary records,
   purpose-bound withdrawal challenges, source eligibility and withdrawal states.
   Include unique request/provider references and indexes for owned history,
   daily-limit enforcement and pending reconciliation. Regenerate the complete
   database dictionary.
3. Extend the existing `PaymentProvider`/Paystack adapter with account verification,
   recipient creation, transfer submission and transfer verification. Do not reuse
   incoming transaction verification as outgoing-transfer verification.
4. Keep all money movement inside LedgerService. Atomically check eligible
   available funds and the daily limit under wallet locks, reserve the complete
   deduction, consume the bound code, and record one durable request. Bind the
   challenge to user, session, recipient, amount, fees and expiry.
5. Process queued transfers with a stable provider reference. An unknown response
   remains pending: reconcile it rather than releasing funds or sending a second
   transfer. Verify webhook signatures and re-fetch outgoing transfer status,
   reference, amount, currency, environment and recipient before settlement.
6. Handle successful, failed and reversed transfers idempotently, including a
   reversal arriving after success and duplicate/out-of-order callbacks. Restore
   only the amounts confirmed refundable by the provider; retain correct fee
   accounting. Never overwrite a pending result based on a browser claim.
7. Add authenticated, rate-limited NestJS endpoints with strict Zod validation,
   owner-scoped cursor history, Swagger and typed API-client methods. Staff review
   actions require finance permissions and audit records.
8. Add the Wallet withdrawal UI using shared components: beneficiary verification,
   quote, password/code confirmation, pending/success/failure/review states and
   silent history updates. Keep bank details encrypted and masked in responses.

## Required targeted verification

Fee boundaries; limits; mixed provenance; bidding-versus-withdrawal races; parallel
withdrawals; exact retries and conflicting keys; insufficient funds; incorrect,
expired, reused or altered challenge; suspended/staff users; account ownership;
timeout after provider acceptance; forged and replayed webhooks; terminal reversal;
provider insufficient liquidity; encrypted PII; SMTP failure; owned history and
finance review. Run affected integration/concurrency tests, lint/types, relevant
builds and responsive screenshots, without unrelated full-application suites.

MONEY/BID CHANGE — needs human review.

## Provider references

- [Paystack transfer lifecycle](https://paystack.com/docs/transfers/how-transfers-work/)
- [Transfer API](https://paystack.com/docs/api/transfer/)
- [Customer identity validation](https://paystack.com/docs/identity-verification/validate-customer/)
- [Account resolution](https://paystack.com/docs/identity-verification/verify-account-number/)
- [Transfer pricing](https://support.paystack.com/en/articles/2130370)
- [Stamp duty on transfers](https://support.paystack.com/en/articles/7573314)
- [Eligible business types](https://support.paystack.com/en/articles/2128898)

Paystack requires a registered business with transfer access and sufficient
transfer balance. Its documentation describes normal processing in seconds but
allows pending bank delays. Account resolution confirms an account name; it does
not independently prove that the logged-in buyer owns it. Check provider pricing
and verification availability again when implementing and before production.

## Operational behaviour and remaining acceptance

- New bank-funded credits carry their source through ledger reservations, raises,
  captures, releases and refunds. Existing balances remain review-only: no guessed
  backfill or rewritten journal. Public refund methods still reject payout sources;
  verified payout reversals use a separate internal ledger operation.
- The daily limit counts principal confirmed during an Africa/Lagos calendar day,
  including pending/review requests; fees are additional. Terminal failed/reversed
  requests stop consuming that day's limit. The minimum is the bank credit amount.
- A separate BullMQ withdrawal worker reconciles a bounded batch every five seconds
  so provider calls do not delay auction closing. It also rotates through successful
  transfers to detect missed reversal callbacks. Unknown results keep reservations.
  A missing transfer can be retried only with its original provider reference,
  following Paystack's documented duplicate-credit protection.
- Finance/admin review is an authenticated API with existing staff MFA and encrypted
  audit records. The staff portal screen remains a separate task; no buyer can
  approve their own request. Successful/failed/reversed/declined outcomes enqueue
  unique owned bell and professional email notices with a masked account number.
- Pending quotes remain immutable. Receipts distinguish quoted charges from final
  retained fees and returned amounts. Success, failure and reversal are never inferred
  from a browser return page.
- Production defaults to WITHDRAWALS_ENABLED=false. Only test keys are accepted by
  the provider. Local ignored environment files enable test-mode previews with the
  approved minimum/daily limit. No secrets are committed.
- Read-only sandbox checks with the configured test key confirmed balance access.
  The fictional documentation examples failed account resolution (HTTP 400/422).
  This does not establish whether a real customer bank account can resolve. Real
  beneficiary/BVN acceptance still requires a valid supported sandbox flow; no fake
  verification bypass has been added.
- Paystack's public transfer API does not define whether fee_charged includes retained
  stamp duty after reversal. Failed/reversed levy-bearing requests therefore remain
  protected for reconciliation; the code does not guess that refund. This is an open
  provider-acceptance item before production or unrestricted withdrawal acceptance.
- Relevant checks cover fee bands, source allocation, concurrency, codes, ownership,
  finance review, transfer replay/recovery, receipts and notification rendering. See
  [responsive previews and validation](../design/wallet-withdrawals/README.md).

## Configuration

WITHDRAWALS_ENABLED gates sending and verification. WITHDRAWAL_MINIMUM_KOBO defaults
to 100000. Docker passes these to the API
and the enable flag to the worker. The existing Paystack webhook URL remains
/payments/webhook: no separate withdrawal webhook URL is needed. Subscribe/allow
transfer.success, transfer.failed, transfer.reversed and customeridentification
success/failure events. Provider-side transfer approvals, sufficient Paystack
balance and a registered business with transfer/KYC access are operational
prerequisites; do not weaken provider approval settings from application code.

The additive migrations are 20261030000400_withdrawal_sources,
20261030000500_withdrawals and 20261030000600_withdrawal_receipts. The generated
[database dictionary](database-schema.md) lists every new column, relation, index,
unique/check constraint and trigger. No existing data is deleted.

## Bank-picker correction, 2026-10-30

Load the complete provider directory automatically through the existing bounded
cursor API. Buyers search bank names in a shared keyboard-accessible combobox;
there is no manual pagination. Refresh on opening, focus, reconnect and every
minute while open. Retain the last complete directory on refresh failure and show
a solid red retry banner. All withdrawal request errors use the same red alert
style. See [targeted screenshots and checks](../design/wallet-bank-picker/README.md).

Bank-directory regression: the real Paystack response includes a two-character
bank code (`09`). Shared directory and withdrawal-input validation must preserve
that identifier rather than rejecting an entire bank page. All nine actual pages
were validated after correction; see [actual-response review](../design/wallet-bank-directory/README.md).

Fee coverage correction: POST /withdrawals/quote checks the authenticated buyer's
available balance under a wallet lock against the complete quoted deduction.
Insufficient funds returns HTTP 422 before password/code continuation; no reservation
or email is created by preview. Confirmation still rechecks against concurrent
spending. The original verified beneficiary stays immutable; self-service account
replacement is implemented as a separate current selection after fresh verification.
See [targeted review](../design/withdrawal-quote-balance/README.md).

**MONEY/BID CHANGE — needs human review**

## Self-service bank changes, 2026-10-30

- `Change account` beside the masked beneficiary opens a bank-search/account-number
  form, password confirmation and explicit consent to reuse the stored BVN.
- Start/confirm/retry operations use the existing withdrawal mutation limits and
  owner/session authentication. Read status uses the bounded payment-read budget.
  Codes last five minutes, allow five attempts, bind to the exact replacement,
  original bank, user/session and credential/BVN snapshots, and use a separate
  `bank-change` email purpose. Request keys are immutable and unique per user.
- Confirming consumes the code before sending verification. The stored BVN and
  original verified legal names are used; profile names and client-supplied BVNs
  cannot replace that identity. Resolve the new account and require the verified
  names, a matching signed identification event and provider re-fetch before switching.
  This reuses Paystack's asynchronous [identity event contract](https://paystack.com/docs/payments/dedicated-virtual-accounts/#handling-events).
- Block changes for review/queued/processing/pending withdrawals under the same
  user lock as withdrawal confirmation. While a confirmed bank change awaits
  verification, block new withdrawal confirmations. Old-bank drafts cannot be
  confirmed after selection changes. Prior paid/failed withdrawals retain their
  bank IDs and encrypted snapshots.
- `withdrawal_banks.is_current` has a partial unique user index. Historical bank
  records are retained, account ownership remains globally unique and identity
  columns stay immutable. Customer references may repeat across a user's versions;
  callbacks match the active change and its exact identity contract.
- `withdrawal_bank_changes` records challenges and outcomes with owned composite
  foreign keys, immutable contracts/bindings, a status machine, attempt bounds and
  a partial unique active user index. All fields, keys and indexes appear in the
  generated [database dictionary](database-schema.md). Migration:
  `20261030000700_withdrawal_bank_changes`.
- Failed/expired verification leaves the old bank selected. Credential resets or
  revoked/expired sessions cancel pending verification on reconciliation without
  changing that bank. Retry resumes the same code delivery/verification; it cannot
  change details or automatically trust a timeout. A historical verified bank can
  be selected again only through a fresh challenge and identity callback.
- No new dependency or money movement is added. Production activation and real
  provider KYC acceptance remain open with the existing withdrawal launch gates.

Validation: 18 targeted withdrawal/bank-change integration and concurrency tests,
8 email tests, relevant lint/type checks, API/worker/web builds and
[responsive popup review](../design/withdrawal-bank-change/README.md).

## Cancellation and wallet polish (2026-10-30)

MONEY/BID CHANGE ? needs human review

`POST /withdrawals/:id/cancel` accepts an empty strict body and requires the authenticated owner and mutation rate limit. Only draft and review requests are eligible. Lock user, wallet and request in the same order as finance approval; recheck state after locking. Cancelled retries return the same receipt. Approved, processing and terminal requests reject cancellation. Draft cancellation moves no funds; review cancellation releases the reservation through LedgerService once using a unique cancellation key, charges zero fees and records the returned total. History is retained and one in-app/email notification is queued. No provider transfer is recalled.

Migration `20261030000800_withdrawal_cancellation` extends the status constraint and enforces eligible transitions plus terminal cancellation in the database guard. Columns, relations and indexes are unchanged; constraints are recorded in the database dictionary. Shared cancellation eligibility is consumed by both API and wallet. The typed API client and Swagger expose the endpoint.

Validation: 22 targeted withdrawal integration/concurrency tests, 10 cancellation-policy cases and 3 email cases; relevant lint/types, production API/worker/web builds and three-width browser checks. No new dependency, environment variable or payment-provider contract.

## Provider transfer access rejection (2026-10-31)

MONEY/BID CHANGE - needs human review.

A real test-mode initiation for the existing reference returned HTTP 400 / transfer_unavailable: the Paystack account cannot initiate third-party payouts as a Starter Business. Verification returned 404 Transfer not found. The owner retained test mode and requested correction of the misleading pending status; successful provider acceptance remains unverified.

The adapter preserves this known rejection as PayoutSetupError with fixed safe text. Withdrawal processing stores a nullable processing_issue=provider_account code while retaining pending settlement and the existing reservation. The typed shared receipt/API-client/Swagger response exposes processingIssue (null when clear); the table and popup show Payment service unavailable with an explanation that GiddyDeal transfer access needs setup. No raw provider text or PII is returned. Unknown network/HTTP errors are not classified as account setup. Matching verified results clear the issue inside the existing settlement transaction. Retry still uses the original provider reference.

Migration 20261031000100_withdrawal_processing_issue adds one nullable VARCHAR(32) column and a constraint limiting non-null values to provider_account. No relations, indexes, money values or status transitions change. The complete dictionary includes the new column/type/check. No new dependency or environment variable. Tests cover blocker classification/privacy, retained reservations and exact-once recovery under concurrent settlement.
