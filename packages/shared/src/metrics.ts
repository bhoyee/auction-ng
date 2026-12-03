import { formatNaira } from './money';

// Analytics can be negative after fee refunds; payment inputs remain non-negative.
export function formatMetricMoney(value: number): string {
  if (!Number.isSafeInteger(value))
    throw new RangeError('Unsafe metric amount');
  return (value < 0 ? '−' : '') + formatNaira(Math.abs(value));
}
export const overviewMetrics = {
  netRevenue: {
    label: 'Net revenue',
    definition:
      'Service charges, lot fees, storage fees and delivery margin, excluding VAT, minus refunds of those fees.',
    format: 'money',
    good: 'up',
  },
  gmv: {
    label: 'GMV (hammer total)',
    definition:
      'Hammer prices of lots sold at auction in the period, by closing time. Excludes VAT and fees.',
    format: 'money',
    good: 'up',
  },
  lotsSold: {
    label: 'Lots sold',
    definition: 'Lots closed with a winning bid in the selected period.',
    format: 'count',
    good: 'up',
  },
  sellThrough: {
    label: 'Sell-through',
    definition: 'Lots sold divided by lots closed in the selected period.',
    format: 'percent',
    good: 'up',
  },
  activeBidders: {
    label: 'Active bidders',
    definition:
      'Distinct buyers who placed at least one accepted bid in the selected period.',
    format: 'count',
    good: 'up',
  },
  pickupBacklog: {
    label: 'Pickup backlog',
    definition:
      'Paid lots not yet collected, at the latest snapshot. This is a current count.',
    format: 'count',
    good: 'down',
  },
} as const;
export type OverviewMetric = keyof typeof overviewMetrics;
export function metricChange(current: number, previous: number | null) {
  return previous === null || previous === 0
    ? null
    : ((current - previous) / Math.abs(previous)) * 100;
}
export function deltaIsGood(metric: OverviewMetric, delta: number) {
  return overviewMetrics[metric].good === 'up' ? delta >= 0 : delta <= 0;
}

// Finance overview cards (ADMIN_DESIGN §6). Kept apart from overviewMetrics,
// which lists the home Overview's own cards.
export const financeMetrics = {
  netRevenue: {
    label: 'Net revenue',
    definition:
      'Buyer premium, lot fees, storage fees and bid-cancellation charges, excluding VAT, minus refunds of those fees.',
    format: 'money',
    good: 'up',
  },
  grossProfit: {
    label: 'Gross profit',
    definition:
      'Item sales, buyer premium, lot fees, storage fees and cancellation charges, less refunds and the batch cost of stock sold (items refunded in full come back, so their cost is left out). Excludes VAT.',
    format: 'money',
    good: 'up',
  },
  operatingProfit: {
    label: 'Operating profit',
    definition:
      'Gross profit less recorded and approved expenses. Pending, rejected and voided expenses are left out.',
    format: 'money',
    good: 'up',
  },
  expenses: {
    label: 'Expenses',
    definition:
      'Recorded and approved company expenses, by expense date. Stock purchases live in inventory batches.',
    format: 'money',
    good: 'down',
  },
  refunds: {
    label: 'Refunds',
    definition:
      'Items and fees refunded to buyers by staff in the period, excluding VAT.',
    format: 'money',
    good: 'down',
  },
  walletFloat: {
    label: 'Wallet float',
    definition:
      'All buyer wallet balances, available and held for bids, at the latest refresh. Money we hold for buyers, not revenue.',
    format: 'money',
    good: 'info',
  },
} as const;
export type FinanceMetric = keyof typeof financeMetrics;
export function financeDeltaIsGood(metric: FinanceMetric, delta: number) {
  const good = financeMetrics[metric].good;
  return good === 'info' ? null : good === 'up' ? delta >= 0 : delta <= 0;
}
