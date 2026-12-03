import {
  FINANCE_CHART_MONTHS,
  addFinanceMonths,
  emptyFinanceMonth,
  financeOverviewQuerySchema,
  financeOverviewSchema,
  financePnl,
  financePnlExportSchema,
  financePnlLines,
  fromLedgerKobo,
  lagosMonth,
  metricChange,
  previousFinanceRange,
  shiftMonth,
  type FinanceMonthTotals,
  type FinanceOverview,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import {
  LotSetupBase,
  blocked,
  parseInput,
  type Tx,
} from '../lot-setup/lot-setup-base';
import { csvFile } from '../security/csv';
import { encryptPii } from '../security/pii';
import { readFinanceApprovals } from './finance-approvals';

// Finance overview (Finance part 3, 2026-12-03). Sales, refunds, stock cost
// and wallet movements come from the finance_monthly read model the
// analytics job refreshes; expenses are read straight from their own tables.
// Nothing here reads the bid engine or writes anything.

type MonthRow = { month: string } & FinanceMonthTotals;
const n = (v: bigint) => (v < 0n ? -fromLedgerKobo(-v) : fromLedgerKobo(v));
const firstDay = (month: string) => month + '-01';
/** Kobo to Naira with two decimals, in whole-number maths. */
const nairaText = (kobo: bigint) => {
  const abs = kobo < 0n ? -kobo : kobo;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return kobo < 0n ? '-' + text : text;
};
const percentText = (v: number | null) =>
  v === null ? '' : `${Math.round(v * 10) / 10}%`;
const lagosStamp = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(at) + ' WAT';
const pnlNumbers = (p: ReturnType<typeof financePnl>) =>
  Object.fromEntries(Object.entries(p).map(([k, v]) => [k, n(v)])) as {
    [K in keyof typeof p]: number;
  };

export async function readFinanceMonths(tx: Tx, from: string, to: string) {
  return tx.$queryRaw<MonthRow[]>`
    SELECT to_char(month, 'YYYY-MM') AS month,
      auction_hammer AS "auctionHammer", fixed_price_sales AS "fixedPriceSales",
      premium, lot_fees AS "lotFees", storage_fees AS "storageFees",
      fee_refunds AS "feeRefunds", item_refunds AS "itemRefunds",
      stock_cost AS "stockCost", lots_sold AS "lotsSold",
      lots_without_cost AS "lotsWithoutCost", topups, paid_items AS "paidItems",
      withdrawn, wallet_refunds AS "walletRefunds",
      cancellation_fees AS "cancellationFees"
    FROM finance_monthly
    WHERE month BETWEEN ${firstDay(from)}::date AND ${firstDay(to)}::date
    ORDER BY month`;
}
/** Recorded (including approved) expenses per month, in kobo. */
export async function readExpenseMonths(tx: Tx, from: string, to: string) {
  const rows = await tx.$queryRaw<{ month: string; total: bigint }[]>`
    SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
      sum(amount_kobo)::bigint AS total
    FROM expenses
    WHERE status = 'recorded' AND expense_date >= ${firstDay(from)}::date
      AND expense_date < ${firstDay(shiftMonth(to, 1))}::date
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.month, r.total]));
}

export class FinanceOverviewService extends LotSetupBase {
  async overview(who: AuthIdentity, input: unknown): Promise<FinanceOverview> {
    const v = parseInput(financeOverviewQuerySchema, input);
    const previous = previousFinanceRange(v.from, v.to);
    const chartFrom = shiftMonth(v.to, 1 - FINANCE_CHART_MONTHS);
    const earliest = previous.from < chartFrom ? previous.from : chartFrom;
    return this.db.$transaction(
      async (tx) => {
        await this.staff.actor(tx, who, 'finance.read');
        const { permissions } = await staffAccess(tx, who.user.id);
        const can = (p: string) => (permissions as string[]).includes(p);
        const [snapshot] = await tx.$queryRaw<{ metricsAt: Date | null }[]>`
          SELECT metrics_at AS "metricsAt" FROM analytics_snapshots WHERE id = 1`;
        const metricsAt = snapshot?.metricsAt ?? null;
        const months = metricsAt
          ? await readFinanceMonths(tx, earliest, v.to)
          : [];
        const [float] = metricsAt
          ? await tx.$queryRaw<{ available: bigint; held: bigint }[]>`
              SELECT available, held FROM finance_wallet_float WHERE id = 1`
          : [];
        const spend = await readExpenseMonths(tx, previous.from, v.to);
        const within = (from: string, to: string) =>
          months.filter((m) => m.month >= from && m.month <= to);
        const expensesIn = (from: string, to: string) => {
          let total = 0n;
          for (const [month, value] of spend)
            if (month >= from && month <= to) total += value;
          return total;
        };
        const current = addFinanceMonths(within(v.from, v.to));
        const before = addFinanceMonths(within(previous.from, previous.to));
        const byMonth = new Map(months.map((m) => [m.month, m]));
        const chart = Array.from({ length: FINANCE_CHART_MONTHS }, (_, i) => {
          const month = shiftMonth(chartFrom, i);
          const row = byMonth.get(month) ?? emptyFinanceMonth();
          return {
            month,
            premium: n(row.premium),
            lotFees: n(row.lotFees),
            storageFees: n(row.storageFees),
            cancellationFees: n(row.cancellationFees),
          };
        });
        return financeOverviewSchema.parse({
          status: metricsAt ? 'ready' : 'preparing',
          from: v.from,
          to: v.to,
          previousFrom: previous.from,
          previousTo: previous.to,
          toDate: v.to >= lagosMonth(),
          updatedAt: metricsAt?.toISOString() ?? null,
          current: pnlNumbers(financePnl(current, expensesIn(v.from, v.to))),
          previous: pnlNumbers(
            financePnl(before, expensesIn(previous.from, previous.to)),
          ),
          chart,
          wallets: {
            available: n(float?.available ?? 0n),
            held: n(float?.held ?? 0n),
            topups: n(current.topups),
            paidItems: n(current.paidItems),
            withdrawn: n(current.withdrawn),
            walletRefunds: n(current.walletRefunds),
          },
          budget: can('expenses.read')
            ? await this.budget(tx, v.from, v.to)
            : null,
          canRecordExpense: can('expenses.record'),
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * The P&L for the chosen months as CSV for the accountant: a column per
   * month, the total, the previous equal-length period, the change and each
   * line's share of net sales. The same figures as the overview card.
   */
  async pnlExport(who: AuthIdentity, input: unknown) {
    const v = parseInput(financeOverviewQuerySchema, input);
    const previous = previousFinanceRange(v.from, v.to);
    return this.db.$transaction(
      async (tx) => {
        await this.staff.actor(tx, who, 'finance.read');
        const [snapshot] = await tx.$queryRaw<{ metricsAt: Date | null }[]>`
          SELECT metrics_at AS "metricsAt" FROM analytics_snapshots WHERE id = 1`;
        if (!snapshot?.metricsAt)
          throw blocked(
            'Finance figures are still being prepared. Try again in a few minutes.',
          );
        const months = await readFinanceMonths(tx, previous.from, v.to);
        const spend = await readExpenseMonths(tx, previous.from, v.to);
        const byMonth = new Map(months.map((m) => [m.month, m]));
        const within = (from: string, to: string) =>
          months.filter((m) => m.month >= from && m.month <= to);
        const expensesIn = (from: string, to: string) => {
          let total = 0n;
          for (const [month, value] of spend)
            if (month >= from && month <= to) total += value;
          return total;
        };
        const list: string[] = [];
        for (let m = v.from; m <= v.to; m = shiftMonth(m, 1)) list.push(m);
        const perMonth = list.map((m) =>
          financePnl(byMonth.get(m) ?? emptyFinanceMonth(), spend.get(m) ?? 0n),
        );
        const total = financePnl(
          addFinanceMonths(within(v.from, v.to)),
          expensesIn(v.from, v.to),
        );
        const before = financePnl(
          addFinanceMonths(within(previous.from, previous.to)),
          expensesIn(previous.from, previous.to),
        );
        const [company] = await tx.$queryRaw<{ name: string | null }[]>`
          SELECT details->>'name' AS name FROM company_details WHERE id = 1`;
        const range = v.from === v.to ? v.from : `${v.from} to ${v.to}`;
        const previousRange =
          previous.from === previous.to
            ? previous.from
            : `${previous.from} to ${previous.to}`;
        const rows: string[][] = [
          [`${company?.name || 'GiddyDeal'}: profit and loss`],
          ['Months', range],
          ['Compared with', previousRange],
          ['Generated', lagosStamp(new Date())],
          ['Figures updated', lagosStamp(snapshot.metricsAt)],
          [
            'Simple view for management, not full accounts. Amounts in NGN; costs are shown as positive amounts and subtracted.',
          ],
          ...(total.lotsWithoutCost > 0n
            ? [
                [
                  `${total.lotsWithoutCost} of ${total.lotsSold} sold lots have no recorded batch cost, so gross profit may be overstated.`,
                ],
              ]
            : []),
          [],
          [
            'Line',
            ...list,
            `Total ${range} (NGN)`,
            `Previous ${previousRange} (NGN)`,
            'Change',
            '% of net sales',
          ],
          ...financePnlLines.map((line) => {
            const now = total[line.key];
            const then = before[line.key];
            return [
              line.label,
              ...perMonth.map((p) => nairaText(p[line.key])),
              nairaText(now),
              nairaText(then),
              percentText(metricChange(n(now), n(then))),
              total.netSales > 0n
                ? percentText((n(now) / n(total.netSales)) * 100)
                : '',
            ];
          }),
        ];
        await tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: 'finance.pnl_exported',
            entityType: 'finance',
            entityId: who.user.id,
            afterCiphertext: encryptPii(
              JSON.stringify({ from: v.from, to: v.to }),
              'audit',
            ),
          },
        });
        return financePnlExportSchema.parse({
          filename: `pnl-${v.from}${v.to === v.from ? '' : '-to-' + v.to}.csv`,
          csv: csvFile(rows),
          rows: financePnlLines.length,
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** What is waiting for approval in the refund, payout and expense queues. */
  async approvals(who: AuthIdentity) {
    return this.db.$transaction(
      async (tx) => {
        await this.staff.actor(tx, who, 'finance.read');
        return readFinanceApprovals(tx, who);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** Budgets add up across the months in the range; spend is recorded only. */
  private async budget(tx: Tx, from: string, to: string) {
    const start = new Date(firstDay(from) + 'T00:00:00Z');
    const end = new Date(firstDay(shiftMonth(to, 1)) + 'T00:00:00Z');
    const [categories, budgets, spend] = await Promise.all([
      tx.expenseCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: 100,
      }),
      tx.expenseBudget.groupBy({
        by: ['categoryId'],
        where: { month: { gte: start, lt: end } },
        _sum: { amountKobo: true },
      }),
      tx.expense.groupBy({
        by: ['categoryId'],
        where: { status: 'recorded', expenseDate: { gte: start, lt: end } },
        _sum: { amountKobo: true },
      }),
    ]);
    const budgetOf = new Map(
      budgets.map((b) => [b.categoryId, b._sum.amountKobo ?? 0n]),
    );
    const spentOf = new Map(
      spend.map((s) => [s.categoryId, s._sum.amountKobo ?? 0n]),
    );
    const rows = categories
      .map((c) => {
        const budget = budgetOf.get(c.id);
        return {
          id: c.id,
          name: c.name,
          budgetKobo: budget === undefined ? null : n(budget),
          spentKobo: n(spentOf.get(c.id) ?? 0n),
        };
      })
      .filter((c) => c.budgetKobo !== null || c.spentKobo > 0)
      .sort(
        (a, b) =>
          (b.budgetKobo ?? b.spentKobo) - (a.budgetKobo ?? a.spentKobo) ||
          a.name.localeCompare(b.name),
      );
    const set = rows.filter((r) => r.budgetKobo !== null);
    return {
      budgetKobo: set.length
        ? set.reduce((t, r) => t + (r.budgetKobo ?? 0), 0)
        : null,
      spentKobo: rows.reduce((t, r) => t + r.spentKobo, 0),
      categories: rows,
    };
  }
}
