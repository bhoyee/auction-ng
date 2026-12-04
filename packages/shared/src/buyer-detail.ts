import { z } from 'zod';
import { buyerSegments, buyerStatuses } from './buyers-admin';

// Buyer page (owner decisions 2026-12-01): one buyer's figures, records and
// staff notes, with strikes, suspension and a logged phone reveal.

/**
 * Starting strike reasons (owner, 2026-12-01; missed pickups are covered by
 * storage fees). Staff with fees.manage edit the list in Fees and rules
 * (2026-12-02); "other" always stays.
 */
export const strikeReasons = ['abusive_staff', 'fraud', 'other'] as const;
export type StrikeReason = (typeof strikeReasons)[number];
export const strikeReasonLabels: Record<StrikeReason, string> = {
  abusive_staff: 'Abusive to staff',
  fraud: 'Fraud suspicion',
  other: 'Other',
};

/** A suspension with an end date lasts at most a year. */
export const MAX_SUSPENSION_DAYS = 365;

export const buyerDetailTabs = [
  'overview',
  'bids',
  'invoices',
  'wallet',
  'pickups',
  'tickets',
  'strikes',
  'emails',
  'notes',
  'activity',
] as const;
export type BuyerDetailTab = (typeof buyerDetailTabs)[number];
export const buyerDetailTabLabels: Record<BuyerDetailTab, string> = {
  overview: 'Overview',
  bids: 'Bids and wins',
  invoices: 'Invoices',
  wallet: 'Wallet',
  pickups: 'Pickups',
  tickets: 'Tickets',
  strikes: 'Strikes',
  emails: 'Emails',
  notes: 'Notes',
  activity: 'Activity',
};
/** Tabs that list records (everything except Overview). */
export const buyerRecordTabs = buyerDetailTabs.filter(
  (t): t is Exclude<BuyerDetailTab, 'overview'> => t !== 'overview',
);
export type BuyerRecordTab = Exclude<BuyerDetailTab, 'overview'>;
export const buyerRecordTabSchema = z.enum(
  buyerRecordTabs as [BuyerRecordTab, ...BuyerRecordTab[]],
);
export const buyerTabQuerySchema = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

const iso = z.iso.datetime();
const kobo = z.number().int();
const counted = z.number().int().nonnegative();

export const buyerDetailSchema = z
  .object({
    id: z.uuid(),
    buyerNumber: z.string(),
    name: z.string(),
    initials: z.string(),
    status: z.enum(buyerStatuses),
    suspendedUntil: iso.nullable(),
    /** Finance froze the wallet (no new bids, Buy Now or withdrawals). */
    walletFrozen: z.boolean(),
    segment: z.enum(buyerSegments),
    verified: z
      .object({ bvn: z.boolean(), phone: z.boolean(), email: z.boolean() })
      .strict(),
    /** Masked (0803 ••• 4417); the full number needs a logged reveal. */
    phone: z.string().nullable(),
    /** Full address only with buyers.contact, otherwise masked. */
    email: z.string().nullable(),
    emailStatus: z.enum(['ok', 'bounced', 'complained']),
    newsAndOffers: z.boolean(),
    /** Masked as *******1234. */
    bvn: z.string().nullable(),
    topUpAccount: z
      .object({ bank: z.string(), number: z.string() })
      .strict()
      .nullable(),
    usualHub: z.string().nullable(),
    device: z.string().nullable(),
    joinedAt: iso,
    lastActiveAt: iso.nullable(),
    /** For expectedUpdatedAt on strike, suspend and reactivate. */
    updatedAt: iso,
    activeStrikes: counted,
    cards: z
      .object({
        walletAvailableKobo: kobo.nullable(),
        walletHeldKobo: kobo.nullable(),
        lotsWon: counted,
        lotsBidOn: counted,
        totalSpentKobo: kobo,
        firstWinAt: iso.nullable(),
        averageWinKobo: kobo.nullable(),
        pickupsDue: counted,
        pickupsOnTime: counted,
      })
      .strict(),
    counts: z
      .object({
        bids: counted,
        invoices: counted,
        pickups: counted,
        tickets: counted,
        strikes: counted,
        emails: counted,
        notes: counted,
      })
      .strict(),
    statsUpdatedAt: iso.nullable(),
  })
  .strict();
export type BuyerDetail = z.infer<typeof buyerDetailSchema>;

export const buyerSpendSchema = z
  .object({
    months: z
      .array(
        z
          .object({ month: z.string().regex(/^\d{4}-\d{2}$/), totalKobo: kobo })
          .strict(),
      )
      .length(6),
  })
  .strict();
export type BuyerSpend = z.infer<typeof buyerSpendSchema>;

export const buyerBidRowSchema = z
  .object({
    lotId: z.uuid(),
    lotNumber: z.string(),
    title: z.string(),
    bids: counted,
    topBidKobo: kobo,
    lastBidAt: iso,
    result: z.enum(['open', 'won', 'lost']),
    hammerKobo: kobo.nullable(),
  })
  .strict();
export const buyerInvoiceRowSchema = z
  .object({
    id: z.uuid(),
    number: z.string(),
    lots: counted,
    totalKobo: kobo,
    status: z.string(),
    pickup: z.string().nullable(),
    createdAt: iso,
  })
  .strict();
export const buyerWalletRowSchema = z
  .object({
    id: z.uuid(),
    createdAt: iso,
    type: z.string(),
    reference: z.string(),
    availableKobo: kobo,
    heldKobo: kobo,
  })
  .strict();
export const buyerPickupRowSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid(),
    invoiceNumber: z.string(),
    type: z.string(),
    hub: z.string(),
    status: z.string(),
    slotAt: iso.nullable(),
    collectedAt: iso.nullable(),
    createdAt: iso,
  })
  .strict();
export const buyerTicketRowSchema = z
  .object({
    id: z.uuid(),
    number: z.string(),
    topic: z.string(),
    subject: z.string(),
    status: z.string(),
    assignee: z.string().nullable(),
    updatedAt: iso,
  })
  .strict();
export const strikeReasonCodeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,23}$/);
export const strikeReasonSchema = z
  .object({
    code: strikeReasonCodeSchema,
    label: z.string(),
    archived: z.boolean(),
  })
  .strict();
export type StrikeReasonOption = z.infer<typeof strikeReasonSchema>;
export const strikeReasonListSchema = z
  .object({ items: z.array(strikeReasonSchema).max(100) })
  .strict();
export const strikeReasonSaveSchema = z
  .object({
    idempotencyKey: z.uuid(),
    /** Omit to add a new reason. */
    code: strikeReasonCodeSchema.optional(),
    label: z.string().trim().min(2).max(60),
  })
  .strict();
export type StrikeReasonSave = z.input<typeof strikeReasonSaveSchema>;
export const strikeReasonArchiveSchema = z
  .object({ idempotencyKey: z.uuid(), code: strikeReasonCodeSchema })
  .strict();

export const buyerStrikeRowSchema = z
  .object({
    id: z.uuid(),
    reason: strikeReasonCodeSchema.nullable(),
    reasonLabel: z.string().nullable(),
    note: z.string(),
    issuedBy: z.string().nullable(),
    createdAt: iso,
    revokedAt: iso.nullable(),
  })
  .strict();
export const buyerEmailRowSchema = z
  .object({
    id: z.uuid(),
    createdAt: iso,
    subject: z.string(),
    kind: z.enum(['service', 'news']),
    sentBy: z.string().nullable(),
    status: z.string(),
    isTest: z.boolean(),
  })
  .strict();
export const buyerNoteRowSchema = z
  .object({
    id: z.uuid(),
    body: z.string(),
    author: z.string(),
    mentions: z.array(z.string()),
    createdAt: iso,
  })
  .strict();
export const buyerActivityRowSchema = z
  .object({
    id: z.uuid(),
    createdAt: iso,
    action: z.string(),
    label: z.string(),
    actor: z.string().nullable(),
  })
  .strict();

const page = <T extends z.ZodType>(row: T) =>
  z.object({ items: z.array(row), nextCursor: z.string().nullable() }).strict();
export const buyerTabPageSchemas = {
  bids: page(buyerBidRowSchema),
  invoices: page(buyerInvoiceRowSchema),
  wallet: page(buyerWalletRowSchema),
  pickups: page(buyerPickupRowSchema),
  tickets: page(buyerTicketRowSchema),
  strikes: page(buyerStrikeRowSchema),
  emails: page(buyerEmailRowSchema),
  notes: page(buyerNoteRowSchema),
  activity: page(buyerActivityRowSchema),
} as const satisfies Record<BuyerRecordTab, z.ZodType>;
export type BuyerTabPage<T extends BuyerRecordTab> = z.infer<
  (typeof buyerTabPageSchemas)[T]
>;
export type BuyerTabRow<T extends BuyerRecordTab> =
  BuyerTabPage<T>['items'][number];

export const buyerNoteInputSchema = z
  .object({
    idempotencyKey: z.uuid(),
    body: z.string().trim().min(1).max(2000),
    mentions: z.array(z.uuid()).max(10).default([]),
  })
  .strict();
export type BuyerNoteInput = z.input<typeof buyerNoteInputSchema>;

export const buyerPhoneRevealSchema = z
  .object({ phone: z.string().nullable() })
  .strict();
export const buyerMentionStaffSchema = z
  .object({
    items: z.array(z.object({ id: z.uuid(), name: z.string() }).strict()),
  })
  .strict();

/** Plain words for the Activity tab; unknown actions fall back to the code. */
export const buyerActivityLabels: Record<string, string> = {
  'staff.buyer_strike': 'Strike added',
  'staff.buyer_suspend': 'Account suspended',
  'staff.buyer_activate': 'Account reactivated',
  'staff.risk_strike_revoked': 'Strike revoked',
  'staff.risk_account_action': 'Fraud and risk action',
  'buyer.phone_revealed': 'Phone number revealed',
  'buyer.note_added': 'Note added',
  'buyer.reactivated_on_date': 'Suspension ended on its date',
  'buyer.suspension_date_cleared':
    'Suspension date passed; still suspended (strikes or a risk rule)',
  'buyer.password_changed': 'Changed their password',
  'profile.update': 'Updated their profile',
  'security.purchase_unlocked': 'Confirmed a payment step',
  'security.recovery_code_used': 'Used a recovery code',
  'security.authenticator_enable': 'Turned on authenticator',
  'security.authenticator_disable': 'Turned off authenticator',
};

/** BVN shown as *******1234 (AGENTS.md §5.9). */
export function maskBvn(bvn: string | null | undefined) {
  if (!bvn) return null;
  const digits = bvn.replace(/\D/g, '');
  return digits.length >= 4 ? '*******' + digits.slice(-4) : null;
}
/** Account number shown as 81•••2275. */
export function maskAccountNumber(value: string | null | undefined) {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return digits.slice(0, 2) + '•••' + digits.slice(-4);
}
/** Email shown as chiamaka.o@•••.com. */
export function maskEmail(value: string | null | undefined) {
  if (!value) return null;
  const at = value.lastIndexOf('@');
  if (at < 1) return null;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return value.slice(0, at) + '@•••' + (dot > 0 ? domain.slice(dot) : '');
}
