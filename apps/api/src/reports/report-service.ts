import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  averageNaira,
  bucketLabel,
  bucketOf,
  canOpenReport,
  describeReport,
  ratioPercent,
  reportBuckets,
  reportDrillSchema,
  reportIds,
  reportPermission,
  reportFilters,
  reportQuerySchema,
  reportResponseSchema,
  reportsOverviewSchema,
  resolveReportRange,
  watDay,
  wholeMonths,
  type ReportChart,
  type ReportId,
  type ReportQuery,
  type ReportRange,
  type ReportTable,
} from '@auction-ng/shared';
import { z } from 'zod';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import { Prisma } from '../generated/prisma/client';
import { LotSetupBase, parseInput, type Tx } from '../lot-setup/lot-setup-base';
import { auctionsReport } from './report-auctions';
import { reportCard } from './report-cards';
import { buyersReport } from './report-buyers';
import { financeReport } from './report-finance';
import { inventoryReport } from './report-inventory';
import { kpi, n, type ReportBody, type ReportContext } from './report-kit';
import { operationsReport } from './report-operations';
import { supportReport } from './report-support';

// Insights › Reports (2026-12-10). Every figure comes from the aggregates the
// analytics job refreshes (report_lots_daily is built from the same lot facts
// as metrics_daily, in the same transaction), never from bids, the ledger or
// invoices at request time. Read-only.

type Totals = {
  closed: bigint;
  sold: bigint;
  gmv: bigint;
  retail: bigint;
  bids: bigint;
};
const zero = (): Totals => ({
  closed: 0n,
  sold: 0n,
  gmv: 0n,
  retail: 0n,
  bids: 0n,
});
const add = (a: Totals, b: Totals): Totals => ({
  closed: a.closed + b.closed,
  sold: a.sold + b.sold,
  gmv: a.gmv + b.gmv,
  retail: a.retail + b.retail,
  bids: a.bids + b.bids,
});
const SALE_RULE = 'a sale counts on the day its lot closed (WAT)';
const drillParams = z
  .object({ kind: z.enum(['category', 'location']), id: z.uuid() })
  .strict();

/** The sales figures a set of totals gives, as the report shows them. */
export function salesFigures(t: Totals) {
  const gmv = n(t.gmv);
  const sold = n(t.sold);
  return {
    gmv,
    sold,
    closed: n(t.closed),
    sellThrough: ratioPercent(sold, n(t.closed)),
    averageHammer: averageNaira(gmv, sold),
    recovery: ratioPercent(gmv, n(t.retail)),
    bidsPerLot:
      t.closed > 0n ? Math.round((n(t.bids) / n(t.closed)) * 10) / 10 : null,
  };
}

export class ReportService extends LotSetupBase {
  /** Opens a report for this person, or refuses. Returns their permissions. */
  private async open(tx: Tx, who: AuthIdentity, report: ReportId) {
    const { permissions } = await staffAccess(tx, who.user.id);
    if (!canOpenReport(report, permissions))
      throw new ForbiddenException(
        'Your account does not have permission to open this report. Ask an admin for access.',
      );
    await this.staff.actor(tx, who, reportPermission[report] as never);
    return permissions as string[];
  }

  private async metricsAt(tx: Tx) {
    const [row] = await tx.$queryRaw<{ metricsAt: Date | null }[]>`
      SELECT metrics_at AS "metricsAt" FROM analytics_snapshots WHERE id = 1`;
    return row?.metricsAt ?? null;
  }

  /** Top-level categories and every category under each. */
  private async categoryTree(tx: Tx) {
    return tx.$queryRaw<{ id: string; name: string; members: string[] }[]>`
      WITH RECURSIVE tree AS (
        SELECT id, id AS root FROM categories WHERE parent_id IS NULL
        UNION ALL
        SELECT c.id, t.root FROM categories c JOIN tree t ON c.parent_id = t.id
      )
      SELECT r.id::text AS id, r.name, array_agg(t.id::text) AS members
      FROM tree t JOIN categories r ON r.id = t.root
      GROUP BY r.id, r.name, r.sort_order
      ORDER BY r.sort_order, r.name`;
  }
  private async locations(tx: Tx) {
    return tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, name FROM locations ORDER BY name`;
  }

  private filterSql(q: ReportQuery, members: string[] | null) {
    const parts: Prisma.Sql[] = [];
    if (q.location !== 'all')
      parts.push(Prisma.sql`AND location_id = ${q.location}::uuid`);
    if (members)
      parts.push(Prisma.sql`AND category_id = ANY(${members}::uuid[])`);
    return parts.length ? Prisma.join(parts, ' ') : Prisma.empty;
  }

  private async lotDays(tx: Tx, from: string, to: string, filter: Prisma.Sql) {
    return tx.$queryRaw<({ day: string } & Totals)[]>`
      SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(closed)::bigint AS closed,
        sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv,
        sum(retail_sold)::bigint AS retail, sum(bids)::bigint AS bids
      FROM report_lots_daily
      WHERE day BETWEEN ${from}::date AND ${to}::date ${filter}
      GROUP BY day`;
  }

  private gmvChart(
    range: ReportRange,
    days: ({ day: string } & Totals)[],
    title: string,
  ): ReportChart {
    const current = new Map<string, bigint>();
    const before = new Map<string, bigint>();
    const prevStarts = range.previous
      ? reportBuckets(range.previous.from, range.previous.to, range.group)
      : [];
    const starts = reportBuckets(range.from, range.to, range.group);
    for (const d of days) {
      if (d.day >= range.from && d.day <= range.to) {
        const key = bucketOf(d.day, range.group);
        current.set(key, (current.get(key) ?? 0n) + d.gmv);
      } else if (
        range.previous &&
        d.day >= range.previous.from &&
        d.day <= range.previous.to
      ) {
        const key = bucketOf(d.day, range.group);
        before.set(key, (before.get(key) ?? 0n) + d.gmv);
      }
    }
    return {
      title,
      subtitle: range.previous
        ? 'solid = this period, dashed = the period it is compared with'
        : 'GMV per ' + range.group,
      kind: 'bars',
      format: 'money',
      series: [{ key: 'gmv', label: 'GMV' }],
      points: starts.map((bucket, i) => {
        const prevKey = prevStarts[i];
        return {
          bucket,
          label: bucketLabel(bucket, range.group),
          values: { gmv: n(current.get(bucket) ?? 0n) },
          previous: range.previous
            ? { gmv: prevKey ? n(before.get(prevKey) ?? 0n) : 0 }
            : null,
        };
      }),
    };
  }

  /** Sales and Auctions read the old address; every report shares this. */
  async sales(who: AuthIdentity, input: unknown) {
    return this.report(who, 'sales', input);
  }

  async report(who: AuthIdentity, report: unknown, input: unknown) {
    const id = parseInput(z.enum(reportIds), report);
    const q = parseInput(reportQuerySchema, input);
    return this.db.$transaction(
      async (tx) =>
        this.build(tx, await this.open(tx, who, id), id, q, new Date()),
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * The report as this staff member would see it now, for background
   * exports: their current permissions decide, not the ones they had when
   * they asked. Refuses if they can no longer open it.
   */
  async reportFor(userId: string, id: ReportId, q: ReportQuery) {
    return this.db.$transaction(
      async (tx) => {
        const { permissions } = await staffAccess(tx, userId);
        if (!canOpenReport(id, permissions))
          throw new ForbiddenException(
            'You no longer have permission to open this report.',
          );
        return this.build(tx, permissions as string[], id, q, new Date());
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async build(
    tx: Tx,
    permissions: string[],
    id: ReportId,
    q: ReportQuery,
    now: Date,
  ) {
    const metricsAt = await this.metricsAt(tx);
    const tree = await this.categoryTree(tx);
    const locations = await this.locations(tx);
    const use = reportFilters[id];
    const scoped: ReportQuery = {
      ...q,
      location: use.location ? q.location : 'all',
      category: use.category ? q.category : 'all',
    };
    const chosen =
      scoped.category === 'all'
        ? null
        : (tree.find((c) => c.id === scoped.category) ?? null);
    if (scoped.category !== 'all' && !chosen)
      throw new NotFoundException('That category no longer exists.');
    const location =
      scoped.location === 'all'
        ? null
        : (locations.find((l) => l.id === scoped.location) ?? null);
    if (scoped.location !== 'all' && !location)
      throw new NotFoundException('That location no longer exists.');
    const today = watDay(now);
    const resolved = resolveReportRange(scoped, now);
    const range = id === 'finance' ? wholeMonths(resolved, today) : resolved;
    const c: ReportContext = {
      tx,
      q: scoped,
      range,
      earliest:
        range.previous && range.previous.from < range.from
          ? range.previous.from
          : range.from,
      metricsAt,
      now,
      today,
      permissions,
      categories: tree,
      locations,
      members: chosen?.members ?? null,
      filter: this.filterSql(scoped, chosen?.members ?? null),
    };
    const body = await this.builders[id](c);
    return reportResponseSchema.parse({
      report: id,
      status: metricsAt ? 'ready' : 'preparing',
      updatedAt: metricsAt?.toISOString() ?? null,
      range: {
        from: range.from,
        to: range.to,
        previousFrom: range.previous?.from ?? null,
        previousTo: range.previous?.to ?? null,
        group: range.group,
        groups: range.groups,
      },
      description: describeReport(
        range,
        scoped.compare,
        {
          location: use.location ? (location?.name ?? null) : undefined,
          category: chosen?.name ?? null,
        },
        body.rule,
      ),
      filters: {
        locations: use.location ? locations : [],
        categories: use.category
          ? tree.map((t) => ({ id: t.id, name: t.name }))
          : [],
      },
      kpis: body.kpis,
      chart: body.chart,
      tables: body.tables,
      heatmap: body.heatmap,
    });
  }

  private readonly builders: Record<
    ReportId,
    (c: ReportContext) => Promise<ReportBody>
  > = {
    sales: (c) => this.salesBody(c),
    auctions: auctionsReport,
    inventory: inventoryReport,
    buyers: buyersReport,
    finance: financeReport,
    operations: operationsReport,
    support: supportReport,
  };

  private async salesBody(c: ReportContext): Promise<ReportBody> {
    const { tx, range, metricsAt, filter } = c;
    const tree = c.categories;
    const locations = c.locations;
    const chosen =
      c.q.category === 'all'
        ? null
        : (tree.find((t) => t.id === c.q.category) ?? null);
    const days = metricsAt
      ? await this.lotDays(tx, c.earliest, range.to, filter)
      : [];
    const sum = (from: string, to: string) =>
      days
        .filter((d) => d.day >= from && d.day <= to)
        .reduce((a, d) => add(a, d), zero());
    const now = salesFigures(sum(range.from, range.to));
    const before = range.previous
      ? salesFigures(sum(range.previous.from, range.previous.to))
      : null;

    const byCategory = metricsAt
      ? await tx.$queryRaw<({ id: string } & Totals)[]>`
          SELECT category_id::text AS id, sum(closed)::bigint AS closed,
            sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv,
            sum(retail_sold)::bigint AS retail, sum(bids)::bigint AS bids
          FROM report_lots_daily
          WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${filter}
          GROUP BY category_id`
      : [];
    const rootOf = new Map<string, string>();
    for (const c of tree) for (const m of c.members) rootOf.set(m, c.id);
    const perRoot = new Map<string, Totals>();
    for (const r of byCategory) {
      const root = rootOf.get(r.id) ?? r.id;
      perRoot.set(root, add(perRoot.get(root) ?? zero(), r));
    }
    const categoryRows = tree
      .filter((c) => perRoot.has(c.id))
      .map((c) => {
        const f = salesFigures(perRoot.get(c.id) ?? zero());
        return {
          id: c.id,
          cells: {
            name: c.name,
            gmv: f.gmv,
            sold: f.sold,
            sellThrough: f.sellThrough,
            averageHammer: f.averageHammer,
            recovery: f.recovery,
            share: ratioPercent(f.gmv, now.gmv),
          },
        };
      })
      .sort((a, b) => Number(b.cells.gmv) - Number(a.cells.gmv));
    const categoryTable: ReportTable = {
      id: 'categories',
      title: 'By category',
      subtitle: 'Click a row to see its own trend and top lots',
      columns: [
        { key: 'name', label: 'Category', format: 'text' },
        { key: 'gmv', label: 'GMV', format: 'money' },
        { key: 'sold', label: 'Lots sold', format: 'count' },
        { key: 'sellThrough', label: 'Sell-through', format: 'percent' },
        { key: 'averageHammer', label: 'Avg hammer', format: 'money' },
        { key: 'recovery', label: 'Recovery', format: 'percent' },
        {
          key: 'share',
          label: 'Share of GMV',
          format: 'percent',
          share: true,
        },
      ],
      rows: categoryRows,
      totals: categoryRows.length
        ? {
            name: chosen ? chosen.name : 'All categories',
            gmv: now.gmv,
            sold: now.sold,
            sellThrough: now.sellThrough,
            averageHammer: now.averageHammer,
            recovery: now.recovery,
            share: now.gmv > 0 ? 100 : null,
          }
        : null,
      drill: 'category',
      note: null,
    };

    const byLocation = metricsAt
      ? await tx.$queryRaw<({ id: string } & Totals)[]>`
          SELECT location_id::text AS id, sum(closed)::bigint AS closed,
            sum(sold)::bigint AS sold, sum(gmv)::bigint AS gmv,
            sum(retail_sold)::bigint AS retail, sum(bids)::bigint AS bids
          FROM report_lots_daily
          WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${filter}
          GROUP BY location_id`
      : [];
    const locationName = new Map(locations.map((l) => [l.id, l.name]));
    const locationRows = byLocation
      .map((r) => {
        const f = salesFigures(r);
        return {
          id: r.id,
          cells: {
            name: locationName.get(r.id) ?? 'Removed location',
            gmv: f.gmv,
            sold: f.sold,
            sellThrough: f.sellThrough,
            recovery: f.recovery,
          },
        };
      })
      .sort((a, b) => Number(b.cells.gmv) - Number(a.cells.gmv));
    const locationTable: ReportTable = {
      id: 'locations',
      title: 'By location',
      subtitle: 'Where the sold lots were collected from',
      columns: [
        { key: 'name', label: 'Location', format: 'text' },
        { key: 'gmv', label: 'GMV', format: 'money' },
        { key: 'sold', label: 'Lots', format: 'count' },
        { key: 'sellThrough', label: 'Sell-through', format: 'percent' },
        { key: 'recovery', label: 'Recovery', format: 'percent' },
      ],
      rows: locationRows,
      totals:
        locationRows.length > 1
          ? {
              name: 'All locations',
              gmv: now.gmv,
              sold: now.sold,
              sellThrough: now.sellThrough,
              recovery: now.recovery,
            }
          : null,
      drill: 'location',
      note: await this.locationNote(
        tx,
        range.to,
        new Set(byLocation.map((r) => r.id)),
      ),
    };

    const heat = metricsAt
      ? await tx.$queryRaw<
          { weekday: number; block: number; closed: bigint; bids: bigint }[]
        >`
          SELECT (extract(isodow FROM day)::int - 1) AS weekday, block::int AS block,
            sum(closed)::bigint AS closed, sum(bids)::bigint AS bids
          FROM report_lots_daily
          WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${filter}
          GROUP BY 1, 2`
      : [];

    return {
      rule: SALE_RULE,
      kpis: [
        kpi('gmv', now.gmv, before?.gmv ?? null),
        kpi(
          'lotsSold',
          now.sold,
          before?.sold ?? null,
          now.sellThrough === null ? null : `${now.sellThrough}% sell-through`,
        ),
        kpi('averageHammer', now.averageHammer, before?.averageHammer ?? null),
        kpi(
          'recoveryRate',
          now.recovery,
          before?.recovery ?? null,
          'hammer ÷ retail',
        ),
      ],
      chart: this.gmvChart(range, days, `GMV by ${range.group}`),
      tables: [categoryTable, locationTable],
      heatmap: {
        title: 'When lots get the most bids',
        subtitle:
          'Average bids per lot by the day and time the lot ended · helps choose run times',
        ...heatmap(heat),
      },
    };
  }

  /** Locations opening after the report ends, so empty rows are explained. */
  private async locationNote(tx: Tx, to: string, seen: Set<string>) {
    const opening = await tx.$queryRaw<
      { id: string; name: string; opensOn: Date }[]
    >`
      SELECT id::text AS id, name, opens_on AS "opensOn" FROM locations
      WHERE archived_at IS NULL AND opens_on IS NOT NULL AND opens_on > ${to}::date
      ORDER BY opens_on LIMIT 3`;
    const fresh = opening.filter((l) => !seen.has(l.id));
    if (!fresh.length) return null;
    const date = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
    });
    return fresh
      .map(
        (l) =>
          `${l.name} opens ${date.format(l.opensOn)} and will appear here once it has sales.`,
      )
      .join(' ');
  }

  /** One category's or location's trend and its top lots. */
  async drill(who: AuthIdentity, params: unknown, input: unknown) {
    const p = parseInput(drillParams, params);
    const q = parseInput(reportQuerySchema, input);
    const range = resolveReportRange(q);
    return this.db.$transaction(
      async (tx) => {
        await this.open(tx, who, 'sales');
        const metricsAt = await this.metricsAt(tx);
        let name: string;
        let members: string[] | null = null;
        let scoped: ReportQuery;
        if (p.kind === 'category') {
          const c = (await this.categoryTree(tx)).find((x) => x.id === p.id);
          if (!c)
            throw new NotFoundException('That category no longer exists.');
          name = c.name;
          members = c.members;
          scoped = { ...q, category: 'all' };
        } else {
          const l = (await this.locations(tx)).find((x) => x.id === p.id);
          if (!l)
            throw new NotFoundException('That location no longer exists.');
          name = l.name;
          scoped = { ...q, location: p.id };
          if (q.category !== 'all') {
            const c = (await this.categoryTree(tx)).find(
              (x) => x.id === q.category,
            );
            members = c?.members ?? [];
          }
        }
        const filter = this.filterSql(scoped, members);
        const earliest =
          range.previous && range.previous.from < range.from
            ? range.previous.from
            : range.from;
        const days = metricsAt
          ? await this.lotDays(tx, earliest, range.to, filter)
          : [];
        const lotFilter: Prisma.Sql[] = [];
        if (scoped.location !== 'all')
          lotFilter.push(
            Prisma.sql`AND location_id = ${scoped.location}::uuid`,
          );
        if (members)
          lotFilter.push(Prisma.sql`AND category_id = ANY(${members}::uuid[])`);
        const top = metricsAt
          ? await tx.$queryRaw<
              {
                id: string;
                lotNumber: string;
                title: string;
                closedOn: string;
                hammer: bigint;
                retail: bigint;
                bids: bigint;
              }[]
            >`
              SELECT id::text AS id, lot_number AS "lotNumber", title,
                to_char(closed_day, 'YYYY-MM-DD') AS "closedOn",
                hammer, retail, accepted AS bids
              FROM analytics_lot_facts
              WHERE won AND closed_day BETWEEN ${range.from}::date AND ${range.to}::date
                ${lotFilter.length ? Prisma.join(lotFilter, ' ') : Prisma.empty}
              ORDER BY hammer DESC, id LIMIT 10`
          : [];
        return reportDrillSchema.parse({
          kind: p.kind,
          id: p.id,
          name,
          chart: this.gmvChart(range, days, `${name} · GMV by ${range.group}`),
          topLots: top.map((t) => ({
            id: t.id,
            lotNumber: t.lotNumber,
            title: t.title,
            closedOn: t.closedOn,
            hammerKobo: n(t.hammer),
            retailKobo: n(t.retail),
            bids: n(t.bids),
          })),
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** The Reports page: one card per report this person may open. */
  async overview(who: AuthIdentity) {
    return this.db.$transaction(
      async (tx) => {
        const { permissions } = await staffAccess(tx, who.user.id);
        const list = permissions as string[];
        const allowed = reportIds.filter((r) => canOpenReport(r, list));
        if (!allowed.length)
          throw new ForbiddenException(
            'Your account does not have permission to open reports. Ask an admin for access.',
          );
        const first = allowed[0] as ReportId;
        await this.staff.actor(tx, who, reportPermission[first] as never);
        const metricsAt = await this.metricsAt(tx);
        const range = resolveReportRange(
          reportQuerySchema.parse({ period: 'last12m', group: 'month' }),
        );
        const cards = [];
        for (const report of allowed)
          cards.push({
            report,
            available: true,
            ...(await reportCard(tx, report, range, !!metricsAt)),
          });
        return reportsOverviewSchema.parse({
          updatedAt: metricsAt?.toISOString() ?? null,
          cards,
          canManage: list.includes('reports.manage'),
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

const dayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
const blockNames = [
  'midnight–3am',
  '3–6am',
  '6–9am',
  '9am–noon',
  'noon–3pm',
  '3–6pm',
  '6–9pm',
  '9pm–midnight',
];
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** Average bids per lot in each weekday × block cell, plus a takeaway. */
export function heatmap(
  rows: { weekday: number; block: number; closed: bigint; bids: bigint }[],
) {
  const cells: (number | null)[][] = Array.from({ length: 7 }, () =>
    Array.from({ length: 8 }, () => null),
  );
  const blockTotals = Array.from({ length: 8 }, () => ({ closed: 0, bids: 0 }));
  for (const r of rows) {
    const closed = Number(r.closed);
    const bids = Number(r.bids);
    const row = cells[r.weekday];
    if (!row || r.block < 0 || r.block > 7 || closed === 0) continue;
    row[r.block] = Math.round((bids / closed) * 10) / 10;
    const t = blockTotals[r.block];
    if (t) {
      t.closed += closed;
      t.bids += bids;
    }
  }
  let best: { weekday: number; block: number; value: number } | null = null;
  cells.forEach((row, weekday) =>
    row.forEach((value, block) => {
      if (value !== null && (!best || value > best.value))
        best = { weekday, block, value };
    }),
  );
  const averages = blockTotals.map((t) =>
    t.closed ? t.bids / t.closed : null,
  );
  let weakest: number | null = null;
  averages.forEach((v, i) => {
    if (v === null) return;
    const current = weakest === null ? null : averages[weakest];
    if (current === null || current === undefined || v < current) weakest = i;
  });
  const top = best as { weekday: number; block: number; value: number } | null;
  const takeaway = top
    ? `${dayNames[top.weekday]} ${blockNames[top.block]} gets the most bids (${top.value} a lot).` +
      (weakest !== null && weakest !== top.block
        ? ` ${capital(blockNames[weakest] ?? '')} is the weakest time for a lot to end.`
        : '')
    : null;
  return { cells, takeaway };
}
