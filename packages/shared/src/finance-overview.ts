import { z } from 'zod';

// Finance overview (Finance part 3). Periods are whole Lagos months; money is
// integer kobo and can be negative only for profit lines.

export const financePeriods = [
  'this-month',
  'last-month',
  'this-quarter',
  'this-year',
  'custom',
] as const;
export type FinancePeriod = (typeof financePeriods)[number];
export const financePeriodLabels: Record<FinancePeriod, string> = {
  'this-month': 'This month',
  'last-month': 'Last month',
  'this-quarter': 'This quarter',
  'this-year': 'This year',
  custom: 'Custom',
};
/** The longest range one request covers. */
export const FINANCE_MAX_MONTHS = 36;
/** Months shown on the revenue chart. */
export const FINANCE_CHART_MONTHS = 12;

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthIndex = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return y * 12 + m - 1;
};
const monthOf = (index: number) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
/** Shift a YYYY-MM month by whole months. */
export const shiftMonth = (month: string, by: number) =>
  monthOf(monthIndex(month) + by);
/** Months from `from` to `to`, inclusive. */
export const monthsBetween = (from: string, to: string) =>
  monthIndex(to) - monthIndex(from) + 1;
/** The current Lagos month as YYYY-MM. */
export const lagosMonth = (now = new Date()) =>
  new Date(now.getTime() + 3_600_000).toISOString().slice(0, 7);

/** The month range a preset covers, in Lagos time. */
export function financeRange(
  period: Exclude<FinancePeriod, 'custom'>,
  now = new Date(),
) {
  const month = lagosMonth(now);
  const index = monthIndex(month);
  if (period === 'this-month') return { from: month, to: month };
  if (period === 'last-month') {
    const last = shiftMonth(month, -1);
    return { from: last, to: last };
  }
  if (period === 'this-quarter')
    return { from: monthOf(index - (index % 3)), to: month };
  return { from: month.slice(0, 4) + '-01', to: month };
}
/** The equal-length range just before. */
export function previousFinanceRange(from: string, to: string) {
  const length = monthsBetween(from, to);
  return { from: shiftMonth(from, -length), to: shiftMonth(from, -1) };
}

export const financeOverviewQuerySchema = z
  .object({
    from: z.string().regex(monthPattern, 'Choose a start month.'),
    to: z.string().regex(monthPattern, 'Choose an end month.'),
  })
  .strict()
  .refine((v) => v.from <= v.to, {
    message: 'The start month must be before the end month.',
    path: ['to'],
  })
  .refine((v) => monthsBetween(v.from, v.to) <= FINANCE_MAX_MONTHS, {
    message: `Choose ${FINANCE_MAX_MONTHS} months or fewer.`,
    path: ['from'],
  });
export type FinanceOverviewQuery = z.infer<typeof financeOverviewQuerySchema>;

/** One month of the finance read model, in kobo. */
export type FinanceMonthTotals = {
  auctionHammer: bigint;
  fixedPriceSales: bigint;
  premium: bigint;
  lotFees: bigint;
  storageFees: bigint;
  feeRefunds: bigint;
  itemRefunds: bigint;
  stockCost: bigint;
  lotsSold: bigint;
  lotsWithoutCost: bigint;
  topups: bigint;
  paidItems: bigint;
  withdrawn: bigint;
  walletRefunds: bigint;
  cancellationFees: bigint;
};
export const emptyFinanceMonth = (): FinanceMonthTotals => ({
  auctionHammer: 0n,
  fixedPriceSales: 0n,
  premium: 0n,
  lotFees: 0n,
  storageFees: 0n,
  feeRefunds: 0n,
  itemRefunds: 0n,
  stockCost: 0n,
  lotsSold: 0n,
  lotsWithoutCost: 0n,
  topups: 0n,
  paidItems: 0n,
  withdrawn: 0n,
  walletRefunds: 0n,
  cancellationFees: 0n,
});
export function addFinanceMonths(rows: FinanceMonthTotals[]) {
  const total = emptyFinanceMonth();
  for (const row of rows)
    for (const key of Object.keys(total) as (keyof FinanceMonthTotals)[])
      total[key] += row[key];
  return total;
}

/**
 * The simple P&L. Net revenue matches the home Overview: fees we keep,
 * without VAT, minus fees refunded. Gross profit follows ADMIN_DESIGN §6:
 * what buyers paid us for items and fees, less refunds and stock cost.
 */
export function financePnl(m: FinanceMonthTotals, expenses: bigint) {
  const refunds = m.feeRefunds + m.itemRefunds;
  const fees = m.premium + m.lotFees + m.storageFees + m.cancellationFees;
  const netRevenue = fees - m.feeRefunds;
  const netSales = m.auctionHammer + m.fixedPriceSales + fees - refunds;
  const grossProfit = netSales - m.stockCost;
  return {
    auctionHammer: m.auctionHammer,
    fixedPriceSales: m.fixedPriceSales,
    premium: m.premium,
    lotFees: m.lotFees,
    storageFees: m.storageFees,
    cancellationFees: m.cancellationFees,
    refunds,
    netSales,
    netRevenue,
    stockCost: m.stockCost,
    grossProfit,
    expenses,
    operatingProfit: grossProfit - expenses,
    lotsSold: m.lotsSold,
    lotsWithoutCost: m.lotsWithoutCost,
  };
}

/** The P&L lines, in order, shared by the overview card and the CSV export. */
export const financePnlLines: {
  key: keyof ReturnType<typeof financePnl>;
  label: string;
  total?: boolean;
  /** A cost: shown in brackets and lower is better. */
  minus?: boolean;
  sub?: boolean;
}[] = [
  { key: 'auctionHammer', label: 'Auction sales (hammer)' },
  { key: 'fixedPriceSales', label: 'Fixed-price sales' },
  { key: 'premium', label: 'Buyer premium', sub: true },
  { key: 'lotFees', label: 'Lot fees', sub: true },
  { key: 'storageFees', label: 'Storage fees', sub: true },
  { key: 'cancellationFees', label: 'Cancellation charges', sub: true },
  { key: 'refunds', label: 'Refunds', minus: true },
  { key: 'netSales', label: 'Net sales', total: true },
  { key: 'stockCost', label: 'Cost of stock sold', minus: true },
  { key: 'grossProfit', label: 'Gross profit', total: true },
  { key: 'expenses', label: 'Operating expenses', minus: true },
  { key: 'operatingProfit', label: 'Operating profit', total: true },
];

const money = z.number().int().safe();
export const financePnlExportSchema = z
  .object({ filename: z.string(), csv: z.string(), rows: z.number().int() })
  .strict();
const amount = money.nonnegative();
const month = z.string().regex(monthPattern);
export const financePnlSchema = z
  .object({
    auctionHammer: amount,
    fixedPriceSales: amount,
    premium: amount,
    lotFees: amount,
    storageFees: amount,
    cancellationFees: amount,
    refunds: amount,
    netSales: money,
    netRevenue: money,
    stockCost: amount,
    grossProfit: money,
    expenses: amount,
    operatingProfit: money,
    lotsSold: amount,
    lotsWithoutCost: amount,
  })
  .strict();
export type FinancePnl = z.infer<typeof financePnlSchema>;

export const financeOverviewSchema = z
  .object({
    status: z.enum(['ready', 'preparing']),
    from: month,
    to: month,
    previousFrom: month,
    previousTo: month,
    /** True while the range includes the current, unfinished month. */
    toDate: z.boolean(),
    /** When the read models were last refreshed. */
    updatedAt: z.iso.datetime().nullable(),
    current: financePnlSchema,
    previous: financePnlSchema,
    chart: z
      .array(
        z
          .object({
            month,
            premium: amount,
            lotFees: amount,
            storageFees: amount,
            cancellationFees: amount,
          })
          .strict(),
      )
      .max(FINANCE_CHART_MONTHS),
    wallets: z
      .object({
        available: money,
        held: money,
        topups: amount,
        paidItems: amount,
        withdrawn: money,
        walletRefunds: amount,
      })
      .strict(),
    /** Only for staff who may read expenses. */
    budget: z
      .object({
        budgetKobo: amount.nullable(),
        spentKobo: amount,
        categories: z
          .array(
            z
              .object({
                id: z.uuid(),
                name: z.string(),
                budgetKobo: amount.nullable(),
                spentKobo: amount,
              })
              .strict(),
          )
          .max(100),
      })
      .strict()
      .nullable(),
    canRecordExpense: z.boolean(),
  })
  .strict();
export type FinanceOverview = z.infer<typeof financeOverviewSchema>;

/** Items waiting for someone to approve, shown on the Finance overview. */
export const FINANCE_APPROVALS_SHOWN = 6;
export const financeApprovalKinds = ['refund', 'payout', 'expense'] as const;
export type FinanceApprovalKind = (typeof financeApprovalKinds)[number];
export const financeApprovalKindLabels: Record<FinanceApprovalKind, string> = {
  refund: 'Refund',
  payout: 'Payout',
  expense: 'Expense',
};
export const financeApprovalSchema = z
  .object({
    kind: z.enum(financeApprovalKinds),
    id: z.uuid(),
    title: z.string(),
    detail: z.string(),
    amountKobo: amount,
    requestedBy: z.string(),
    requestedAt: z.iso.datetime(),
    /** The viewer asked for it, so someone else must decide. */
    mine: z.boolean(),
    canDecide: z.boolean(),
    /** Why the viewer can't decide, when they can't. */
    waiting: z.string(),
  })
  .strict();
export type FinanceApproval = z.infer<typeof financeApprovalSchema>;
export const financeApprovalsSchema = z
  .object({
    items: z.array(financeApprovalSchema).max(FINANCE_APPROVALS_SHOWN),
    total: amount,
  })
  .strict();
export type FinanceApprovals = z.infer<typeof financeApprovalsSchema>;
