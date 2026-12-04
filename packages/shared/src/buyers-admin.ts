import { z } from 'zod';
import { koboSchema } from './kobo-schema';

// Buyers list (owner decisions 2026-12-01).

export const buyerSegments = ['reseller', 'regular', 'new'] as const;
export type BuyerSegment = (typeof buyerSegments)[number];
export const buyerSegmentLabels: Record<BuyerSegment, string> = {
  reseller: 'Reseller',
  regular: 'Regular',
  new: 'New',
};
export const BUYER_SEGMENT_DAYS = 30;
export const DEFAULT_RESELLER_WINS = 10;

/**
 * Reseller: at least `resellerWins` wins in the last 30 days (a setting).
 * New: joined in the last 30 days. Regular: everyone else.
 */
export function buyerSegment(input: {
  joinedAt: Date;
  wins30d: number;
  now: Date;
  resellerWins?: number;
}): BuyerSegment {
  if (input.wins30d >= (input.resellerWins ?? DEFAULT_RESELLER_WINS))
    return 'reseller';
  return input.now.getTime() - input.joinedAt.getTime() <
    BUYER_SEGMENT_DAYS * 86_400_000
    ? 'new'
    : 'regular';
}

export const buyerTabs = [
  'all',
  'active',
  'resellers',
  'new',
  'not_verified',
  'flagged',
  'suspended',
] as const;
export type BuyerTab = (typeof buyerTabs)[number];
export const buyerTabLabels: Record<BuyerTab, string> = {
  all: 'All',
  active: 'Active (30 days)',
  resellers: 'Resellers',
  new: 'New this month',
  not_verified: 'Not verified',
  flagged: 'Flagged',
  suspended: 'Suspended',
};

export const buyerSorts = ['spent', 'won', 'active', 'joined'] as const;
export type BuyerSort = (typeof buyerSorts)[number];

/** Total spent filter bands, in kobo. */
export const buyerSpentBands = {
  none: [0, 0],
  under_50k: [1, 5_000_000 - 1],
  '50k_500k': [5_000_000, 50_000_000 - 1],
  '500k_5m': [50_000_000, 500_000_000 - 1],
  over_5m: [500_000_000, Number.MAX_SAFE_INTEGER],
} as const satisfies Record<string, readonly [number, number]>;
export type BuyerSpentBand = keyof typeof buyerSpentBands;
export const buyerSpentBandLabels: Record<BuyerSpentBand, string> = {
  none: 'Nothing yet',
  under_50k: 'Under ₦50,000',
  '50k_500k': '₦50,000 – ₦499,999',
  '500k_5m': '₦500,000 – ₦4.99m',
  over_5m: '₦5m and above',
};

export const buyerListColumns = [
  'segment',
  'verified',
  'wallet',
  'won',
  'spent',
  'strikes',
  'active',
  'joined',
  'status',
] as const;
export type BuyerListColumn = (typeof buyerListColumns)[number];
export const buyerListColumnLabels: Record<BuyerListColumn, string> = {
  segment: 'Segment',
  verified: 'Verified',
  wallet: 'Wallet',
  won: 'Lots won',
  spent: 'Total spent',
  strikes: 'Strikes',
  active: 'Last active',
  joined: 'Joined',
  status: 'Status',
};

export const buyerListQuerySchema = z
  .object({
    tab: z.enum(buyerTabs).default('all'),
    q: z.string().trim().max(120).optional(),
    locationId: z.uuid().optional(),
    spent: z.enum(Object.keys(buyerSpentBands) as [BuyerSpentBand]).optional(),
    strikes: z.coerce.number().int().min(0).max(3).optional(),
    sort: z.enum(buyerSorts).default('spent'),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict();
export type BuyerListQuery = z.input<typeof buyerListQuerySchema>;
export type BuyerListFilters = z.output<typeof buyerListQuerySchema>;

export const buyerVerifications = [
  'bvn',
  'phone',
  'email',
  'unverified',
] as const;
export type BuyerVerification = (typeof buyerVerifications)[number];
export const buyerVerificationLabels: Record<BuyerVerification, string> = {
  bvn: 'BVN ✓',
  phone: 'Phone only',
  email: 'Email only',
  unverified: 'Email not verified',
};
export const buyerStatuses = ['active', 'flagged', 'suspended'] as const;
export type BuyerStatus = (typeof buyerStatuses)[number];

export const buyerRowSchema = z
  .object({
    id: z.uuid(),
    buyerNumber: z.string(),
    name: z.string(),
    initials: z.string(),
    /** Masked unless the viewer has buyers.contact: 0803 ••• 4417. */
    phone: z.string().nullable(),
    hub: z.string().nullable(),
    segment: z.enum(buyerSegments),
    verified: z.enum(buyerVerifications),
    walletKobo: koboSchema.nullable(),
    lotsWon: z.number().int().nonnegative(),
    totalSpentKobo: koboSchema,
    activeStrikes: z.number().int().nonnegative(),
    lastActiveAt: z.iso.datetime().nullable(),
    joinedAt: z.iso.datetime(),
    status: z.enum(buyerStatuses),
    /** Finance froze the wallet (Wallets and ledger part 2). */
    walletFrozen: z.boolean(),
    emailReachable: z.boolean(),
  })
  .strict();
export type BuyerRow = z.infer<typeof buyerRowSchema>;

export const buyerTabCountsSchema = z
  .object(
    Object.fromEntries(
      buyerTabs.map((t) => [t, z.number().int().nonnegative()]),
    ) as Record<BuyerTab, z.ZodNumber>,
  )
  .strict();

export const buyerListPageSchema = z
  .object({
    items: z.array(buyerRowSchema).max(50),
    counts: buyerTabCountsSchema,
    nextCursor: z.string().nullable(),
    /** False while the first figures are still being worked out. */
    statsReady: z.boolean(),
  })
  .strict();
export type BuyerListPage = z.infer<typeof buyerListPageSchema>;

export const buyerOverviewSchema = z
  .object({
    registered: z.number().int().nonnegative(),
    newThisMonth: z.number().int().nonnegative(),
    activeBidders30d: z.number().int().nonnegative(),
    resellers: z.number().int().nonnegative(),
    resellerWins: z.number().int().positive(),
    /** Winners in the last 30 days who had won before, as a whole percent. */
    repeatPercent: z.number().int().min(0).max(100).nullable(),
    suspended: z.number().int().nonnegative(),
  })
  .strict();
export type BuyerOverview = z.infer<typeof buyerOverviewSchema>;

export const buyerExportSchema = z
  .object({ filename: z.string(), csv: z.string(), rows: z.number().int() })
  .strict();

export const buyerPreferencesSchema = z
  .object({
    hidden: z.array(z.enum(buyerListColumns)).max(buyerListColumns.length),
  })
  .strict();
export type BuyerPreferences = z.infer<typeof buyerPreferencesSchema>;

/** "B-10021" from the stored number. */
export function formatBuyerNumber(value: number | bigint | null | undefined) {
  return value === null || value === undefined ? '' : `B-${value}`;
}
/** "B-10021", "b10021" or "10021" → 10021. */
export function parseBuyerNumber(value: string) {
  const match = /^\s*(?:b-?)?(\d{4,12})\s*$/i.exec(value);
  return match ? Number(match[1]) : undefined;
}
export function buyerInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '';
  return (first + last).toUpperCase() || '?';
}
/** "+2348034417" style numbers → "0803 ••• 4417". */
export function maskBuyerPhone(e164: string | null | undefined) {
  if (!e164) return null;
  const local = e164.startsWith('+234') ? '0' + e164.slice(4) : e164;
  return local.length >= 8
    ? `${local.slice(0, 4)} ••• ${local.slice(-4)}`
    : '•••';
}
