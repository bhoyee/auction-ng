import { z } from 'zod';
import { koboSchema } from './kobo-schema';

// Finance part 2 (owner, 2026-12-02): company expenses with monthly budgets
// per category. Kept apart from the wallet ledger. Large expenses need one
// approval by someone with expenses.approve, never the person who recorded
// them.

export const EXPENSE_PAGE_SIZE = 50;
/** ₦1 billion: a safety cap, far above any single company expense. */
export const EXPENSE_MAX_KOBO = 100_000_000_000;
export const EXPENSE_RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
export const EXPENSE_MAX_CATEGORIES = 50;

export const expenseReceiptTypes = {
  'application/pdf': 'PDF',
  'image/jpeg': 'Photo',
  'image/png': 'Photo',
  'image/webp': 'Photo',
} as const;
export type ExpenseReceiptType = keyof typeof expenseReceiptTypes;

/** The receipt's real type from its first bytes; null when not allowed. */
export function sniffExpenseReceipt(
  bytes: Uint8Array,
): ExpenseReceiptType | null {
  const starts = (at: number, ...values: number[]) =>
    values.every((v, i) => bytes[at + i] === v);
  if (starts(0, 0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (starts(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return 'image/png';
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50))
    return 'image/webp';
  return null;
}

export const expensePaidFrom = [
  'bank_transfer',
  'cash',
  'company_card',
  'other',
] as const;
export type ExpensePaidFrom = (typeof expensePaidFrom)[number];
export const expensePaidFromLabels: Record<ExpensePaidFrom, string> = {
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  company_card: 'Company card',
  other: 'Other',
};

export const expenseStatuses = [
  'recorded',
  'pending',
  'rejected',
  'voided',
] as const;
export type ExpenseStatus = (typeof expenseStatuses)[number];
export const expenseStatusLabels: Record<ExpenseStatus, string> = {
  recorded: 'Recorded',
  pending: 'Waiting for approval',
  rejected: 'Rejected',
  voided: 'Voided',
};

/** Over this amount an expense waits for approval (strictly greater). */
export const expenseNeedsApproval = (
  amountKobo: number,
  approvalOverKobo: number,
) => amountKobo > approvalOverKobo;
/** Over this amount a receipt must be attached (strictly greater). */
export const expenseNeedsReceipt = (
  amountKobo: number,
  receiptOverKobo: number,
) => amountKobo > receiptOverKobo;

// Stock bought to sell is not an expense: it belongs in Inventory batches,
// where its cost is matched to the lots it becomes.
const stockWords =
  /\b(pallets?|batch(es)?|returns? stock|overstock|stock purchase|bought stock|liquidation stock|truckload)\b/i;
export const looksLikeStock = (...texts: (string | null | undefined)[]) =>
  texts.some((t) => !!t && stockWords.test(t));

/** Today's date in Lagos (UTC+1, no daylight saving), as YYYY-MM-DD. */
export const lagosToday = (now = new Date()) =>
  new Date(now.getTime() + 3_600_000).toISOString().slice(0, 10);
/** YYYY-MM for a YYYY-MM-DD date. */
export const expenseMonthOf = (date: string) => date.slice(0, 7);
/** The month before a YYYY-MM month. */
export function previousExpenseMonth(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

const text = (max: number) => z.string().trim().max(max);
const key = { idempotencyKey: z.uuid() };
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.');
const amount = z
  .number()
  .refine((v) => Number.isSafeInteger(v) && v > 0, 'Enter an amount above ₦0.')
  .refine((v) => v <= EXPENSE_MAX_KOBO, 'Enter an amount up to ₦1 billion.');
const budgetAmount = z
  .number()
  .refine((v) => Number.isSafeInteger(v) && v >= 0, 'Enter ₦0 or more.')
  .refine((v) => v <= EXPENSE_MAX_KOBO, 'Enter up to ₦1 billion.');

export const expenseListQuerySchema = z
  .object({
    month: month.optional(),
    categoryId: z.uuid().optional(),
    status: z.enum(expenseStatuses).optional(),
    search: text(100).optional(),
    cursor: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(EXPENSE_PAGE_SIZE).default(50),
  })
  .strict();
export type ExpenseListFilters = z.output<typeof expenseListQuerySchema>;

export const expenseRowSchema = z
  .object({
    id: z.uuid(),
    amountKobo: koboSchema,
    expenseDate: z.iso.date(),
    categoryId: z.uuid(),
    categoryName: z.string(),
    locationName: z.string().nullable(),
    vendor: z.string(),
    description: z.string(),
    paidFrom: z.enum(expensePaidFrom),
    status: z.enum(expenseStatuses),
    neededApproval: z.boolean(),
    hasReceipt: z.boolean(),
    recordedBy: z.string(),
    recordedByMe: z.boolean(),
    recordedAt: z.iso.datetime(),
  })
  .strict();
export type ExpenseRow = z.infer<typeof expenseRowSchema>;

export const expensePageSchema = z
  .object({
    items: z.array(expenseRowSchema).max(EXPENSE_PAGE_SIZE),
    nextCursor: z.string().nullable(),
    pendingCount: z.number().int().nonnegative(),
    canRecord: z.boolean(),
    canApprove: z.boolean(),
    canBudget: z.boolean(),
  })
  .strict();
export type ExpensePage = z.infer<typeof expensePageSchema>;

export const expenseDetailSchema = expenseRowSchema
  .extend({
    receipt: z
      .object({
        name: z.string(),
        contentType: z.enum(
          Object.keys(expenseReceiptTypes) as [ExpenseReceiptType],
        ),
        bytes: z.number().int().positive(),
      })
      .strict()
      .nullable(),
    decidedBy: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    decisionNote: z.string().nullable(),
    voidedBy: z.string().nullable(),
    voidedAt: z.iso.datetime().nullable(),
    voidReason: z.string().nullable(),
    canDecide: z.boolean(),
    canVoid: z.boolean(),
    /** Why this person can't decide, in plain words; null when they can. */
    waiting: z.string().nullable(),
  })
  .strict();
export type ExpenseDetail = z.infer<typeof expenseDetailSchema>;

export const expenseRecordSchema = z
  .object({
    ...key,
    amountKobo: amount,
    expenseDate: z.iso.date('Choose the date it was paid.'),
    categoryId: z.uuid('Choose a category.'),
    locationId: z.uuid().nullable(),
    vendor: text(120).min(2, 'Enter who was paid.'),
    description: text(300).min(3, 'Say what it was for.'),
    paidFrom: z.enum(expensePaidFrom, 'Choose how it was paid.'),
    receipt: z
      .object({
        name: text(120).min(1),
        /** Base64 file content. */
        content: z
          .string()
          .min(1)
          .max(Math.ceil((EXPENSE_RECEIPT_MAX_BYTES * 4) / 3) + 8),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ExpenseRecordInput = z.input<typeof expenseRecordSchema>;

export const expenseDecisionSchema = z
  .object({
    ...key,
    id: z.uuid(),
    approve: z.boolean(),
    note: text(500),
  })
  .strict()
  .refine((v) => v.approve || v.note.length >= 3, {
    path: ['note'],
    message: 'Say why it was rejected.',
  });
export const expenseVoidSchema = z
  .object({
    ...key,
    id: z.uuid(),
    reason: text(500).min(3, 'Say why it is being voided.'),
  })
  .strict();

export const expenseResultSchema = z
  .object({ id: z.uuid(), message: z.string() })
  .strict();
export type ExpenseResult = z.infer<typeof expenseResultSchema>;

export const expenseOptionsSchema = z
  .object({
    categories: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .max(EXPENSE_MAX_CATEGORIES),
    locations: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .max(200),
    approvalOverKobo: koboSchema,
    receiptOverKobo: koboSchema,
    /** Names of people who could approve this person's large expenses. */
    approvers: z.array(z.string()).max(5),
    approverCount: z.number().int().nonnegative(),
    today: z.iso.date(),
  })
  .strict();
export type ExpenseOptions = z.infer<typeof expenseOptionsSchema>;

export const expenseBudgetQuerySchema = z
  .object({ month: month.optional() })
  .strict();
export const expenseBudgetSummarySchema = z
  .object({
    month,
    categories: z
      .array(
        z
          .object({
            id: z.uuid(),
            name: z.string(),
            active: z.boolean(),
            revision: z.number().int().positive(),
            /** Null: no budget set for this month. */
            budgetKobo: koboSchema.nullable(),
            spentKobo: koboSchema,
            pendingKobo: koboSchema,
          })
          .strict(),
      )
      .max(EXPENSE_MAX_CATEGORIES),
    budgetKobo: koboSchema,
    spentKobo: koboSchema,
    canBudget: z.boolean(),
  })
  .strict();
export type ExpenseBudgetSummary = z.infer<typeof expenseBudgetSummarySchema>;

export const expenseBudgetSetSchema = z
  .object({
    ...key,
    month,
    budgets: z
      .array(
        z
          .object({
            categoryId: z.uuid(),
            /** Null clears the budget for the month. */
            amountKobo: budgetAmount.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(EXPENSE_MAX_CATEGORIES),
  })
  .strict();
export const expenseBudgetCopySchema = z.object({ ...key, month }).strict();
export const expenseCategorySaveSchema = z
  .object({
    ...key,
    /** Absent: a new category. */
    id: z.uuid().optional(),
    revision: z.number().int().positive().optional(),
    name: text(60).min(2, 'Enter a category name.'),
    active: z.boolean(),
  })
  .strict();

export const expenseSettingsSchema = z
  .object({
    approvalOverKobo: koboSchema,
    receiptOverKobo: koboSchema,
    revision: z.number().int().positive(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().nullable(),
    canEdit: z.boolean(),
  })
  .strict();
export type ExpenseSettings = z.infer<typeof expenseSettingsSchema>;
export const expenseSettingsSaveSchema = z
  .object({
    ...key,
    approvalOverKobo: budgetAmount,
    receiptOverKobo: budgetAmount,
    revision: z.number().int().positive(),
    reason: text(300).min(3, 'Say why the rule is changing.'),
  })
  .strict();
