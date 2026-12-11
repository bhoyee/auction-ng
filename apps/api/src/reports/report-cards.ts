import {
  financePnl,
  ratioPercent,
  reportBuckets,
  type ReportId,
  type ReportRange,
} from '@auction-ng/shared';
import { readFinanceMonths } from '../finance/finance-overview-service';
import type { Tx } from '../lot-setup/lot-setup-base';
import { lagosEnd, lagosStart, n } from './report-kit';

// The Reports page's cards: one headline per report for the last twelve
// whole months, with a bar per month. Kept to one or two cheap queries each.

type Card = {
  value: number | null;
  format: 'money' | 'count' | 'percent' | 'minutes';
  label: string;
  spark: number[];
};
type Monthly = { month: string; a: bigint; b: bigint }[];

export async function reportCard(
  tx: Tx,
  report: ReportId,
  range: ReportRange,
  ready: boolean,
): Promise<Card> {
  const months = reportBuckets(range.from, range.to, 'month');
  const spark = (rows: Monthly, pick: (r: Monthly[number]) => number) => {
    const by = new Map(rows.map((r) => [r.month, pick(r)]));
    return months.map((m) => by.get(m) ?? 0);
  };
  const sum = (rows: Monthly, key: 'a' | 'b') =>
    rows.reduce((t, r) => t + n(r[key]), 0);
  const start = lagosStart(range.from);
  const end = lagosEnd(range.to);
  switch (report) {
    case 'sales': {
      const rows = ready
        ? await tx.$queryRaw<Monthly>`
            SELECT to_char(date_trunc('month', day), 'YYYY-MM-DD') AS month,
              sum(gmv)::bigint AS a, 0::bigint AS b
            FROM report_lots_daily
            WHERE day BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY 1`
        : [];
      return {
        value: sum(rows, 'a'),
        format: 'money',
        label: 'GMV, last 12 months',
        spark: spark(rows, (r) => n(r.a)),
      };
    }
    case 'auctions': {
      const rows = ready
        ? await tx.$queryRaw<Monthly>`
            SELECT to_char(date_trunc('month', day), 'YYYY-MM-DD') AS month,
              sum(sold)::bigint AS a, sum(closed)::bigint AS b
            FROM report_lots_daily
            WHERE day BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY 1`
        : [];
      return {
        value: ratioPercent(sum(rows, 'a'), sum(rows, 'b')),
        format: 'percent',
        label: 'Sell-through, last 12 months',
        spark: spark(rows, (r) => ratioPercent(n(r.a), n(r.b)) ?? 0),
      };
    }
    case 'inventory': {
      const [row] = await tx.$queryRaw<{ items: bigint }[]>`
        SELECT count(*)::bigint AS items FROM lot_costs WHERE item_state = 'unsold'`;
      return {
        value: n(row?.items),
        format: 'count',
        label: 'Batch items in stock now',
        spark: [],
      };
    }
    case 'buyers': {
      const rows = ready
        ? await tx.$queryRaw<Monthly>`
            SELECT to_char(date_trunc('month', day), 'YYYY-MM-DD') AS month,
              count(DISTINCT user_id)::bigint AS a, 0::bigint AS b
            FROM report_buyer_daily
            WHERE bids > 0 AND day BETWEEN ${range.from}::date AND ${range.to}::date
            GROUP BY 1`
        : [];
      const [all] = ready
        ? await tx.$queryRaw<{ active: bigint }[]>`
            SELECT count(DISTINCT user_id)::bigint AS active FROM report_buyer_daily
            WHERE bids > 0 AND day BETWEEN ${range.from}::date AND ${range.to}::date`
        : [];
      return {
        value: n(all?.active),
        format: 'count',
        label: 'Active bidders, last 12 months',
        spark: spark(rows, (r) => n(r.a)),
      };
    }
    case 'finance': {
      const rows = ready
        ? await readFinanceMonths(
            tx,
            range.from.slice(0, 7),
            range.to.slice(0, 7),
          )
        : [];
      const by = new Map(
        rows.map((r) => [r.month + '-01', n(financePnl(r, 0n).netRevenue)]),
      );
      const values = months.map((m) => by.get(m) ?? 0);
      return {
        value: values.reduce((a, b) => a + b, 0),
        format: 'money',
        label: 'Net revenue, last 12 months',
        spark: values,
      };
    }
    case 'operations': {
      const rows = await tx.$queryRaw<Monthly>`
        SELECT to_char(date_trunc('month', (collected_at AT TIME ZONE 'Africa/Lagos')::date), 'YYYY-MM-DD') AS month,
          count(*) FILTER (WHERE collected_at <= original_due_at)::bigint AS a,
          count(*)::bigint AS b
        FROM pickup_storage_cases
        WHERE collected_at >= ${start} AND collected_at < ${end}
        GROUP BY 1`;
      return {
        value: ratioPercent(sum(rows, 'a'), sum(rows, 'b')),
        format: 'percent',
        label: 'Collected within 5 days, last 12 months',
        spark: spark(rows, (r) => n(r.b)),
      };
    }
    case 'support': {
      const rows = await tx.$queryRaw<Monthly>`
        SELECT to_char(date_trunc('month', (created_at AT TIME ZONE 'Africa/Lagos')::date), 'YYYY-MM-DD') AS month,
          count(*)::bigint AS a, 0::bigint AS b
        FROM support_conversations
        WHERE created_at >= ${start} AND created_at < ${end}
        GROUP BY 1`;
      return {
        value: sum(rows, 'a'),
        format: 'count',
        label: 'Tickets, last 12 months',
        spark: spark(rows, (r) => n(r.a)),
      };
    }
  }
}
