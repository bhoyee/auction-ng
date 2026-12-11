import {
  averageNaira,
  bucketLabel,
  formatBuyerNumber,
  maskMonitorName,
  ratioPercent,
  type ReportGroup,
} from '@auction-ng/shared';
import {
  bucketChart,
  kpi,
  n,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Buyers report, from report_buyer_daily (one row per buyer per Lagos day
// they bid or won). A bidder is "new" in the period of their first accepted
// bid ever. Full names only for staff who can read finance; others see the
// masked name the live monitor uses.

const COHORT_MONTHS = 5;
const segments = [
  { id: 'one', label: '1 lot', max: 1 },
  { id: 'few', label: '2–5 lots', max: 5 },
  { id: 'regular', label: '6–20 lots', max: 20 },
  { id: 'heavy', label: 'Over 20 lots', max: Infinity },
] as const;
const unit: Record<ReportGroup, string> = {
  day: 'day',
  week: 'week',
  month: 'month',
};

export async function buyersReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range } = c;
  const ready = !!c.metricsAt;
  const totals = async (r: { from: string; to: string }) => {
    const [t] = await tx.$queryRaw<
      {
        active: bigint;
        fresh: bigint;
        returning: bigint;
        winners: bigint;
        spend: bigint;
      }[]
    >`
      WITH firsts AS (
        SELECT user_id, min(day) AS first FROM report_buyer_daily
        WHERE bids > 0 GROUP BY user_id
      ), period AS (
        SELECT user_id, sum(bids) AS bids, sum(won) AS won, sum(spend) AS spend
        FROM report_buyer_daily
        WHERE day BETWEEN ${r.from}::date AND ${r.to}::date GROUP BY user_id
      )
      SELECT count(*) FILTER (WHERE p.bids > 0)::bigint AS active,
        count(*) FILTER (WHERE f.first BETWEEN ${r.from}::date AND ${r.to}::date)::bigint AS fresh,
        count(*) FILTER (WHERE p.bids > 0 AND f.first < ${r.from}::date)::bigint AS returning,
        count(*) FILTER (WHERE p.won > 0)::bigint AS winners,
        COALESCE(sum(p.spend), 0)::bigint AS spend
      FROM period p LEFT JOIN firsts f ON f.user_id = p.user_id`;
    const active = n(t?.active);
    const winners = n(t?.winners);
    return {
      active,
      fresh: n(t?.fresh),
      returning: ratioPercent(n(t?.returning), active),
      averageSpend: averageNaira(n(t?.spend), winners),
    };
  };
  const now = ready ? await totals(range) : null;
  const before = ready && range.previous ? await totals(range.previous) : null;

  const g = unit[range.group];
  const perBucket = ready
    ? await tx.$queryRaw<{ day: string; fresh: bigint; returning: bigint }[]>`
        WITH firsts AS (
          SELECT user_id, min(day) AS first FROM report_buyer_daily
          WHERE bids > 0 GROUP BY user_id
        )
        SELECT to_char(date_trunc(${g}::text, d.day), 'YYYY-MM-DD') AS day,
          count(DISTINCT d.user_id) FILTER (WHERE f.first >= date_trunc(${g}::text, d.day))::bigint AS fresh,
          count(DISTINCT d.user_id) FILTER (WHERE f.first < date_trunc(${g}::text, d.day))::bigint AS returning
        FROM report_buyer_daily d JOIN firsts f ON f.user_id = d.user_id
        WHERE d.bids > 0 AND d.day BETWEEN ${range.from}::date AND ${range.to}::date
        GROUP BY 1`
    : [];

  // Cohorts: the months of the period (the last twelve at most).
  const cohortFrom = (() => {
    const [y, m] = range.to.split('-').map(Number) as [number, number];
    const index = y * 12 + (m - 1) - 11;
    const start = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
    return start > range.from ? start : range.from.slice(0, 7) + '-01';
  })();
  const cohorts = ready
    ? await tx.$queryRaw<{ cohort: string; k: number; bidders: bigint }[]>`
        WITH firsts AS (
          SELECT user_id, min(day) AS first FROM report_buyer_daily
          WHERE bids > 0 GROUP BY user_id
        ), months AS (
          SELECT DISTINCT user_id, date_trunc('month', day)::date AS month
          FROM report_buyer_daily WHERE bids > 0
        )
        SELECT to_char(date_trunc('month', f.first), 'YYYY-MM-DD') AS cohort,
          ((extract(year FROM m.month)::int * 12 + extract(month FROM m.month)::int)
            - (extract(year FROM f.first)::int * 12 + extract(month FROM f.first)::int)) AS k,
          count(*)::bigint AS bidders
        FROM firsts f JOIN months m ON m.user_id = f.user_id
        WHERE f.first BETWEEN ${cohortFrom}::date AND ${range.to}::date
        GROUP BY 1, 2`
    : [];
  const cohortMap = new Map<string, Map<number, number>>();
  for (const r of cohorts) {
    const row = cohortMap.get(r.cohort) ?? new Map<number, number>();
    row.set(r.k, n(r.bidders));
    cohortMap.set(r.cohort, row);
  }
  const thisMonth = c.today.slice(0, 7);
  const monthsBetween = (a: string, b: string) =>
    (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 +
    Number(b.slice(5, 7)) -
    Number(a.slice(5, 7));
  const cohortRows = [...cohortMap.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([cohort, row]) => {
      const size = row.get(0) ?? 0;
      const cells: Record<string, string | number | null> = {
        name: bucketLabel(cohort, 'month'),
        bidders: size,
      };
      for (let k = 1; k <= COHORT_MONTHS; k++)
        cells['m' + k] =
          monthsBetween(cohort, thisMonth) >= k
            ? ratioPercent(row.get(k) ?? 0, size)
            : null;
      return { id: cohort, cells };
    });

  const fullNames = c.permissions.includes('finance.read');
  const top = ready
    ? await tx.$queryRaw<
        {
          id: string;
          name: string;
          buyerNumber: bigint | null;
          won: bigint;
          spend: bigint;
          bids: bigint;
          lastWin: string | null;
        }[]
      >`
        SELECT u.id::text AS id, u.name, u.buyer_number AS "buyerNumber",
          sum(d.won)::bigint AS won, sum(d.spend)::bigint AS spend, sum(d.bids)::bigint AS bids,
          to_char(max(d.day) FILTER (WHERE d.won > 0), 'DD Mon YYYY') AS "lastWin"
        FROM report_buyer_daily d JOIN users u ON u.id = d.user_id
        WHERE d.day BETWEEN ${range.from}::date AND ${range.to}::date
        GROUP BY u.id, u.name, u.buyer_number
        HAVING sum(d.won) > 0
        ORDER BY spend DESC, u.id LIMIT 10`
    : [];

  const mix = ready
    ? await tx.$queryRaw<{ won: bigint; buyers: bigint; spend: bigint }[]>`
        SELECT won, count(*)::bigint AS buyers, sum(spend)::bigint AS spend FROM (
          SELECT user_id, sum(won)::bigint AS won, sum(spend)::bigint AS spend
          FROM report_buyer_daily
          WHERE day BETWEEN ${range.from}::date AND ${range.to}::date
          GROUP BY user_id HAVING sum(won) > 0
        ) t GROUP BY won`
    : [];
  const segmentTotals = segments.map((s) => ({ ...s, buyers: 0, spend: 0 }));
  for (const m of mix) {
    const s = segmentTotals.find((x) => n(m.won) <= x.max) ?? segmentTotals[3];
    if (!s) continue;
    s.buyers += n(m.buyers);
    s.spend += n(m.spend);
  }
  const allBuyers = segmentTotals.reduce((a, s) => a + s.buyers, 0);
  const allSpend = segmentTotals.reduce((a, s) => a + s.spend, 0);

  return {
    rule: 'a bidder counts on the days they bid or won (WAT)',
    kpis: [
      kpi('newBuyers', now?.fresh ?? 0, before?.fresh ?? null),
      kpi('activeBidders', now?.active ?? 0, before?.active ?? null),
      kpi('returningShare', now?.returning ?? null, before?.returning ?? null),
      kpi(
        'averageSpend',
        now?.averageSpend ?? null,
        before?.averageSpend ?? null,
      ),
    ],
    chart: bucketChart(
      range,
      perBucket.map((p) => ({
        day: p.day < range.from ? range.from : p.day,
        values: { fresh: n(p.fresh), returning: n(p.returning) },
      })),
      {
        title: `New and returning bidders by ${range.group}`,
        subtitle: 'Distinct buyers with an accepted bid in each ' + range.group,
        kind: 'stacked',
        format: 'count',
        series: [
          { key: 'fresh', label: 'New' },
          { key: 'returning', label: 'Returning' },
        ],
      },
    ),
    tables: [
      table({
        id: 'cohorts',
        title: 'Retention by first-bid month',
        subtitle:
          'Share of each month’s new bidders who bid again 1 to 5 months later',
        columns: [
          { key: 'name', label: 'First bid', format: 'text' },
          { key: 'bidders', label: 'Bidders', format: 'count' },
          ...Array.from({ length: COHORT_MONTHS }, (_, i) => ({
            key: 'm' + (i + 1),
            label: `Month ${i + 1}`,
            format: 'percent' as const,
          })),
        ],
        rows: cohortRows,
      }),
      table({
        id: 'top-buyers',
        title: 'Top buyers',
        subtitle: fullNames
          ? 'By hammer total won in the period'
          : 'By hammer total won in the period · names are masked',
        columns: [
          { key: 'name', label: 'Buyer', format: 'text' },
          { key: 'number', label: 'Buyer no.', format: 'text' },
          { key: 'won', label: 'Lots won', format: 'count' },
          { key: 'spend', label: 'Hammer total', format: 'money' },
          { key: 'bids', label: 'Bids', format: 'count' },
          { key: 'lastWin', label: 'Last win', format: 'text' },
        ],
        rows: top.map((t) => ({
          id: t.id,
          cells: {
            name: fullNames ? t.name : maskMonitorName(t.name),
            number: formatBuyerNumber(t.buyerNumber),
            won: n(t.won),
            spend: n(t.spend),
            bids: n(t.bids),
            lastWin: t.lastWin,
          },
        })),
      }),
      table({
        id: 'segments',
        title: 'Buyers by lots won',
        subtitle: 'Winning buyers in the period, by how many lots they won',
        columns: [
          { key: 'name', label: 'Lots won', format: 'text' },
          { key: 'buyers', label: 'Buyers', format: 'count' },
          {
            key: 'buyerShare',
            label: 'Share of buyers',
            format: 'percent',
            share: true,
          },
          { key: 'spend', label: 'Hammer total', format: 'money' },
          { key: 'spendShare', label: 'Share of hammer', format: 'percent' },
        ],
        rows: segmentTotals.map((s) => ({
          id: s.id,
          cells: {
            name: s.label,
            buyers: s.buyers,
            buyerShare: ratioPercent(s.buyers, allBuyers),
            spend: s.spend,
            spendShare: ratioPercent(s.spend, allSpend),
          },
        })),
        totals: allBuyers
          ? {
              name: 'All winning buyers',
              buyers: allBuyers,
              buyerShare: 100,
              spend: allSpend,
              spendShare: 100,
            }
          : null,
      }),
    ],
    heatmap: null,
  };
}
