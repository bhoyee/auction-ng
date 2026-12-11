import { averageNaira, ratioPercent } from '@auction-ng/shared';
import {
  bucketChart,
  inRange,
  kpi,
  n,
  perOne,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Auctions report: how lots close. Read from report_lots_daily (the same lot
// facts as Sales and the Overview) plus the relist records.

type Row = { closed: bigint; sold: bigint; gmv: bigint; bids: bigint };
const runTimes = [12, 24, 36, 48, 72] as const;

function figures(rows: Row[]) {
  const t = rows.reduce(
    (a, r) => ({
      closed: a.closed + n(r.closed),
      sold: a.sold + n(r.sold),
      gmv: a.gmv + n(r.gmv),
      bids: a.bids + n(r.bids),
    }),
    { closed: 0, sold: 0, gmv: 0, bids: 0 },
  );
  return {
    ...t,
    unsold: t.closed - t.sold,
    sellThrough: ratioPercent(t.sold, t.closed),
    bidsPerLot: perOne(t.bids, t.closed),
    averageHammer: averageNaira(t.gmv, t.sold),
  };
}

export async function auctionsReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range, filter } = c;
  const ready = !!c.metricsAt;
  const days = ready
    ? await tx.$queryRaw<({ day: string } & Row)[]>`
        SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(closed)::bigint AS closed,
          sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv, sum(bids)::bigint AS bids
        FROM report_lots_daily
        WHERE day BETWEEN ${c.earliest}::date AND ${range.to}::date ${filter}
        GROUP BY day`
    : [];
  const now = figures(days.filter((d) => inRange(d.day, range)));
  const before = range.previous
    ? figures(
        days.filter((d) => range.previous && inRange(d.day, range.previous)),
      )
    : null;

  const relists = ready
    ? await tx.$queryRaw<
        {
          kind: string;
          closed: bigint;
          sold: bigint;
          gmv: bigint;
          closedBefore: bigint;
          soldBefore: bigint;
        }[]
      >`
        WITH relisted AS (
          SELECT relist_lot_id AS id, 'auto' AS kind FROM lot_settlements
          WHERE relist_lot_id IS NOT NULL
          UNION
          SELECT relist_lot_id, 'manual' FROM unsold_relists
        )
        SELECT r.kind,
          count(*) FILTER (WHERE closed_day BETWEEN ${range.from}::date AND ${range.to}::date)::bigint AS closed,
          count(*) FILTER (WHERE won AND closed_day BETWEEN ${range.from}::date AND ${range.to}::date)::bigint AS sold,
          COALESCE(sum(hammer) FILTER (WHERE closed_day BETWEEN ${range.from}::date AND ${range.to}::date), 0)::bigint AS gmv,
          count(*) FILTER (WHERE closed_day BETWEEN ${range.previous?.from ?? range.from}::date AND ${range.previous?.to ?? range.from}::date AND ${!!range.previous}::boolean)::bigint AS "closedBefore",
          count(*) FILTER (WHERE won AND closed_day BETWEEN ${range.previous?.from ?? range.from}::date AND ${range.previous?.to ?? range.from}::date AND ${!!range.previous}::boolean)::bigint AS "soldBefore"
        FROM relisted r JOIN analytics_lot_facts f ON f.id = r.id
        WHERE f.closed_day IS NOT NULL ${filter}
        GROUP BY r.kind`
    : [];
  const relistNow = relists.reduce(
    (a, r) => ({ closed: a.closed + n(r.closed), sold: a.sold + n(r.sold) }),
    { closed: 0, sold: 0 },
  );
  const relistBefore = relists.reduce(
    (a, r) => ({
      closed: a.closed + n(r.closedBefore),
      sold: a.sold + n(r.soldBefore),
    }),
    { closed: 0, sold: 0 },
  );

  const byRun = ready
    ? await tx.$queryRaw<({ hours: number } & Row)[]>`
        SELECT run_hours::int AS hours, sum(closed)::bigint AS closed,
          sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv, sum(bids)::bigint AS bids
        FROM report_lots_daily
        WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${filter}
        GROUP BY run_hours`
    : [];
  const runGroups = new Map<string, Row[]>();
  for (const r of byRun) {
    const key = (runTimes as readonly number[]).includes(r.hours)
      ? String(r.hours)
      : 'other';
    runGroups.set(key, [...(runGroups.get(key) ?? []), r]);
  }
  const runRows = [...runTimes.map(String), 'other']
    .filter((k) => runGroups.has(k))
    .map((k) => {
      const f = figures(runGroups.get(k) ?? []);
      return {
        id: k,
        cells: {
          name: k === 'other' ? 'Other lengths' : `${k} hours`,
          closed: f.closed,
          sold: f.sold,
          sellThrough: f.sellThrough,
          bidsPerLot: f.bidsPerLot,
          averageHammer: f.averageHammer,
        },
      };
    });

  const byCategory = ready
    ? await tx.$queryRaw<({ id: string } & Row)[]>`
        SELECT category_id::text AS id, sum(closed)::bigint AS closed,
          sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv, sum(bids)::bigint AS bids
        FROM report_lots_daily
        WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${filter}
        GROUP BY category_id`
    : [];
  const rootOf = new Map<string, string>();
  for (const cat of c.categories)
    for (const m of cat.members) rootOf.set(m, cat.id);
  const perRoot = new Map<string, Row[]>();
  for (const r of byCategory) {
    const root = rootOf.get(r.id) ?? r.id;
    perRoot.set(root, [...(perRoot.get(root) ?? []), r]);
  }
  const categoryRows = c.categories
    .filter((cat) => perRoot.has(cat.id))
    .map((cat) => {
      const f = figures(perRoot.get(cat.id) ?? []);
      return {
        id: cat.id,
        cells: {
          name: cat.name,
          closed: f.closed,
          sold: f.sold,
          unsold: f.unsold,
          sellThrough: f.sellThrough,
          bidsPerLot: f.bidsPerLot,
        },
      };
    })
    .sort((a, b) => b.cells.closed - a.cells.closed);

  const watched = ready
    ? await tx.$queryRaw<
        {
          id: string;
          lotNumber: string;
          title: string;
          closedOn: string;
          watchers: bigint;
          retail: bigint;
        }[]
      >`
        SELECT f.id::text AS id, f.lot_number AS "lotNumber", f.title,
          to_char(f.closed_day, 'DD Mon YYYY') AS "closedOn",
          count(*)::bigint AS watchers, f.retail
        FROM analytics_lot_facts f JOIN watchlist w ON w.lot_id = f.id
        WHERE NOT f.won AND f.closed_day BETWEEN ${range.from}::date AND ${range.to}::date
          ${filter}
        GROUP BY f.id, f.lot_number, f.title, f.closed_day, f.retail
        ORDER BY watchers DESC, f.closed_day DESC, f.id LIMIT 10`
    : [];

  const relistLabels: Record<string, string> = {
    auto: 'Relisted automatically',
    manual: 'Relisted by staff',
  };
  return {
    rule: 'a lot counts on the day it closed (WAT)',
    kpis: [
      kpi(
        'sellThrough',
        now.sellThrough,
        before?.sellThrough ?? null,
        `${now.sold.toLocaleString('en-NG')} of ${now.closed.toLocaleString('en-NG')} lots`,
      ),
      kpi('bidsPerLot', now.bidsPerLot, before?.bidsPerLot ?? null),
      kpi('unsoldLots', now.unsold, before?.unsold ?? null),
      kpi(
        'relistSold',
        ratioPercent(relistNow.sold, relistNow.closed),
        range.previous
          ? ratioPercent(relistBefore.sold, relistBefore.closed)
          : null,
        `${relistNow.closed.toLocaleString('en-NG')} relists closed`,
      ),
    ],
    chart: bucketChart(
      range,
      days.map((d) => ({
        day: d.day,
        values: { sold: n(d.sold), unsold: n(d.closed) - n(d.sold) },
      })),
      {
        title: `Lots closed by ${range.group}`,
        subtitle: 'Sold and unsold lots, by the day they closed',
        kind: 'stacked',
        format: 'count',
        series: [
          { key: 'sold', label: 'Sold' },
          { key: 'unsold', label: 'Unsold' },
        ],
      },
    ),
    tables: [
      table({
        id: 'run-times',
        title: 'By run time',
        subtitle: 'How long the lot was open for bids',
        columns: [
          { key: 'name', label: 'Run time', format: 'text' },
          { key: 'closed', label: 'Lots closed', format: 'count' },
          { key: 'sold', label: 'Sold', format: 'count' },
          { key: 'sellThrough', label: 'Sell-through', format: 'percent' },
          { key: 'bidsPerLot', label: 'Bids per lot', format: 'count' },
          { key: 'averageHammer', label: 'Avg hammer', format: 'money' },
        ],
        rows: runRows,
        totals:
          runRows.length > 1
            ? {
                name: 'All run times',
                closed: now.closed,
                sold: now.sold,
                sellThrough: now.sellThrough,
                bidsPerLot: now.bidsPerLot,
                averageHammer: now.averageHammer,
              }
            : null,
      }),
      table({
        id: 'categories',
        title: 'By category',
        subtitle: 'Where lots go unsold',
        columns: [
          { key: 'name', label: 'Category', format: 'text' },
          { key: 'closed', label: 'Lots closed', format: 'count' },
          { key: 'sold', label: 'Sold', format: 'count' },
          { key: 'unsold', label: 'Unsold', format: 'count' },
          { key: 'sellThrough', label: 'Sell-through', format: 'percent' },
          { key: 'bidsPerLot', label: 'Bids per lot', format: 'count' },
        ],
        rows: categoryRows,
        totals: categoryRows.length
          ? {
              name: 'All categories',
              closed: now.closed,
              sold: now.sold,
              unsold: now.unsold,
              sellThrough: now.sellThrough,
              bidsPerLot: now.bidsPerLot,
            }
          : null,
      }),
      table({
        id: 'watched-unsold',
        title: 'Most-watched unsold lots',
        subtitle: 'Buyers saved these but nobody bid · check price and photos',
        columns: [
          { key: 'lot', label: 'Lot', format: 'text' },
          { key: 'title', label: 'Item', format: 'text' },
          { key: 'closedOn', label: 'Closed', format: 'text' },
          { key: 'watchers', label: 'Watchers', format: 'count' },
          { key: 'retail', label: 'Retail', format: 'money' },
        ],
        rows: watched.map((w) => ({
          id: w.id,
          cells: {
            lot: w.lotNumber,
            title: w.title,
            closedOn: w.closedOn,
            watchers: n(w.watchers),
            retail: n(w.retail),
          },
        })),
      }),
      table({
        id: 'relists',
        title: 'Relists and how they ended',
        subtitle: 'Relisted lots that closed in the period',
        columns: [
          { key: 'name', label: 'Relist', format: 'text' },
          { key: 'closed', label: 'Closed', format: 'count' },
          { key: 'sold', label: 'Sold', format: 'count' },
          { key: 'unsold', label: 'Unsold again', format: 'count' },
          { key: 'sellThrough', label: 'Sell-through', format: 'percent' },
          { key: 'gmv', label: 'GMV', format: 'money' },
        ],
        rows: relists
          .filter((r) => r.closed > 0n)
          .map((r) => ({
            id: r.kind,
            cells: {
              name: relistLabels[r.kind] ?? r.kind,
              closed: n(r.closed),
              sold: n(r.sold),
              unsold: n(r.closed) - n(r.sold),
              sellThrough: ratioPercent(n(r.sold), n(r.closed)),
              gmv: n(r.gmv),
            },
          })),
      }),
    ],
    heatmap: null,
  };
}
