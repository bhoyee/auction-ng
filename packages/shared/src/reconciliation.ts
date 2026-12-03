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
  'other',
] as const;
export type ReconciliationKind = (typeof reconciliationKinds)[number];
export const reconciliationKindLabels: Record<ReconciliationKind, string> = {
  missing_ours: 'Not recorded here',
  missing_paystack: 'Not in Paystack',
  amount: 'Amounts differ',
  other: 'Details differ',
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
] as const;
export type ReconciliationExceptionStatus =
  (typeof reconciliationExceptionStatuses)[number];
export const reconciliationExceptionStatusLabels: Record<
  ReconciliationExceptionStatus,
  string
> = {
  open: 'Open',
  cleared: 'Matched on a later check',
  explained: 'Explained',
  credited: 'Applied',
};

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
  })
  .strict();
export type ReconciliationException = z.infer<
  typeof reconciliationExceptionSchema
>;

export const reconciliationDayQuerySchema = z
  .object({ cursor: z.string().max(80).optional() })
  .strict();
export const reconciliationDayDetailSchema = z
  .object({
    summary: reconciliationDaySummarySchema.nullable(),
    exceptions: z.array(reconciliationExceptionSchema).max(50),
    nextCursor: z.string().nullable(),
    canManage: z.boolean(),
    canReopen: z.boolean(),
    /** A day can be closed only once it is over in Lagos. */
    dayOver: z.boolean(),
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
export const reconciliationExplainSchema = z
  .object({
    idempotencyKey: key,
    id: z.uuid(),
    note: z.string().trim().min(10, 'Write at least 10 characters.').max(500),
  })
  .strict();
export const reconciliationApplySchema = z
  .object({ idempotencyKey: key, id: z.uuid() })
  .strict();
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
