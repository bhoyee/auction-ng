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

// Insights › Reports (2026-12-10). Each report's cards reuse the Overview
// definitions where the metric is the same, so a number on a report always
// matches the Overview for the same period.
export type MetricDefinition = {
  label: string;
  definition: string;
  format: 'money' | 'count' | 'percent' | 'days' | 'minutes';
  good: 'up' | 'down' | 'info';
};
export const reportMetrics = {
  gmv: overviewMetrics.gmv,
  lotsSold: overviewMetrics.lotsSold,
  sellThrough: overviewMetrics.sellThrough,
  averageHammer: {
    label: 'Average hammer',
    definition:
      'GMV divided by lots sold in the selected period, to the nearest naira.',
    format: 'money',
    good: 'up',
  },
  recoveryRate: {
    label: 'Recovery rate',
    definition:
      'GMV divided by the retail estimate of the lots sold in the period (hammer ÷ retail).',
    format: 'percent',
    good: 'up',
  },
  bidsPerLot: {
    label: 'Bids per lot',
    definition: 'Accepted bids divided by lots closed in the selected period.',
    format: 'count',
    good: 'up',
  },
} as const satisfies Record<string, MetricDefinition>;
export type ReportMetric = keyof typeof reportMetrics;
/**
 * Change shown on a report card: percentage change for money and counts,
 * percentage points for rates. Null when there is nothing to compare with.
 */
export function reportChange(
  format: MetricDefinition['format'],
  current: number | null,
  previous: number | null,
) {
  if (current === null || previous === null) return null;
  if (format === 'percent')
    return {
      value: Math.round((current - previous) * 10) / 10,
      unit: 'pts' as const,
    };
  const change = metricChange(current, previous);
  return change === null ? null : { value: change, unit: '%' as const };
}
/** Whether a change is good news, from the metric's own direction. */
export function changeIsGood(good: MetricDefinition['good'], change: number) {
  return good === 'info' ? null : good === 'up' ? change >= 0 : change <= 0;
}
