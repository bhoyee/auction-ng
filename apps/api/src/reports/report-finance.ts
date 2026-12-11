import {
  addFinanceMonths,
  bucketLabel,
  emptyFinanceMonth,
  financePnl,
  financePnlLines,
  ratioPercent,
  refundReasonLabels,
  shiftMonth,
  type RefundReason,
} from '@auction-ng/shared';
import {
  readExpenseMonths,
  readFinanceMonths,
} from '../finance/finance-overview-service';
import {
  bucketChart,
  kpi,
  lagosEnd,
  lagosStart,
  n,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Finance report: the Finance overview's own monthly figures (finance_monthly
// and recorded expenses) through the same financePnl, so every number here
// matches the overview for the same months. The range is widened to whole
// months by the caller.

const month = (day: string) => day.slice(0, 7);
function monthsOf(from: string, to: string) {
  const out: string[] = [];
  for (let m = month(from); m <= month(to); m = shiftMonth(m, 1)) out.push(m);
  return out;
}

export async function financeReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range } = c;
  const ready = !!c.metricsAt;
  const rows = ready
    ? await readFinanceMonths(tx, month(c.earliest), month(range.to))
    : [];
  const spend = await readExpenseMonths(tx, month(c.earliest), month(range.to));
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const pnlFor = (r: { from: string; to: string }) => {
    const list = monthsOf(r.from, r.to);
    return financePnl(
      addFinanceMonths(list.map((m) => byMonth.get(m) ?? emptyFinanceMonth())),
      list.reduce((a, m) => a + (spend.get(m) ?? 0n), 0n),
    );
  };
  const now = pnlFor(range);
  const before = range.previous ? pnlFor(range.previous) : null;
  const months = monthsOf(range.from, range.to);

  const can = (p: string) => c.permissions.includes(p);
  const tables = [
    table({
      id: 'pnl',
      title: 'Profit and loss by month',
      subtitle:
        'Simple view for management, not full accounts · costs are shown as positive amounts and subtracted',
      columns: [
        { key: 'name', label: 'Line', format: 'text' },
        ...months.map((m) => ({
          key: m,
          label: bucketLabel(m + '-01', 'month'),
          format: 'money' as const,
        })),
        { key: 'total', label: 'Total', format: 'money' },
      ],
      rows: financePnlLines.map((line) => {
        const cells: Record<string, string | number | null> = {
          name: line.label,
        };
        for (const m of months) {
          const p = financePnl(
            byMonth.get(m) ?? emptyFinanceMonth(),
            spend.get(m) ?? 0n,
          );
          cells[m] = n(p[line.key]);
        }
        cells.total = n(now[line.key]);
        return { id: line.key, cells };
      }),
      note:
        now.lotsWithoutCost > 0n
          ? `${n(now.lotsWithoutCost).toLocaleString('en-NG')} of ${n(now.lotsSold).toLocaleString('en-NG')} sold lots have no batch cost, so gross profit may be overstated.`
          : null,
    }),
  ];

  if (can('expenses.read')) {
    const budget = await tx.$queryRaw<
      { id: string; name: string; budget: bigint | null; spent: bigint }[]
    >`
      SELECT c.id::text AS id, c.name,
        (SELECT sum(b.amount_kobo) FROM expense_budgets b
          WHERE b.category_id = c.id
            AND b.month BETWEEN ${month(range.from) + '-01'}::date AND ${month(range.to) + '-01'}::date)::bigint AS budget,
        COALESCE((SELECT sum(e.amount_kobo) FROM expenses e
          WHERE e.category_id = c.id AND e.status = 'recorded'
            AND e.expense_date BETWEEN ${range.from}::date AND ${range.to}::date), 0)::bigint AS spent
      FROM expense_categories c
      ORDER BY c.sort_order, c.name LIMIT 100`;
    const budgetRows = budget
      .filter((b) => b.budget !== null || b.spent > 0n)
      .map((b) => {
        const planned = b.budget === null ? null : n(b.budget);
        const spent = n(b.spent);
        return {
          id: b.id,
          cells: {
            name: b.name,
            spent,
            budget: planned,
            left: planned === null ? null : planned - spent,
            used: planned ? ratioPercent(spent, planned) : null,
          },
        };
      })
      .sort((a, b) => b.cells.spent - a.cells.spent);
    tables.push(
      table({
        id: 'expenses',
        title: 'Expenses against budget',
        subtitle: 'Recorded and approved expenses by category',
        columns: [
          { key: 'name', label: 'Category', format: 'text' },
          { key: 'spent', label: 'Spent', format: 'money' },
          { key: 'budget', label: 'Budget', format: 'money' },
          { key: 'left', label: 'Left', format: 'money' },
          { key: 'used', label: 'Used', format: 'percent', share: true },
        ],
        rows: budgetRows,
        totals: budgetRows.length
          ? {
              name: 'All categories',
              spent: n(now.expenses),
              budget: null,
              left: null,
              used: null,
            }
          : null,
      }),
    );
  }

  const refunds = await tx.$queryRaw<
    { reason: string | null; refunds: bigint; amount: bigint }[]
  >`
    SELECT r.reason, count(*)::bigint AS refunds, sum(s.amount_kobo)::bigint AS amount
    FROM staff_refunds s LEFT JOIN refund_requests r ON r.id = s.request_id
    WHERE s.created_at >= ${lagosStart(range.from)} AND s.created_at < ${lagosEnd(range.to)}
    GROUP BY r.reason`;
  const refundTotal = refunds.reduce((a, r) => a + n(r.amount), 0);
  tables.push(
    table({
      id: 'refunds',
      title: 'Refunds by reason',
      subtitle: 'Money returned to buyers by staff, including VAT',
      columns: [
        { key: 'name', label: 'Reason', format: 'text' },
        { key: 'refunds', label: 'Refunds', format: 'count' },
        { key: 'amount', label: 'Amount', format: 'money' },
        { key: 'share', label: 'Share', format: 'percent', share: true },
      ],
      rows: refunds
        .map((r) => ({
          id: r.reason ?? 'direct',
          cells: {
            name:
              r.reason === null
                ? 'Refunded without a request'
                : (refundReasonLabels[r.reason as RefundReason] ?? r.reason),
            refunds: n(r.refunds),
            amount: n(r.amount),
            share: ratioPercent(n(r.amount), refundTotal),
          },
        }))
        .sort((a, b) => b.cells.amount - a.cells.amount),
      totals: refunds.length
        ? {
            name: 'All refunds',
            refunds: refunds.reduce((a, r) => a + n(r.refunds), 0),
            amount: refundTotal,
            share: 100,
          }
        : null,
    }),
  );

  const [float] = ready
    ? await tx.$queryRaw<{ available: bigint; held: bigint }[]>`
        SELECT available, held FROM finance_wallet_float WHERE id = 1`
    : [];
  const flows = addFinanceMonths(
    months.map((m) => byMonth.get(m) ?? emptyFinanceMonth()),
  );
  const floatRows: [string, string, number][] = [
    ['available', 'In buyer wallets now', n(float?.available)],
    ['held', 'Held for bids now', n(float?.held)],
    ['topups', 'Topped up in the period', n(flows.topups)],
    ['paid', 'Paid for items', n(flows.paidItems)],
    ['withdrawn', 'Withdrawn to banks', n(flows.withdrawn)],
    ['refunded', 'Refunded to wallets', n(flows.walletRefunds)],
  ];
  tables.push(
    table({
      id: 'float',
      title: 'Wallet float',
      subtitle: 'Money we hold for buyers · not revenue',
      columns: [
        { key: 'name', label: 'Wallets', format: 'text' },
        { key: 'amount', label: 'Amount', format: 'money' },
      ],
      rows: floatRows.map(([id, name, amount]) => ({
        id,
        cells: { name, amount },
      })),
    }),
  );

  return {
    rule: 'figures by calendar month, as on the Finance overview',
    kpis: [
      kpi(
        'netRevenue',
        n(now.netRevenue),
        before ? n(before.netRevenue) : null,
      ),
      kpi(
        'grossProfit',
        n(now.grossProfit),
        before ? n(before.grossProfit) : null,
      ),
      kpi(
        'operatingProfit',
        n(now.operatingProfit),
        before ? n(before.operatingProfit) : null,
      ),
      kpi('refunds', n(now.refunds), before ? n(before.refunds) : null),
    ],
    chart: bucketChart(
      range,
      [...byMonth.values()].map((m) => ({
        day: m.month + '-01',
        values: {
          premium: n(m.premium),
          lotFees: n(m.lotFees),
          storageFees: n(m.storageFees),
          cancellationFees: n(m.cancellationFees),
        },
      })),
      {
        title: 'Revenue by source',
        subtitle: 'Fees we earn each month, excluding VAT',
        kind: 'stacked',
        format: 'money',
        series: [
          { key: 'premium', label: 'Buyer premium' },
          { key: 'lotFees', label: 'Lot fees' },
          { key: 'storageFees', label: 'Storage fees' },
          { key: 'cancellationFees', label: 'Cancellation charges' },
        ],
      },
    ),
    tables,
    heatmap: null,
  };
}
