import { z } from 'zod';

// Ledger explorer (Finance part 4b, 2026-12-03). Read-only: staff see every
// ledger transaction with its double-entry lines, in plain words. Nothing
// here edits the ledger.

export const ledgerOperationFilters = [
  'topup',
  'hold',
  'release',
  'capture',
  'debit',
  'payout',
  'refund',
] as const;
export type LedgerOperationFilter = (typeof ledgerOperationFilters)[number];
export const ledgerOperationLabels: Record<LedgerOperationFilter, string> = {
  topup: 'Top-ups',
  hold: 'Money held',
  release: 'Holds released',
  capture: 'Payments for won items',
  debit: 'Wallet payments',
  payout: 'Withdrawals paid',
  refund: 'Refunds',
};

/** Reference prefixes, most specific first, and what they were for. */
const referenceLabels: [string, string][] = [
  ['paystack:', 'Wallet top-up'],
  ['purchase:credit:', 'Buy Now payment credited to wallet'],
  ['purchase:debit:', 'Buy Now payment from wallet'],
  ['storage:', 'Storage fee'],
  ['withdraw:hold:', 'Withdrawal set aside'],
  ['withdraw:release:', 'Withdrawal hold released for payout'],
  ['withdraw:pay:', 'Withdrawal paid'],
  ['withdraw:fee:', 'Withdrawal fee'],
  ['withdraw:reverse:', 'Withdrawal returned by the bank'],
  ['withdraw:reject:', 'Withdrawal rejected, money returned'],
  ['withdraw:cancel:', 'Withdrawal cancelled, money returned'],
  ['staff-refund:', 'Refund by staff'],
  ['settlement:', 'Payment for won item'],
  ['bid:reserve:', 'Bid hold'],
  ['bid:release:', 'Bid hold released'],
  ['prebid:hold:', 'Bid hold before the auction starts'],
  ['prebid:replace:', 'Bid hold changed'],
  ['prebid:release:', 'Bid hold released'],
];
const operationLabels: Record<string, string> = {
  topup: 'Wallet top-up',
  hold: 'Money held',
  release: 'Hold released',
  capture: 'Payment for won item',
  debit: 'Wallet payment',
  payout: 'Withdrawal paid',
  refund: 'Refund',
};

/** What a ledger transaction was for, in plain words. */
export function ledgerLabel(t: {
  reference: string;
  operation: string | null;
  type: string;
}) {
  for (const [prefix, label] of referenceLabels)
    if (t.reference.startsWith(prefix)) return label;
  if (t.operation && operationLabels[t.operation])
    return operationLabels[t.operation] ?? 'Ledger entry';
  if (t.type === 'storage_receipt') return 'Storage fee received';
  return 'Ledger entry';
}

/** A ledger account in words. */
export function ledgerAccountLabel(a: { kind: string; code: string }) {
  if (a.kind === 'available') return 'Buyer’s available balance';
  if (a.kind === 'held') return 'Buyer’s held money';
  if (a.code === 'system:payments-clearing') return 'Payments clearing';
  if (a.code === 'system:sales-settlement') return 'Sales settlement';
  const name = a.code.replace(/^system:/, '').replaceAll('-', ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The widest date range one query may cover. */
export const LEDGER_MAX_RANGE_DAYS = 366;

const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const day = z
  .string()
  .regex(dayPattern, 'Choose a date.')
  .refine(
    (v) => new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v,
    'Choose a date.',
  );

export const ledgerQuerySchema = z
  .object({
    operation: z.enum(ledgerOperationFilters).optional(),
    /** A buyer number ("B-10021") or a buyer ID. */
    buyer: z.string().trim().max(60).optional(),
    reference: z.string().trim().max(160).optional(),
    from: day.optional(),
    to: day.optional(),
    cursor: z.string().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'The start date must be on or before the end date.',
    path: ['to'],
  })
  .refine(
    (v) =>
      !v.from ||
      !v.to ||
      (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <
        LEDGER_MAX_RANGE_DAYS,
    {
      message: `Choose ${LEDGER_MAX_RANGE_DAYS} days or fewer.`,
      path: ['from'],
    },
  );
export type LedgerQuery = z.input<typeof ledgerQuerySchema>;

const kobo = z.number().int().safe();

export const ledgerLineSchema = z
  .object({
    account: z.string(),
    side: z.enum(['debit', 'credit']),
    amountKobo: kobo.nonnegative(),
  })
  .strict();

export const ledgerRowSchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    label: z.string(),
    operation: z.string().nullable(),
    reference: z.string(),
    amountKobo: kobo.nullable(),
    availableDeltaKobo: kobo.nullable(),
    heldDeltaKobo: kobo.nullable(),
    buyer: z
      .object({
        id: z.uuid(),
        name: z.string(),
        number: z.string(),
      })
      .strict()
      .nullable(),
    lines: z.array(ledgerLineSchema).max(20),
  })
  .strict();
export type LedgerRow = z.infer<typeof ledgerRowSchema>;

export const ledgerPageSchema = z
  .object({
    items: z.array(ledgerRowSchema).max(50),
    nextCursor: z.string().nullable(),
    /** Customer money held: a liability, never revenue. */
    float: z
      .object({
        availableKobo: kobo,
        heldKobo: kobo,
        updatedAt: z.iso.datetime().nullable(),
      })
      .strict(),
    /** What a buyer or reference filter matched, if anything. */
    matched: z
      .object({
        buyer: z.string().nullable(),
        reference: z.string().nullable(),
      })
      .strict(),
    canOpenBuyers: z.boolean(),
  })
  .strict();
export type LedgerPage = z.infer<typeof ledgerPageSchema>;
