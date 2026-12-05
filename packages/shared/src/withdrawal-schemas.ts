import { z } from 'zod';
import { twoFactorProofSchema } from './two-factor-schemas';
import { koboSchema } from './kobo-schema';
export const withdrawalIdSchema = z.uuid();
export const withdrawalProcessReportSchema = z
  .object({
    checked: z.number().int().min(0).max(10),
    failed: z.number().int().min(0).max(10),
  })
  .strict();
export const withdrawalStatusSchema = z.enum([
  'draft',
  'review',
  'queued',
  'processing',
  'pending',
  'success',
  'failed',
  'reversed',
  'rejected',
  'cancelled',
]);
// "id_requested" (finance asked for ID, 2026-12-04) is a pause inside
// review. Buyers are shown it as review; their apps don't know the word.
export const canCancelWithdrawal = (status: string) =>
  status === 'draft' || status === 'review' || status === 'id_requested';
/** Statuses where money is held or on its way to the bank. */
export const WITHDRAWAL_IN_FLIGHT = [
  'review',
  'id_requested',
  'queued',
  'processing',
  'pending',
] as const;
/** Wrong codes allowed on one withdrawal before it must be started again. */
export const WITHDRAWAL_CODE_ATTEMPTS = 5;
/**
 * One withdrawal in progress at a time (owner, 2026-12-03): a draft that can
 * still be confirmed, or one held, under review or being sent.
 */
export function isUnfinishedWithdrawal(
  row: { status: string; expiresAt: Date | string; attempts: number },
  now = new Date(),
) {
  if (row.status === 'draft')
    return (
      new Date(row.expiresAt).getTime() > now.getTime() &&
      row.attempts < WITHDRAWAL_CODE_ATTEMPTS
    );
  return (WITHDRAWAL_IN_FLIGHT as readonly string[]).includes(row.status);
}
export const WITHDRAWAL_IN_PROGRESS = 'WITHDRAWAL_IN_PROGRESS';
export const withdrawalInProgressMessage =
  'You already have a withdrawal in progress. Finish or cancel it before starting another.';
// One BVN and one bank account per buyer (owner, 2026-12-03). A refused
// attempt is not penalised or flagged: trying is not an offence.
export const BVN_ALREADY_LINKED = 'BVN_ALREADY_LINKED';
export const BANK_ACCOUNT_ALREADY_LINKED = 'BANK_ACCOUNT_ALREADY_LINKED';
// Staff approving a withdrawal for a held or suspended buyer.
export const WITHDRAWAL_ACCOUNT_HELD = 'WITHDRAWAL_ACCOUNT_HELD';
export const WITHDRAWAL_BUYER_SUSPENDED = 'WITHDRAWAL_BUYER_SUSPENDED';
/** 409 codes whose fixed, safe message is shown as-is. */
export const withdrawalConflictMessages = {
  [WITHDRAWAL_IN_PROGRESS]: withdrawalInProgressMessage,
  [BVN_ALREADY_LINKED]:
    'This BVN is already linked to another GiddyDeal account. Contact support.',
  [BANK_ACCOUNT_ALREADY_LINKED]:
    'This bank account is already linked to another GiddyDeal account. Contact support.',
  [WITHDRAWAL_ACCOUNT_HELD]:
    'Withdrawals are on hold for this account. Release the hold in Fraud and risk before approving, or reject it to return the money to their wallet.',
  [WITHDRAWAL_BUYER_SUSPENDED]:
    'This buyer is suspended. Reject the withdrawal to return the money to their wallet, or reactivate the account first.',
} as const;
export type WithdrawalConflictCode = keyof typeof withdrawalConflictMessages;
export function withdrawalConflictCode(
  code: unknown,
): WithdrawalConflictCode | undefined {
  return typeof code === 'string' &&
    Object.prototype.hasOwnProperty.call(withdrawalConflictMessages, code)
    ? (code as WithdrawalConflictCode)
    : undefined;
}
export const withdrawalBankInputSchema = z
  .object({
    bankCode: z.string().regex(/^\d{2,9}$/),
    accountNumber: z.string().regex(/^\d{10}$/),
    bvn: z.string().regex(/^\d{11}$/),
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().min(1).max(60),
    consent: z.literal(true),
  })
  .strict();
export const withdrawalBankSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(['pending', 'verified', 'rejected']),
    bankName: z.string(),
    accountName: z.string(),
    accountLast4: z.string().regex(/^\d{4}$/),
  })
  .strict();
export const withdrawalQuoteInputSchema = z
  .object({ amountKobo: koboSchema })
  .strict();
export const withdrawalQuoteSchema = z
  .object({
    amountKobo: koboSchema,
    feeKobo: koboSchema,
    levyKobo: koboSchema,
    totalKobo: koboSchema,
  })
  .strict();
export const withdrawalStartSchema = z
  .object({
    bankId: z.uuid(),
    amountKobo: koboSchema,
    acceptedTotalKobo: koboSchema,
    password: z.string().min(1).max(128),
    idempotencyKey: z.uuid(),
  })
  .strict();
export const withdrawalConfirmSchema = z
  .object({
    id: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
    factor: twoFactorProofSchema.optional(),
  })
  .strict();
export const withdrawalSchema = withdrawalQuoteSchema
  .extend({
    id: z.uuid(),
    status: withdrawalStatusSchema,
    processingIssue: z.enum(['provider_account']).nullable().default(null),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    reviewRequired: z.boolean(),
    settledFeeKobo: koboSchema.nullable(),
    returnedKobo: koboSchema.nullable(),
  })
  .strict();
export const withdrawalOverviewSchema = z
  .object({
    enabled: z.boolean(),
    automaticAvailableKobo: koboSchema,
    reviewAvailableKobo: koboSchema,
    minimumKobo: koboSchema,
    dailyLimitKobo: koboSchema,
    bank: withdrawalBankSchema.nullable(),
    bankChange: z
      .object({ id: z.uuid(), status: z.enum(['draft', 'verifying']) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
/**
 * What the buyer must do about a withdrawal (2026-12-05): finance asked for
 * ID and hasn't recorded it yet. A separate endpoint, so installed mobile
 * apps that parse the withdrawal schemas strictly are unaffected.
 */
export const withdrawalAttentionSchema = z
  .object({
    idRequest: z
      .object({
        reference: z.string().min(1).max(160),
        amountKobo: koboSchema,
        requestedAt: z.iso.datetime(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type WithdrawalAttention = z.infer<typeof withdrawalAttentionSchema>;
export const withdrawalPageSchema = z
  .object({
    items: z.array(withdrawalSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const withdrawalReviewSchema = z
  .object({ approve: z.boolean(), reason: z.string().trim().min(5).max(300) })
  .strict();

export type WithdrawalBankInput = z.input<typeof withdrawalBankInputSchema>;
export const bankChangeStartSchema = z
  .object({
    bankCode: z.string().regex(/^\d{2,9}$/),
    accountNumber: z.string().regex(/^\d{10}$/),
    password: z.string().min(1).max(128),
    consent: z.literal(true),
    idempotencyKey: z.uuid(),
  })
  .strict();
export const bankChangeSchema = z
  .object({
    id: z.uuid(),
    status: z.enum(['draft', 'verifying', 'complete', 'rejected', 'expired']),
    expiresAt: z.iso.datetime(),
    emailSent: z.boolean(),
    accountName: z.string(),
    bankName: z.string(),
    accountLast4: z.string().regex(/^\d{4}$/),
  })
  .strict();
export type BankChangeStartInput = z.input<typeof bankChangeStartSchema>;
export type WithdrawalStartInput = z.input<typeof withdrawalStartSchema>;
export type WithdrawalConfirmInput = z.input<typeof withdrawalConfirmSchema>;
export type WithdrawalReviewInput = z.input<typeof withdrawalReviewSchema>;
