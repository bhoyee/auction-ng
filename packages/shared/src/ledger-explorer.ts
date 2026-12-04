import { z } from 'zod';

// Finance › Wallets and ledger (owner mockups admin-ledger.png and
// admin-wallet.png, 2026-12-03). Read-only screens over the double-entry
// ledger: every journal gets a short number ("LE-1000123"), a plain type and
// who made it. Only the ledger service writes; corrections are new entries.

/** The entry types staff filter by, in the mockup's order. */
export const ledgerKinds = [
  'topup',
  'hold',
  'release',
  'win',
  'refund',
  'withdrawal',
  'storage',
  'correction',
] as const;
export type LedgerKind = (typeof ledgerKinds)[number];
export const ledgerKindLabels: Record<LedgerKind, string> = {
  topup: 'Top-up',
  hold: 'Hold',
  release: 'Release',
  win: 'Win captured',
  refund: 'Refund',
  withdrawal: 'Withdrawal',
  storage: 'Storage fee',
  correction: 'Correction',
};

/** What made an entry. Staff entries also carry the person's name. */
export const ledgerMakers = [
  'paystack',
  'bid_engine',
  'lot_close',
  'storage_job',
  'staff',
  'buyer',
  'system',
] as const;
export type LedgerMaker = (typeof ledgerMakers)[number];
export const ledgerMakerLabels: Record<LedgerMaker, string> = {
  paystack: 'Paystack',
  bid_engine: 'Bid engine',
  lot_close: 'Lot close',
  storage_job: 'Storage job',
  staff: 'Staff',
  buyer: 'Buyer',
  system: 'System',
};

/**
 * Where a ledger reference points, by prefix, most specific first. The
 * subject is the record the entry belongs to (a withdrawal, a refund
 * request, a lot, a bid…), found from the reference so search and links
 * don't need a scan of the ledger. The migration that backfills old
 * journals mirrors these rules in SQL; keep them in step.
 */
type Rule = {
  prefix: string;
  kind?: LedgerKind;
  maker: LedgerMaker;
  /** Which ":"-separated part of the reference is the subject's ID. */
  subject?: number;
};
const rules: Rule[] = [
  { prefix: 'auction-storage-', kind: 'storage', maker: 'paystack' },
  { prefix: 'withdraw:hold:', kind: 'withdrawal', maker: 'buyer', subject: 2 },
  {
    prefix: 'withdraw:cancel:',
    kind: 'withdrawal',
    maker: 'buyer',
    subject: 2,
  },
  {
    prefix: 'withdraw:reverse:',
    kind: 'withdrawal',
    maker: 'paystack',
    subject: 2,
  },
  { prefix: 'withdraw:', kind: 'withdrawal', maker: 'staff', subject: 2 },
  { prefix: 'paystack:', kind: 'topup', maker: 'paystack' },
  { prefix: 'purchase:credit:', kind: 'topup', maker: 'paystack', subject: 2 },
  { prefix: 'purchase:debit:', kind: 'win', maker: 'buyer', subject: 2 },
  { prefix: 'storage:', kind: 'storage', maker: 'storage_job', subject: 2 },
  { prefix: 'staff-refund:', kind: 'refund', maker: 'staff', subject: 1 },
  { prefix: 'correction:', kind: 'correction', maker: 'staff', subject: 1 },
  { prefix: 'settlement:', maker: 'lot_close', subject: 1 },
  { prefix: 'bid-cancel:', maker: 'staff', subject: 1 },
  { prefix: 'rebid:', maker: 'staff', subject: 1 },
  { prefix: 'bid:', maker: 'bid_engine', subject: 2 },
  { prefix: 'prebid:', maker: 'bid_engine' },
];
const byOperation: Record<string, LedgerKind> = {
  topup: 'topup',
  hold: 'hold',
  release: 'release',
  capture: 'win',
  debit: 'win',
  refund: 'refund',
  payout: 'withdrawal',
  correction: 'correction',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A journal's type, maker and subject, from its operation and reference. */
export function classifyLedgerJournal(t: {
  operation: string | null;
  reference: string;
  type?: string;
}): { kind: LedgerKind; maker: LedgerMaker; subjectId: string | null } {
  const rule = rules.find((r) => t.reference.startsWith(r.prefix));
  const part =
    rule?.subject === undefined
      ? undefined
      : t.reference.split(':')[rule.subject];
  return {
    kind:
      rule?.kind ??
      (t.type === 'storage_receipt'
        ? 'storage'
        : (byOperation[t.operation ?? ''] ?? 'correction')),
    maker: rule?.maker ?? 'system',
    subjectId: part && UUID.test(part) ? part.toLowerCase() : null,
  };
}

/**
 * The amount as staff read it: money into the buyer's spendable balance is
 * positive, money out is negative. A win is shown as the charge taken from
 * held money, even though the available balance doesn't change.
 */
export function ledgerDisplayAmount(t: {
  operation: string | null;
  amountKobo: bigint | null;
  availableDeltaKobo: bigint | null;
}): bigint {
  if (t.operation === 'capture') return -(t.amountKobo ?? 0n);
  return t.availableDeltaKobo ?? t.amountKobo ?? 0n;
}

/** "LE-1000123". */
export const ledgerNumber = (seq: number | bigint) => `LE-${seq}`;
/** "W-10021" from the buyer number. */
export const walletNumber = (buyerNumber: string | null) =>
  buyerNumber ? buyerNumber.replace(/^B-/, 'W-') : null;

/** A ledger account in words, as on the entry detail. */
export function ledgerAccountLabel(
  a: { kind: string; code: string },
  buyerName?: string | null,
) {
  const who = buyerName ? `${buyerName} wallet` : 'Buyer wallet';
  if (a.kind === 'available') return `${who}, available (owed to buyer)`;
  if (a.kind === 'held') return `${who}, held for bids (owed to buyer)`;
  const named: Record<string, string> = {
    'system:payments-clearing': 'Paystack settlement (asset)',
    'system:sales-settlement': 'Sales (won items and fees)',
    'system:payout-clearing': 'Bank payouts',
    'system:corrections': 'Corrections',
    'system:storage-settlement': 'Storage fees received',
    'system:storage-suspense': 'Storage payments to check',
  };
  if (named[a.code]) return named[a.code] as string;
  const name = a.code.replace(/^system:/, '').replaceAll('-', ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The widest custom date range one query may cover. */
export const LEDGER_MAX_RANGE_DAYS = 366;
/** Counts stop here so a wide filter never scans millions of rows. */
export const LEDGER_COUNT_CAP = 100_000;

const dayPattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const day = z
  .string()
  .regex(dayPattern, 'Choose a date.')
  .refine(
    (v) => new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v,
    'Choose a date.',
  );
export const ledgerPeriods = [
  'today',
  'yesterday',
  '7d',
  '30d',
  'all',
  'custom',
] as const;
export type LedgerPeriod = (typeof ledgerPeriods)[number];
export const ledgerPeriodLabels: Record<LedgerPeriod, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  all: 'All time',
  custom: 'Custom dates',
};

const kinds = z.preprocess(
  (v) =>
    typeof v === 'string' ? v.split(',').filter(Boolean) : (v ?? undefined),
  z.array(z.enum(ledgerKinds)).max(ledgerKinds.length).optional(),
);
const nairaKobo = z.coerce.number().int().nonnegative().safe();

export const ledgerQuerySchema = z
  .object({
    types: kinds,
    /** Buyer name, buyer or wallet number, entry number, ID or reference. */
    q: z.string().trim().max(160).optional(),
    period: z.enum(ledgerPeriods).default('today'),
    from: day.optional(),
    to: day.optional(),
    minKobo: nairaKobo.optional(),
    maxKobo: nairaKobo.optional(),
    madeBy: z.enum(ledgerMakers).optional(),
    cursor: z.string().max(40).optional(),
    dir: z.enum(['older', 'newer']).default('older'),
  })
  .strict()
  .refine((v) => v.period !== 'custom' || (v.from && v.to), {
    message: 'Choose a start and end date.',
    path: ['from'],
  })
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
  )
  .refine(
    (v) =>
      v.minKobo === undefined ||
      v.maxKobo === undefined ||
      v.minKobo <= v.maxKobo,
    {
      message: 'The smallest amount must be less than the largest.',
      path: ['maxKobo'],
    },
  );
export type LedgerQuery = Omit<
  z.input<typeof ledgerQuerySchema>,
  'types' | 'minKobo' | 'maxKobo'
> & { types?: LedgerKind[]; minKobo?: number; maxKobo?: number };
/** The same filters on one wallet's page, last 30 days by default. */
export const walletEntriesQuerySchema = z
  .object({
    types: kinds,
    period: z.enum(ledgerPeriods).default('30d'),
    from: day.optional(),
    to: day.optional(),
    cursor: z.string().max(40).optional(),
    dir: z.enum(['older', 'newer']).default('older'),
  })
  .strict()
  .refine((v) => v.period !== 'custom' || (v.from && v.to), {
    message: 'Choose a start and end date.',
    path: ['from'],
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'The start date must be on or before the end date.',
    path: ['to'],
  });
export type WalletEntriesQuery = Omit<
  z.input<typeof walletEntriesQuerySchema>,
  'types'
> & { types?: LedgerKind[] };

const kobo = z.number().int().safe();
const iso = z.iso.datetime();

/** Where a reference links in the staff portal. */
export const ledgerLinkSchema = z
  .object({
    kind: z.enum(['invoice', 'lot', 'withdrawal', 'refund', 'payment']),
    id: z.uuid(),
  })
  .strict();
export type LedgerLink = z.infer<typeof ledgerLinkSchema>;

export const ledgerRowSchema = z
  .object({
    id: z.uuid(),
    number: z.string(),
    at: iso,
    kind: z.enum(ledgerKinds),
    madeBy: z
      .object({ kind: z.enum(ledgerMakers), label: z.string() })
      .strict(),
    wallet: z
      .object({
        id: z.uuid(),
        number: z.string().nullable(),
        buyer: z
          .object({ id: z.uuid(), name: z.string(), number: z.string() })
          .strict(),
      })
      .strict()
      .nullable(),
    /** "L-20402" with "max ₦90,000"; "PSK-7Y3A01" with "bank transfer". */
    reference: z
      .object({
        text: z.string(),
        note: z.string().nullable(),
        link: ledgerLinkSchema.nullable(),
      })
      .strict(),
    /** Positive for money in, negative for money out. */
    amountKobo: kobo,
    availableAfterKobo: kobo.nullable(),
    heldAfterKobo: kobo.nullable(),
  })
  .strict();
export type LedgerRow = z.infer<typeof ledgerRowSchema>;

export const ledgerPageSchema = z
  .object({
    items: z.array(ledgerRowSchema).max(50),
    newerCursor: z.string().nullable(),
    olderCursor: z.string().nullable(),
    total: z.object({ count: kobo, capped: z.boolean() }).strict(),
    /** "today", "in the last 7 days", "from 1 Dec to 3 Dec 2026". */
    period: z.string(),
    /** What a search matched, in words, if it was more than plain text. */
    matched: z.string().nullable(),
  })
  .strict();
export type LedgerPage = z.infer<typeof ledgerPageSchema>;

/** The six integrity checks, run every hour. */
export const ledgerCheckKeys = [
  'balances',
  'non_negative',
  'journals',
  'wins_invoiced',
  'duplicates',
  'paystack',
] as const;
export type LedgerCheckKey = (typeof ledgerCheckKeys)[number];
export const ledgerCheckTitles: Record<LedgerCheckKey, string> = {
  balances: 'Every wallet balance equals the sum of its entries',
  non_negative: 'No wallet below zero',
  journals: 'Every entry balances (debits equal credits)',
  wins_invoiced: 'Every win captured has an invoice',
  duplicates: 'Duplicate requests were not applied twice',
  paystack: 'Paystack totals match top-ups',
};
export const ledgerCheckSchema = z
  .object({
    key: z.enum(ledgerCheckKeys),
    ok: z.boolean(),
    title: z.string(),
    detail: z.string(),
    /** Where to look when it fails (or, for Paystack, the day matched). */
    href: z.string().nullable(),
    /** Up to 20 wallets or entries that failed. */
    failed: z.array(z.string()).max(20),
  })
  .strict();
export type LedgerCheck = z.infer<typeof ledgerCheckSchema>;
export const ledgerIntegritySchema = z
  .object({
    ok: z.boolean(),
    at: iso,
    checks: z.array(ledgerCheckSchema).length(ledgerCheckKeys.length),
  })
  .strict();
export type LedgerIntegrity = z.infer<typeof ledgerIntegritySchema>;

export const ledgerSummarySchema = z
  .object({
    float: z
      .object({
        availableKobo: kobo,
        heldKobo: kobo,
        updatedAt: iso.nullable(),
      })
      .strict(),
    wallets: z.object({ withMoney: kobo, total: kobo }).strict(),
    integrity: ledgerIntegritySchema.nullable(),
    canRunChecks: z.boolean(),
    canExport: z.boolean(),
  })
  .strict();
export type LedgerSummary = z.infer<typeof ledgerSummarySchema>;

export const ledgerLineSchema = z
  .object({
    account: z.string(),
    debitKobo: kobo.nonnegative(),
    creditKobo: kobo.nonnegative(),
  })
  .strict();

export const ledgerEntrySchema = z
  .object({
    row: ledgerRowSchema,
    lines: z.array(ledgerLineSchema).max(20),
    totals: z.object({ debitKobo: kobo, creditKobo: kobo }).strict(),
    /** Paystack or bank reference, when there is one. */
    providerRef: z.string().nullable(),
    /** "Kelechi Uba · GTBank ••• 4410" — the bank is always masked. */
    from: z.string().nullable(),
    requestKey: z.string(),
    /** The invoice's split of a win, from the invoice (not ledger accounts). */
    split: z
      .array(z.object({ label: z.string(), amountKobo: kobo }).strict())
      .max(6)
      .nullable(),
    corrects: z
      .object({ id: z.uuid(), number: z.string() })
      .strict()
      .nullable(),
    correctedBy: z
      .array(z.object({ id: z.uuid(), number: z.string() }).strict())
      .max(20),
    correction: z
      .object({ reason: z.string(), approvedBy: z.string() })
      .strict()
      .nullable(),
  })
  .strict();
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

export const walletHoldSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(['bid', 'withdrawal', 'other']),
    lot: z
      .object({ id: z.uuid(), number: z.string(), title: z.string() })
      .strict()
      .nullable(),
    maxKobo: kobo.nullable(),
    standing: z.enum(['leading', 'outbid', 'pending']).nullable(),
    endsAt: iso.nullable(),
    amountKobo: kobo,
  })
  .strict();
export type WalletHold = z.infer<typeof walletHoldSchema>;

export const walletPageSchema = z
  .object({
    id: z.uuid(),
    number: z.string().nullable(),
    buyer: z
      .object({
        id: z.uuid(),
        name: z.string(),
        number: z.string(),
        segment: z.string().nullable(),
      })
      .strict(),
    frozen: z
      .object({ since: iso, by: z.string(), reason: z.string() })
      .strict()
      .nullable(),
    /** "GTBank virtual account 81••• 7731". */
    topupAccount: z.string().nullable(),
    availableKobo: kobo,
    heldKobo: kobo,
    activeBids: kobo,
    toppedUp30d: z.object({ kobo, count: kobo }).strict(),
    check: z.object({ ok: z.boolean(), at: iso }).strict().nullable(),
    holds: z.array(walletHoldSchema).max(100),
    can: z
      .object({
        openBuyer: z.boolean(),
        export: z.boolean(),
        freeze: z.boolean(),
        unfreeze: z.boolean(),
        correct: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type WalletPage = z.infer<typeof walletPageSchema>;

/**
 * Freeze or unfreeze one buyer's wallet (Wallets and ledger part 2,
 * 2026-12-04). The reason is for staff and the audit log; the buyer's email
 * never includes it.
 */
export const WALLET_FREEZE_REASON_MIN = 10;
export const WALLET_FREEZE_REASON_MAX = 500;
export const walletFreezeInputSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(WALLET_FREEZE_REASON_MIN, 'Give a reason of at least 10 characters.')
      .max(WALLET_FREEZE_REASON_MAX, 'Keep the reason under 500 characters.'),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type WalletFreezeInput = z.infer<typeof walletFreezeInputSchema>;
export const walletFreezeResultSchema = z
  .object({ id: z.uuid(), message: z.string() })
  .strict();
export type WalletFreezeResult = z.infer<typeof walletFreezeResultSchema>;

/** Entries export: the current filters, as CSV, made in the background. */
export const LEDGER_EXPORT_MAX_ROWS = 1_000_000;
export const ledgerExportSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(['queued', 'running', 'ready', 'failed']),
    rows: kobo.nullable(),
    error: z.string().nullable(),
    createdAt: iso,
  })
  .strict();
export type LedgerExport = z.infer<typeof ledgerExportSchema>;
