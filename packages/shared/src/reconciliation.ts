import { z } from 'zod';

// Daily Paystack reconciliation (Finance part 4, owner 2026-12-03). A Lagos
// day is matched when every Paystack payment and transfer agrees with our
// records and the ledger; it is closed only when nothing is left open.

export const reconciliationDayStatuses = ['open', 'matched', 'closed'] as const;
export type ReconciliationDayStatus =
  (typeof reconciliationDayStatuses)[number];

export const reconciliationKinds = [
  'missing_ours',
  'missing_paystack',
  'amount',
  'no_wallet',
  'duplicate',
  'payout',
  'other',
] as const;
export type ReconciliationKind = (typeof reconciliationKinds)[number];
// Wording from the owner's mockup (admin-recon.png, 2026-12-05).
export const reconciliationKindLabels: Record<ReconciliationKind, string> = {
  missing_ours: 'In Paystack, not in ledger',
  missing_paystack: 'In ledger, not in Paystack',
  amount: 'Amount mismatch',
  no_wallet: 'In Paystack, no wallet',
  duplicate: 'Duplicate in ledger',
  payout: 'Payout mismatch',
  other: 'Needs a look',
};

export const reconciliationSources = [
  'topup',
  'buy_now',
  'storage',
  'withdrawal',
] as const;
export type ReconciliationSource = (typeof reconciliationSources)[number];
export const reconciliationSourceLabels: Record<ReconciliationSource, string> =
  {
    topup: 'Wallet top-up',
    buy_now: 'Buy Now payment',
    storage: 'Storage fee',
    withdrawal: 'Withdrawal',
  };

export const reconciliationExceptionStatuses = [
  'open',
  'cleared',
  'explained',
  'credited',
  'corrected',
  'refunded',
  'synced',
] as const;
export type ReconciliationExceptionStatus =
  (typeof reconciliationExceptionStatuses)[number];
export const reconciliationExceptionStatusLabels: Record<
  ReconciliationExceptionStatus,
  string
> = {
  open: 'Open',
  cleared: 'Matched on a later check',
  explained: 'Explained and closed',
  credited: 'Credited',
  corrected: 'Corrected',
  refunded: 'Refunded to sender',
  synced: 'Payout status synced',
};

/** The one main fix each problem offers; "Explain and close" is always there. */
export const reconciliationActions = [
  'credit',
  'correct',
  'refund',
  'sync',
  'none',
] as const;
export type ReconciliationAction = (typeof reconciliationActions)[number];

/** Paystack refund states, as we track them until the money is back. */
export const reconciliationRefundStatuses = [
  'requesting',
  'pending',
  'processing',
  'needs_attention',
  'processed',
  'failed',
] as const;
export type ReconciliationRefundStatus =
  (typeof reconciliationRefundStatuses)[number];
export const reconciliationRefundStatusLabels: Record<
  ReconciliationRefundStatus,
  string
> = {
  requesting: 'Asking Paystack',
  pending: 'Refund requested',
  processing: 'Paystack is sending it',
  needs_attention:
    'Paystack needs the sender’s bank details (add them in Paystack)',
  processed: 'Refunded',
  failed: 'Refund failed',
};

/** Failed checks in a row before finance and admins are told. */
export const RECONCILIATION_FAILURE_ALERT = 3;

/** How far back staff may check a day. */
export const RECONCILIATION_MAX_DAYS_BACK = 90;
/** Days the nightly job checks again while they are still open. */
export const RECONCILIATION_RECHECK_DAYS = 7;

const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const reconciliationDaySchema = z
  .string()
  .regex(dayPattern, 'Choose a date.')
  .refine(
    (v) => new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v,
    'Choose a date.',
  );

/** The Lagos calendar day for a moment, as YYYY-MM-DD. */
export const lagosDay = (at = new Date()) =>
  new Date(at.getTime() + 3_600_000).toISOString().slice(0, 10);
/** The UTC moments a Lagos day covers: [from, to). */
export function lagosDayRange(day: string) {
  const from = new Date(Date.parse(day + 'T00:00:00.000Z') - 3_600_000);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}
/** A Lagos day shifted by whole days. */
export const shiftLagosDay = (day: string, by: number) =>
  new Date(Date.parse(day + 'T00:00:00.000Z') + by * 86_400_000)
    .toISOString()
    .slice(0, 10);

const kobo = z.number().int().safe();
const key = z.uuid();

export const reconciliationDaySummarySchema = z
  .object({
    day: z.string(),
    status: z.enum(reconciliationDayStatuses),
    checkedAt: z.string().nullable(),
    paystackInCount: z.number().int().nonnegative(),
    paystackInKobo: kobo,
    oursInKobo: kobo,
    paystackOutCount: z.number().int().nonnegative(),
    paystackOutKobo: kobo,
    oursOutKobo: kobo,
    openExceptions: z.number().int().nonnegative(),
    openKobo: kobo,
    closedBy: z.string().nullable(),
    closedAt: z.string().nullable(),
    closeNote: z.string().nullable(),
    /** The last check failed (Paystack down, for example) and hasn't passed since. */
    failedAt: z.string().nullable(),
    failures: z.number().int().nonnegative(),
    reopenedBy: z.string().nullable(),
    reopenedAt: z.string().nullable(),
    reopenReason: z.string().nullable(),
    /** A later fix for this closed day, posted on the day it was made. */
    adjustedAt: z.string().nullable(),
    adjustedBy: z.string().nullable(),
    adjustedNote: z.string().nullable(),
  })
  .strict();
export type ReconciliationDaySummary = z.infer<
  typeof reconciliationDaySummarySchema
>;

export const reconciliationDaysQuerySchema = z
  .object({
    cursor: z.string().max(40).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export const reconciliationDaysPageSchema = z
  .object({
    items: z.array(reconciliationDaySummarySchema).max(50),
    nextCursor: z.string().nullable(),
    /** Everything still open across days that aren't closed. */
    open: z.object({ count: z.number().int().nonnegative(), kobo }).strict(),
    canManage: z.boolean(),
    canReopen: z.boolean(),
  })
  .strict();
export type ReconciliationDaysPage = z.infer<
  typeof reconciliationDaysPageSchema
>;

export const reconciliationExceptionSchema = z
  .object({
    id: z.uuid(),
    reference: z.string(),
    direction: z.enum(['in', 'out']),
    source: z.enum(reconciliationSources),
    kind: z.enum(reconciliationKinds),
    reason: z.string(),
    paystackKobo: kobo.nullable(),
    oursKobo: kobo.nullable(),
    buyer: z.object({ id: z.uuid(), name: z.string() }).strict().nullable(),
    status: z.enum(reconciliationExceptionStatuses),
    note: z.string().nullable(),
    resolvedBy: z.string().nullable(),
    resolvedAt: z.string().nullable(),
    /** Staff may apply Paystack's verified record (money in only). */
    canApply: z.boolean(),
    /** One sentence saying what happened, in plain words. */
    description: z.string(),
    /** What the check found, in the matcher's words. */
    cause: z.string(),
    suggestedFix: z.string(),
    action: z.enum(reconciliationActions),
    /** The correction's amount: + credits the wallet, − takes money back. */
    fixKobo: kobo.nullable(),
    /** Whether this viewer may press the main action now. */
    canAct: z.boolean(),
    /** Why the main action is unavailable to this viewer, if it is. */
    actionNote: z.string().nullable(),
    canExplain: z.boolean(),
    ledgerEntry: z
      .object({ id: z.uuid(), number: z.string() })
      .strict()
      .nullable(),
    ticket: z.object({ id: z.uuid(), number: z.string() }).strict().nullable(),
    refund: z
      .object({
        status: z.enum(reconciliationRefundStatuses),
        requestedBy: z.string(),
        requestedAt: z.string(),
      })
      .strict()
      .nullable(),
    attachment: z
      .object({ name: z.string(), bytes: z.number().int().positive() })
      .strict()
      .nullable(),
    /** The closed day this payment belongs to, when the fix lands later. */
    originDay: z.string().nullable(),
    paystackUrl: z.url(),
  })
  .strict();
export type ReconciliationException = z.infer<
  typeof reconciliationExceptionSchema
>;

export const reconciliationDayQuerySchema = z
  .object({
    cursor: z.string().max(80).optional(),
    tab: z.enum(['open', 'resolved']).default('open'),
  })
  .strict();
const checkTotals = z
  .object({
    /** Payments (or transfers) Paystack reported for the day. */
    count: z.number().int().nonnegative(),
    /** How many of those have nothing left to look at. */
    matched: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
  })
  .strict();
export const reconciliationDayDetailSchema = z
  .object({
    summary: reconciliationDaySummarySchema.nullable(),
    exceptions: z.array(reconciliationExceptionSchema).max(50),
    nextCursor: z.string().nullable(),
    tab: z.enum(['open', 'resolved']),
    openCount: z.number().int().nonnegative(),
    resolvedCount: z.number().int().nonnegative(),
    moneyIn: checkTotals,
    moneyOut: checkTotals,
    canManage: z.boolean(),
    canReopen: z.boolean(),
    /** Corrections to a wallet are for admins only (owner, 2026-12-05). */
    canCorrect: z.boolean(),
    /** A day can be closed only once it is over in Lagos. */
    dayOver: z.boolean(),
    today: z.string(),
  })
  .strict();
export type ReconciliationDayDetail = z.infer<
  typeof reconciliationDayDetailSchema
>;

export const reconciliationCheckSchema = z
  .object({ idempotencyKey: key, day: reconciliationDaySchema })
  .strict();
export const reconciliationCloseSchema = z
  .object({
    idempotencyKey: key,
    day: reconciliationDaySchema,
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export const reconciliationReopenSchema = z
  .object({
    idempotencyKey: key,
    day: reconciliationDaySchema,
    reason: z.string().trim().min(10, 'Write at least 10 characters.').max(500),
  })
  .strict();
export const reconciliationApplySchema = z
  .object({ idempotencyKey: key, id: z.uuid() })
  .strict();
const note = z
  .string()
  .trim()
  .min(10, 'Write at least 10 characters.')
  .max(500);
/** An optional photo or PDF with an explanation, base64, up to 5 MB. */
export const reconciliationAttachmentInputSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    content: z
      .string()
      .max(7_000_000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Attach a photo or a PDF.'),
  })
  .strict();
export const reconciliationExplainSchema = z
  .object({
    idempotencyKey: key,
    id: z.uuid(),
    note,
    attachment: reconciliationAttachmentInputSchema.optional(),
  })
  .strict();
export const reconciliationCorrectSchema = z
  .object({
    idempotencyKey: key,
    id: z.uuid(),
    note,
    /** Also open a support conversation with the buyer about it. */
    openTicket: z.boolean().default(false),
  })
  .strict();
export const reconciliationRefundSchema = z
  .object({ idempotencyKey: key, id: z.uuid(), note })
  .strict();
export const reconciliationItemSchema = z
  .object({ idempotencyKey: key, id: z.uuid() })
  .strict();
export type ReconciliationCorrectInput = z.input<
  typeof reconciliationCorrectSchema
>;
export type ReconciliationRefundInput = z.input<
  typeof reconciliationRefundSchema
>;
export type ReconciliationItemInput = z.input<typeof reconciliationItemSchema>;

/** A calendar month of days, for the page's calendar card. */
export const reconciliationMonthParamSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.');
export const reconciliationMonthSchema = z
  .object({
    month: z.string(),
    days: z.array(reconciliationDaySummarySchema).max(31),
    /** The month before, in one line: "November: all 30 days closed". */
    previous: z
      .object({
        month: z.string(),
        daysInMonth: z.number().int().min(28).max(31),
        closed: z.number().int().nonnegative(),
        open: z.number().int().nonnegative(),
      })
      .strict(),
    today: z.string(),
  })
  .strict();
export type ReconciliationMonth = z.infer<typeof reconciliationMonthSchema>;
export type ReconciliationCheckInput = z.input<
  typeof reconciliationCheckSchema
>;
export type ReconciliationCloseInput = z.input<
  typeof reconciliationCloseSchema
>;
export type ReconciliationReopenInput = z.input<
  typeof reconciliationReopenSchema
>;
export type ReconciliationExplainInput = z.input<
  typeof reconciliationExplainSchema
>;
export type ReconciliationApplyInput = z.input<
  typeof reconciliationApplySchema
>;

export const reconciliationResultSchema = z
  .object({ id: z.uuid(), message: z.string() })
  .strict();
export type ReconciliationResult = z.infer<typeof reconciliationResultSchema>;
