import { z } from 'zod';
import { koboSchema } from './kobo-schema';
import { refundReasons } from './invoices';

// Finance › Refunds and payouts (owner mockups admin-refunds.png and
// admin-payout.png, 2026-12-04): one queue for refund requests and buyer
// withdrawals. Refund rules are unchanged; a withdrawal above an admin-set
// amount waits for one finance approval after the existing checks.

/** ₦50,000: withdrawals above this wait for a finance approval. */
export const DEFAULT_PAYOUT_APPROVAL_ABOVE_KOBO = 5_000_000;

/**
 * Daily withdrawal limit per buyer (owner 2026-12-12): admins set it in
 * Fees and rules. ₦1,000 (the withdrawal minimum) to ₦100m, the cap only
 * catching typos. Matches the payout_rules_daily_limit_range check.
 */
export const DAILY_WITHDRAWAL_LIMIT_MIN_KOBO = 100_000;
export const DAILY_WITHDRAWAL_LIMIT_MAX_KOBO = 10_000_000_000;

/** Strictly above the amount: exactly ₦50,000 still pays automatically. */
export function payoutNeedsApproval(
  amountKobo: number,
  approvalAboveKobo: number,
) {
  for (const value of [amountKobo, approvalAboveKobo])
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError('Amounts are whole kobo.');
  return amountKobo > approvalAboveKobo;
}

export const payoutRulesSchema = z
  .object({
    approvalAboveKobo: koboSchema,
    dailyLimitKobo: koboSchema,
    revision: z.number().int().positive(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().nullable(),
  })
  .strict();
// Either value can be saved on its own; at least one must be given.
export const payoutRulesUpdateSchema = z
  .object({
    approvalAboveKobo: koboSchema.optional(),
    dailyLimitKobo: koboSchema
      .min(
        DAILY_WITHDRAWAL_LIMIT_MIN_KOBO,
        'The daily limit must be at least ₦1,000.',
      )
      .max(
        DAILY_WITHDRAWAL_LIMIT_MAX_KOBO,
        'The daily limit can’t be more than ₦100,000,000.',
      )
      .optional(),
    expectedRevision: z.number().int().positive(),
    reason: z.string().trim().min(5, 'Say why you’re changing it.').max(240),
    idempotencyKey: z.uuid(),
  })
  .strict()
  .refine(
    (v) => v.approvalAboveKobo !== undefined || v.dailyLimitKobo !== undefined,
    { message: 'Enter a new amount.', path: ['approvalAboveKobo'] },
  );
export type PayoutRules = z.infer<typeof payoutRulesSchema>;
export type PayoutRulesUpdate = z.input<typeof payoutRulesUpdateSchema>;

/** Why a withdrawal waits for a person. Fixed when the buyer confirms. */
export const withdrawalReviewReasons = [
  'over_limit',
  'unspent_topup',
  'account_held',
  'bank_funds',
  'risk_check',
] as const;
export type WithdrawalReviewReason = (typeof withdrawalReviewReasons)[number];
export const withdrawalReviewReasonLabels: Record<
  WithdrawalReviewReason,
  string
> = {
  over_limit: 'Above the approval amount',
  unspent_topup: 'Topped up, then asked to withdraw',
  account_held: 'Withdrawals on hold for this account',
  bank_funds: 'More than the buyer topped up by bank',
  risk_check: 'Risk check needs a person',
};

export function formatRefundRef(number: number | bigint) {
  return 'REF-' + String(number).padStart(4, '0');
}
export function formatPayoutRef(number: number | bigint) {
  return 'PAY-' + String(number).padStart(4, '0');
}
/** REF-2291 or PAY-0112, as typed or linked; case and padding don't matter. */
export function parseQueueRef(
  value: string,
): { kind: 'refund' | 'payout'; number: number } | undefined {
  const match = /^(REF|PAY)-?(\d{1,15})$/i.exec(value.trim());
  if (!match?.[1] || !match[2]) return undefined;
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number < 1) return undefined;
  return {
    kind: match[1].toUpperCase() === 'REF' ? 'refund' : 'payout',
    number,
  };
}

export const queueTabs = [
  'waiting',
  'to_pay',
  'paid',
  'rejected',
  'failed',
] as const;
export type QueueTab = (typeof queueTabs)[number];
export const queueTabLabels: Record<QueueTab, string> = {
  waiting: 'Waiting for approval',
  to_pay: 'Approved, to pay',
  paid: 'Paid',
  rejected: 'Rejected',
  failed: 'Failed',
};
/** Statuses in each tab. Refunds pay at approval, so never wait "to pay". */
export const queueTabStatuses: Record<
  QueueTab,
  { refund: readonly string[]; payout: readonly string[] }
> = {
  waiting: { refund: ['requested'], payout: ['review', 'id_requested'] },
  to_pay: { refund: [], payout: ['queued', 'processing', 'pending'] },
  paid: { refund: ['approved'], payout: ['success'] },
  rejected: {
    refund: ['rejected', 'sent_back'],
    payout: ['rejected', 'cancelled'],
  },
  failed: { refund: [], payout: ['failed', 'reversed'] },
};
/** The oldest first while waiting; the newest first everywhere else. */
export const queueTabOldestFirst = (tab: QueueTab) =>
  tab === 'waiting' || tab === 'to_pay';

export function refundStatusLabel(status: string) {
  return (
    (
      {
        requested: 'Waiting for approval',
        approved: 'Paid to wallet',
        rejected: 'Rejected',
        sent_back: 'Sent back',
      } as Record<string, string>
    )[status] ?? status
  );
}
export function payoutStatusLabel(
  status: string,
  input: {
    reviewRequired: boolean;
    processingIssue?: string | null;
    /** Finance recorded the ID the buyer sent (2026-12-05). */
    idReceived?: boolean;
  },
) {
  if (status === 'id_requested')
    return input.idReceived
      ? 'ID received: ready to review'
      : 'Asked for ID: waiting for the buyer';
  if (status === 'queued')
    return input.processingIssue === 'low_balance'
      ? 'Approved, waiting for Paystack balance'
      : input.reviewRequired
        ? 'Approved, to pay'
        : 'Auto-approved';
  return (
    (
      {
        review: 'Waiting for approval',
        processing: 'Sending',
        pending: 'Sending',
        success: 'Paid',
        failed: 'Failed',
        reversed: 'Failed (reversed by the bank)',
        rejected: 'Rejected',
        cancelled: 'Cancelled by the buyer',
      } as Record<string, string>
    )[status] ?? status
  );
}
export type QueueTone = 'waiting' | 'progress' | 'done' | 'bad' | 'neutral';
export function queueStatusTone(kind: 'refund' | 'payout', status: string) {
  if (['requested', 'review', 'id_requested'].includes(status))
    return 'waiting' as const;
  if (['queued', 'processing', 'pending'].includes(status))
    return 'progress' as const;
  if (status === 'success' || (kind === 'refund' && status === 'approved'))
    return 'done' as const;
  if (['failed', 'reversed', 'rejected'].includes(status))
    return 'bad' as const;
  return 'neutral' as const;
}

const day = z.iso.date();
const optionalKobo = z.coerce
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);
export const queueQuerySchema = z
  .object({
    tab: z.enum(queueTabs).default('waiting'),
    type: z.enum(['refund', 'payout']).optional(),
    minKobo: optionalKobo.optional(),
    maxKobo: optionalKobo.optional(),
    requestedBy: z.uuid().optional(),
    buyer: z.uuid().optional(),
    from: day.optional(),
    to: day.optional(),
    q: z.string().trim().max(80).optional(),
    cursor: z.string().max(300).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict();
export type QueueQuery = z.input<typeof queueQuerySchema>;

export const queueItemSchema = z
  .object({
    ref: z.string(),
    kind: z.enum(['refund', 'payout']),
    id: z.uuid(),
    status: z.string(),
    statusLabel: z.string(),
    title: z.string(),
    summary: z.string(),
    amountKobo: koboSchema,
    createdAt: z.iso.datetime(),
    /** A failed ₦10,000+ transfer whose ₦50 stamp duty finance must settle. */
    levyWaiting: z.boolean(),
    /** Asked the buyer for ID: still waiting, or finance recorded it. */
    idStatus: z.enum(['waiting', 'received']).nullable(),
  })
  .strict();
export const queueCountsSchema = z
  .object({
    waiting: z.number().int().min(0),
    to_pay: z.number().int().min(0),
    paid: z.number().int().min(0),
    rejected: z.number().int().min(0),
    failed: z.number().int().min(0),
  })
  .strict();
export const queuePageSchema = z
  .object({
    items: z.array(queueItemSchema).max(50),
    nextCursor: z.string().nullable(),
    counts: queueCountsSchema,
    approvalAboveKobo: koboSchema,
    requesters: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .max(200),
  })
  .strict();
export type QueueItem = z.infer<typeof queueItemSchema>;
export type QueuePage = z.infer<typeof queuePageSchema>;

const person = z.object({ id: z.uuid(), name: z.string() }).strict();
const historyItem = z
  .object({
    label: z.string(),
    by: z.string().nullable(),
    at: z.iso.datetime(),
    note: z.string().nullable(),
  })
  .strict();
const ledgerEntry = z
  .object({ entryNumber: z.string(), label: z.string() })
  .strict();

export const refundDetailSchema = z
  .object({
    kind: z.literal('refund'),
    ref: z.string(),
    id: z.uuid(),
    status: z.string(),
    statusLabel: z.string(),
    amountKobo: koboSchema,
    buyer: person,
    walletId: z.uuid().nullable(),
    invoice: z.object({ id: z.uuid(), number: z.string() }).strict(),
    requestedBy: person.extend({ role: z.string() }),
    createdAt: z.iso.datetime(),
    reason: z.enum(refundReasons),
    reasonLabel: z.string(),
    note: z.string().nullable(),
    ticket: z
      .object({
        id: z.uuid(),
        number: z.string(),
        photos: z.array(z.uuid()).max(12),
      })
      .strict()
      .nullable(),
    lines: z.array(
      z
        .object({
          lotNumber: z.string(),
          title: z.string(),
          hammerKobo: koboSchema,
          premiumKobo: koboSchema,
          feesKobo: koboSchema,
          requestedKobo: koboSchema,
          refundFeesKobo: koboSchema,
        })
        .strict(),
    ),
    hammerPremiumKobo: koboSchema,
    /** Requested minus the lots' hammer + premium (positive: more). */
    differenceKobo: z.number().int(),
    resubmits: z.string().nullable(),
    resubmittedAs: z.string().nullable(),
    ledgerEntries: z.array(ledgerEntry),
    history: z.array(historyItem),
    can: z
      .object({
        approve: z.boolean(),
        reject: z.boolean(),
        sendBack: z.boolean(),
        resubmit: z.boolean(),
      })
      .strict(),
    blockedReason: z.string().nullable(),
  })
  .strict();

/**
 * The ₦50 stamp duty on a failed ₦10,000+ transfer (owner rule 2026-12-04):
 * it waits until finance confirms what Paystack did with it. Returned goes
 * to the buyer; kept is borne by the buyer. GiddyDeal never pays it.
 */
export const payoutLevyStatuses = ['waiting', 'returned', 'kept'] as const;
export type PayoutLevyStatus = (typeof payoutLevyStatuses)[number];
export const payoutLevyLabels: Record<PayoutLevyStatus, string> = {
  waiting: '₦50 stamp duty to settle',
  returned: '₦50 stamp duty returned to the buyer',
  kept: '₦50 stamp duty kept by Paystack',
};
export const payoutCheckSchema = z
  .object({
    key: z.enum(['name', 'bank_used', 'fraud', 'topup', 'balance']),
    ok: z.boolean(),
    title: z.string(),
    detail: z.string(),
  })
  .strict();
export const payoutDetailSchema = z
  .object({
    kind: z.literal('payout'),
    ref: z.string(),
    id: z.uuid(),
    status: z.string(),
    statusLabel: z.string(),
    amountKobo: koboSchema,
    feeKobo: koboSchema,
    levyKobo: koboSchema,
    totalKobo: koboSchema,
    buyer: person,
    walletId: z.uuid(),
    bank: z
      .object({
        bankName: z.string(),
        last4: z.string(),
        accountName: z.string(),
      })
      .strict(),
    createdAt: z.iso.datetime(),
    reviewRequired: z.boolean(),
    reasons: z.array(z.enum(withdrawalReviewReasons)),
    availableBeforeKobo: koboSchema.nullable(),
    checks: z.array(payoutCheckSchema),
    failureReason: z.string().nullable(),
    paystackReference: z.string(),
    waitingForBalance: z.boolean(),
    retryOf: z.string().nullable(),
    retriedAs: z.string().nullable(),
    /** What went back to the buyer's wallet after a failed transfer. */
    returnedKobo: koboSchema.nullable(),
    /** The ₦50 stamp duty on a failed ₦10,000+ transfer (owner 2026-12-04). */
    levy: z
      .object({
        status: z.enum(payoutLevyStatuses),
        /** Held in the wallet (true) or still with the reversed payout. */
        held: z.boolean(),
        decidedBy: z.string().nullable(),
        decidedAt: z.iso.datetime().nullable(),
        note: z.string().nullable(),
      })
      .strict()
      .nullable(),
    /** Asked the buyer for ID (2026-12-05): who asked, and who recorded it. */
    idCheck: z
      .object({
        status: z.enum(['waiting', 'received']),
        requestedBy: z.string().nullable(),
        requestedAt: z.iso.datetime(),
        receivedBy: z.string().nullable(),
        receivedAt: z.iso.datetime().nullable(),
        note: z.string().nullable(),
      })
      .strict()
      .nullable(),
    ledgerEntries: z.array(ledgerEntry),
    history: z.array(historyItem),
    can: z
      .object({
        approve: z.boolean(),
        reject: z.boolean(),
        askForId: z.boolean(),
        idReceived: z.boolean(),
        retry: z.boolean(),
        sendNow: z.boolean(),
        levyReturned: z.boolean(),
        levyKept: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const queueDetailSchema = z.discriminatedUnion('kind', [
  refundDetailSchema,
  payoutDetailSchema,
]);
export type RefundDetail = z.infer<typeof refundDetailSchema>;
export type PayoutDetail = z.infer<typeof payoutDetailSchema>;
export type QueueDetail = z.infer<typeof queueDetailSchema>;
export type PayoutCheck = z.infer<typeof payoutCheckSchema>;

export const queueActionSchema = z
  .object({
    idempotencyKey: z.uuid(),
    note: z.string().trim().min(3, 'Add a short note.').max(500),
  })
  .strict();
export type QueueActionInput = z.input<typeof queueActionSchema>;
export const queueActionResultSchema = z
  .object({ ref: z.string(), status: z.string(), message: z.string() })
  .strict();

/**
 * Bank account names against the buyer's verified name, allowing a different
 * order and initials ("IBRAHIM A MUSA" matches "Ibrahim Musa").
 */
export function namesMatch(bankName: string, buyerName: string) {
  const words = (value: string) =>
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter(Boolean);
  const bank = words(bankName),
    buyer = words(buyerName);
  const full = buyer.filter((w) => w.length > 1);
  if (!full.length || !bank.length) return false;
  const used = new Set<number>();
  for (const word of buyer) {
    const index = bank.findIndex(
      (b, i) =>
        !used.has(i) &&
        (b === word ||
          (word.length === 1 && b.startsWith(word)) ||
          (b.length === 1 && word.startsWith(b))),
    );
    if (index < 0) return false;
    used.add(index);
  }
  // Every buyer word is there (initials allowed) and at least one in full.
  return full.some((w) => bank.includes(w));
}

/** The lots' hammer and premium, which a refund is compared with. */
export function refundDifferenceKobo(
  requestedKobo: number,
  lines: readonly { hammerKobo: number; premiumKobo: number }[],
) {
  const base = lines.reduce((s, l) => s + l.hammerKobo + l.premiumKobo, 0);
  return { hammerPremiumKobo: base, differenceKobo: requestedKobo - base };
}
