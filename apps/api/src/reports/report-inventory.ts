import {
  bucketLabel,
  compactNaira,
  ratioPercent,
  reportBuckets,
  shiftDay,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import {
  inRange,
  kpi,
  lagosEnd,
  lagosStart,
  n,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Inventory report: batch items (lot_costs) from the day their lot was
// created until they are sold, written off or relisted as a new lot. Items
// added without a batch have no cost and are not stock here. Read live from
// the inventory tables, which are small next to bids.

const ageBands = [
  { key: 'a30', label: '0–30 days', max: 30 },
  { key: 'a60', label: '31–60 days', max: 60 },
  { key: 'a90', label: '61–90 days', max: 90 },
  { key: 'a91', label: 'Over 90 days', max: Infinity },
] as const;

export async function inventoryReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range } = c;
  const lotFilter: Prisma.Sql[] = [];
  if (c.q.location !== 'all')
    lotFilter.push(Prisma.sql`AND l.location_id = ${c.q.location}::uuid`);
  if (c.members)
    lotFilter.push(Prisma.sql`AND l.category_id = ANY(${c.members}::uuid[])`);
  const where = lotFilter.length ? Prisma.join(lotFilter, ' ') : Prisma.empty;

  // Items in and out per Lagos day, for stock on any day.
  const flow = await tx.$queryRaw<
    {
      day: string;
      inItems: bigint;
      inCost: bigint;
      outItems: bigint;
      outCost: bigint;
    }[]
  >`
    WITH moves AS (
      SELECT (l.created_at AT TIME ZONE 'Africa/Lagos')::date AS day,
        1 AS items_in, c.unit_cost_kobo AS cost_in, 0 AS items_out, 0::bigint AS cost_out
      FROM lot_costs c JOIN lots l ON l.id = c.lot_id
      WHERE true ${where}
      UNION ALL
      SELECT (c.item_since AT TIME ZONE 'Africa/Lagos')::date, 0, 0, 1, c.unit_cost_kobo
      FROM lot_costs c JOIN lots l ON l.id = c.lot_id
      WHERE c.item_state <> 'unsold' ${where}
    )
    SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(items_in)::bigint AS "inItems",
      sum(cost_in)::bigint AS "inCost", sum(items_out)::bigint AS "outItems",
      sum(cost_out)::bigint AS "outCost"
    FROM moves GROUP BY day ORDER BY day`;
  const stockOn = (day: string) => {
    let items = 0;
    let cost = 0;
    for (const f of flow) {
      if (f.day > day) break;
      items += n(f.inItems) - n(f.outItems);
      cost += n(f.inCost) - n(f.outCost);
    }
    return { items, cost };
  };

  const [now] = await tx.$queryRaw<
    { items: bigint; cost: bigint; retail: bigint; age: number | null }[]
  >`
    SELECT count(*)::bigint AS items, COALESCE(sum(c.unit_cost_kobo), 0)::bigint AS cost,
      COALESCE(sum(l.retail_price_kobo), 0)::bigint AS retail,
      avg(extract(epoch FROM ${c.now}::timestamptz - l.created_at) / 86400)::float AS age
    FROM lot_costs c JOIN lots l ON l.id = c.lot_id
    WHERE c.item_state = 'unsold' ${where}`;
  const previousStock = range.previous ? stockOn(range.previous.to) : null;

  const writeOffs = await tx.$queryRaw<
    { day: string; items: bigint; cost: bigint }[]
  >`
    SELECT to_char((c.item_since AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS day,
      count(*)::bigint AS items, sum(c.unit_cost_kobo)::bigint AS cost
    FROM lot_costs c JOIN lots l ON l.id = c.lot_id
    WHERE c.item_state = 'written_off'
      AND c.item_since >= ${lagosStart(c.earliest)}
      AND c.item_since < ${lagosEnd(range.to)} ${where}
    GROUP BY 1`;
  const writtenOff = (r: { from: string; to: string }) =>
    writeOffs
      .filter((w) => inRange(w.day, r))
      .reduce(
        (a, w) => ({ items: a.items + n(w.items), cost: a.cost + n(w.cost) }),
        { items: 0, cost: 0 },
      );
  const woNow = writtenOff(range);
  const woBefore = range.previous ? writtenOff(range.previous) : null;

  const ageing = await tx.$queryRaw<
    {
      categoryId: string;
      age: number;
      items: bigint;
      cost: bigint;
    }[]
  >`
    SELECT l.category_id::text AS "categoryId",
      floor(extract(epoch FROM ${c.now}::timestamptz - l.created_at) / 86400)::int AS age,
      count(*)::bigint AS items, sum(c.unit_cost_kobo)::bigint AS cost
    FROM lot_costs c JOIN lots l ON l.id = c.lot_id
    WHERE c.item_state = 'unsold' ${where}
    GROUP BY 1, 2`;
  const rootOf = new Map<string, string>();
  for (const cat of c.categories)
    for (const m of cat.members) rootOf.set(m, cat.id);
  const byRoot = new Map<string, Record<string, number>>();
  for (const a of ageing) {
    const root = rootOf.get(a.categoryId) ?? a.categoryId;
    const row = byRoot.get(root) ?? {
      items: 0,
      cost: 0,
      a30: 0,
      a60: 0,
      a90: 0,
      a91: 0,
    };
    const band = ageBands.find((b) => a.age <= b.max) ?? ageBands[3];
    row.items = (row.items ?? 0) + n(a.items);
    row.cost = (row.cost ?? 0) + n(a.cost);
    row[band.key] = (row[band.key] ?? 0) + n(a.items);
    byRoot.set(root, row);
  }
  const ageRows = c.categories
    .filter((cat) => byRoot.has(cat.id))
    .map((cat) => {
      const cells: Record<string, string | number> = {
        name: cat.name,
        ...byRoot.get(cat.id),
      };
      return { id: cat.id, cells, items: byRoot.get(cat.id)?.items ?? 0 };
    })
    .sort((a, b) => b.items - a.items)
    .map(({ id, cells }) => ({ id, cells }));
  const ageTotals: Record<string, number> = {
    items: 0,
    cost: 0,
    a30: 0,
    a60: 0,
    a90: 0,
    a91: 0,
  };
  for (const r of byRoot.values())
    for (const k of Object.keys(ageTotals))
      ageTotals[k] = (ageTotals[k] ?? 0) + (r[k] ?? 0);

  const batchWhere =
    c.q.location !== 'all'
      ? Prisma.sql`AND b.location_id = ${c.q.location}::uuid`
      : Prisma.empty;
  const batches = await tx.$queryRaw<
    {
      id: string;
      code: string;
      name: string;
      supplierId: string;
      supplier: string;
      items: bigint;
      sold: bigint;
      writtenOff: bigint;
      cost: bigint;
      back: bigint;
    }[]
  >`
    SELECT b.id::text AS id, b.code, b.name, s.id::text AS "supplierId", s.name AS supplier,
      (SELECT count(*) FROM lot_costs c WHERE c.batch_id = b.id)::bigint AS items,
      (SELECT count(*) FROM lot_costs c WHERE c.batch_id = b.id AND c.item_state = 'sold')::bigint AS sold,
      (SELECT count(*) FROM lot_costs c WHERE c.batch_id = b.id AND c.item_state = 'written_off')::bigint AS "writtenOff",
      (b.cost_supplier_kobo + b.cost_transport_kobo + b.cost_customs_kobo + b.cost_other_kobo)::bigint AS cost,
      COALESCE(st.money_back_kobo, 0)::bigint AS back
    FROM batches b
    JOIN suppliers s ON s.id = b.supplier_id
    LEFT JOIN batch_stats st ON st.batch_id = b.id
    WHERE b.deleted_at IS NULL
      AND b.bought_on BETWEEN ${range.from}::date AND ${range.to}::date ${batchWhere}
    ORDER BY b.bought_on DESC, b.code`;
  const suppliers = new Map<
    string,
    {
      name: string;
      batches: number;
      items: number;
      sold: number;
      writtenOff: number;
      cost: number;
      back: number;
    }
  >();
  for (const b of batches) {
    const s = suppliers.get(b.supplierId) ?? {
      name: b.supplier,
      batches: 0,
      items: 0,
      sold: 0,
      writtenOff: 0,
      cost: 0,
      back: 0,
    };
    s.batches += 1;
    s.items += n(b.items);
    s.sold += n(b.sold);
    s.writtenOff += n(b.writtenOff);
    s.cost += n(b.cost);
    s.back += n(b.back);
    suppliers.set(b.supplierId, s);
  }

  const starts = reportBuckets(range.from, range.to, range.group);
  const points = starts.map((bucket, i) => {
    const next = starts[i + 1];
    const end = next ? shiftDay(next, -1) : range.to;
    const s = stockOn(end > c.today ? c.today : end);
    return {
      bucket,
      label: bucketLabel(bucket, range.group),
      values: { items: s.items },
      previous: null,
    };
  });

  return {
    rule: 'stock counts from the day its lot was created (WAT)',
    kpis: [
      kpi(
        'stockOnHand',
        n(now?.items),
        previousStock?.items ?? null,
        'retail ' + compactNaira(n(now?.retail)),
      ),
      kpi('stockAtCost', n(now?.cost), previousStock?.cost ?? null),
      kpi(
        'averageAge',
        now?.age == null ? null : Math.round(now.age * 10) / 10,
        null,
      ),
      kpi(
        'writeOffs',
        woNow.cost,
        woBefore?.cost ?? null,
        `${woNow.items.toLocaleString('en-NG')} items`,
      ),
    ],
    chart: {
      title: `Stock on hand by ${range.group}`,
      subtitle:
        'Batch items not yet sold, written off or relisted, at the end of each ' +
        range.group,
      kind: 'lines',
      format: 'count',
      series: [{ key: 'items', label: 'Items in stock' }],
      points,
    },
    tables: [
      table({
        id: 'ageing',
        title: 'Stock age by category',
        subtitle: 'Items on hand now, by days since their lot was created',
        columns: [
          { key: 'name', label: 'Category', format: 'text' },
          { key: 'items', label: 'Items', format: 'count' },
          ...ageBands.map((b) => ({
            key: b.key,
            label: b.label,
            format: 'count' as const,
          })),
          { key: 'cost', label: 'At cost', format: 'money' },
        ],
        rows: ageRows,
        totals:
          ageRows.length > 1 ? { name: 'All categories', ...ageTotals } : null,
      }),
      table({
        id: 'batches',
        title: 'Batch recovery',
        subtitle:
          'Batches bought in the period · money back so far against what they cost',
        columns: [
          { key: 'code', label: 'Batch', format: 'text' },
          { key: 'name', label: 'Name', format: 'text' },
          { key: 'supplier', label: 'Supplier', format: 'text' },
          { key: 'items', label: 'Items', format: 'count' },
          { key: 'sold', label: 'Sold', format: 'count' },
          { key: 'cost', label: 'Cost', format: 'money' },
          { key: 'back', label: 'Money back', format: 'money' },
          { key: 'recovery', label: 'Recovery', format: 'percent' },
        ],
        rows: batches.map((b) => ({
          id: b.id,
          cells: {
            code: b.code,
            name: b.name,
            supplier: b.supplier,
            items: n(b.items),
            sold: n(b.sold),
            cost: n(b.cost),
            back: n(b.back),
            recovery: ratioPercent(n(b.back), n(b.cost)),
          },
        })),
      }),
      table({
        id: 'suppliers',
        title: 'Supplier performance',
        subtitle: 'Batches bought in the period, by supplier',
        columns: [
          { key: 'name', label: 'Supplier', format: 'text' },
          { key: 'batches', label: 'Batches', format: 'count' },
          { key: 'items', label: 'Items', format: 'count' },
          { key: 'sellThrough', label: 'Sold', format: 'percent' },
          { key: 'writtenOff', label: 'Written off', format: 'count' },
          { key: 'cost', label: 'Cost', format: 'money' },
          { key: 'recovery', label: 'Recovery', format: 'percent' },
        ],
        rows: [...suppliers.entries()]
          .map(([id, s]) => ({
            id,
            cells: {
              name: s.name,
              batches: s.batches,
              items: s.items,
              sellThrough: ratioPercent(s.sold, s.items),
              writtenOff: s.writtenOff,
              cost: s.cost,
              recovery: ratioPercent(s.back, s.cost),
            },
          }))
          .sort((a, b) => b.cells.cost - a.cells.cost),
      }),
    ],
    heatmap: null,
  };
}
