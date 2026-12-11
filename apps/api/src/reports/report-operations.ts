import { ratioPercent } from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import {
  bucketChart,
  inRange,
  kpi,
  lagosEnd,
  lagosStart,
  n,
  perOne,
  table,
  type ReportBody,
  type ReportContext,
} from './report-kit';

// Operations report: pickups from the storage cases (one per collected-in-
// person item, with its free-collection and review dates) and intake from
// report_intake_daily. Deliveries are left out until they are recorded.

type Day = {
  day: string;
  collected: bigint;
  onTime: bigint;
};

export async function operationsReport(c: ReportContext): Promise<ReportBody> {
  const { tx, range } = c;
  const at = (column: string) =>
    c.q.location !== 'all'
      ? Prisma.sql`AND ${Prisma.raw(column)} = ${c.q.location}::uuid`
      : Prisma.empty;
  const start = lagosStart(c.earliest);
  const end = lagosEnd(range.to);

  const days = await tx.$queryRaw<Day[]>`
    SELECT to_char((collected_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS day,
      count(*)::bigint AS collected,
      count(*) FILTER (WHERE collected_at <= original_due_at)::bigint AS "onTime"
    FROM pickup_storage_cases
    WHERE collected_at >= ${start} AND collected_at < ${end} ${at('location_id')}
    GROUP BY 1`;
  const noShowDays = await tx.$queryRaw<{ day: string; items: bigint }[]>`
    SELECT to_char((review_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS day,
      count(*)::bigint AS items
    FROM pickup_storage_cases
    WHERE review_at >= ${start} AND review_at < ${end} AND review_at <= ${c.now}
      AND (collected_at IS NULL OR collected_at > review_at) ${at('location_id')}
    GROUP BY 1`;
  const intakeDays = c.metricsAt
    ? await tx.$queryRaw<{ day: string; lots: bigint }[]>`
        SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(lots)::bigint AS lots
        FROM report_intake_daily
        WHERE day BETWEEN ${c.earliest}::date AND ${range.to}::date ${at('location_id')}
        GROUP BY day`
    : [];
  const sumIn = <T extends { day: string }>(
    rows: T[],
    r: { from: string; to: string },
    pick: (row: T) => bigint,
  ) =>
    rows.filter((x) => inRange(x.day, r)).reduce((a, x) => a + n(pick(x)), 0);
  const figures = (r: { from: string; to: string }) => {
    const collected = sumIn(days, r, (d) => d.collected);
    return {
      collected,
      onTime: ratioPercent(
        sumIn(days, r, (d) => d.onTime),
        collected,
      ),
      noShows: sumIn(noShowDays, r, (d) => d.items),
      intake: sumIn(intakeDays, r, (d) => d.lots),
    };
  };
  const now = figures(range);
  const before = range.previous ? figures(range.previous) : null;

  const hubs = await tx.$queryRaw<
    {
      id: string;
      name: string;
      collected: bigint;
      onTime: bigint;
      days: number | null;
      noShows: bigint;
      waiting: bigint;
    }[]
  >`
    SELECT l.id::text AS id, l.name,
      count(*) FILTER (WHERE s.collected_at >= ${lagosStart(range.from)} AND s.collected_at < ${end})::bigint AS collected,
      count(*) FILTER (WHERE s.collected_at >= ${lagosStart(range.from)} AND s.collected_at < ${end}
        AND s.collected_at <= s.original_due_at)::bigint AS "onTime",
      avg(extract(epoch FROM s.collected_at - s.ready_at) / 86400)
        FILTER (WHERE s.collected_at >= ${lagosStart(range.from)} AND s.collected_at < ${end})::float AS days,
      count(*) FILTER (WHERE s.review_at >= ${lagosStart(range.from)} AND s.review_at < ${end}
        AND s.review_at <= ${c.now} AND (s.collected_at IS NULL OR s.collected_at > s.review_at))::bigint AS "noShows",
      count(*) FILTER (WHERE s.collected_at IS NULL)::bigint AS waiting
    FROM pickup_storage_cases s JOIN locations l ON l.id = s.location_id
    WHERE true ${at('s.location_id')}
    GROUP BY l.id, l.name
    ORDER BY collected DESC, l.name`;

  const staff = await tx.$queryRaw<
    { id: string; name: string | null; lots: bigint; handed: bigint }[]
  >`
    WITH intake AS (
      SELECT staff_id, sum(lots)::bigint AS lots FROM report_intake_daily
      WHERE day BETWEEN ${range.from}::date AND ${range.to}::date ${at('location_id')}
      GROUP BY staff_id
    ), handed AS (
      SELECT r.staff_id, count(i.invoice_line_id)::bigint AS handed
      FROM pickup_collection_receipts r
      JOIN pickup_collection_items i ON i.receipt_id = r.id
      JOIN pickup_visits v ON v.id = r.visit_id
      WHERE r.created_at >= ${lagosStart(range.from)} AND r.created_at < ${end} ${at('v.location_id')}
      GROUP BY r.staff_id
    )
    SELECT COALESCE(a.staff_id, b.staff_id)::text AS id, u.name,
      COALESCE(a.lots, 0)::bigint AS lots, COALESCE(b.handed, 0)::bigint AS handed
    FROM intake a FULL JOIN handed b ON b.staff_id = a.staff_id
    LEFT JOIN users u ON u.id = COALESCE(a.staff_id, b.staff_id)
    ORDER BY lots DESC, handed DESC LIMIT 20`;
  const staffLots = staff.reduce((a, s) => a + n(s.lots), 0);

  return {
    rule: 'a pickup counts on the day it was collected (WAT)',
    kpis: [
      kpi(
        'collectedOnTime',
        now.onTime,
        before?.onTime ?? null,
        `of ${now.collected.toLocaleString('en-NG')} items`,
      ),
      kpi('noShows', now.noShows, before?.noShows ?? null),
      kpi('itemsCollected', now.collected, before?.collected ?? null),
      kpi('lotsIntake', now.intake, before?.intake ?? null),
    ],
    chart: bucketChart(
      range,
      days.map((d) => ({
        day: d.day,
        values: {
          onTime: n(d.onTime),
          late: n(d.collected) - n(d.onTime),
        },
      })),
      {
        title: `Pickups by ${range.group}`,
        subtitle: 'Items collected within their free 5 working days, and after',
        kind: 'stacked',
        format: 'count',
        series: [
          { key: 'onTime', label: 'On time' },
          { key: 'late', label: 'Late' },
        ],
      },
    ),
    tables: [
      table({
        id: 'hubs',
        title: 'By pickup location',
        subtitle: 'Collections in the period · waiting is a current count',
        columns: [
          { key: 'name', label: 'Location', format: 'text' },
          { key: 'collected', label: 'Collected', format: 'count' },
          { key: 'onTime', label: 'On time', format: 'percent' },
          { key: 'days', label: 'Avg days to collect', format: 'days' },
          { key: 'noShows', label: 'No-shows', format: 'count' },
          { key: 'waiting', label: 'Waiting now', format: 'count' },
        ],
        rows: hubs.map((h) => ({
          id: h.id,
          cells: {
            name: h.name,
            collected: n(h.collected),
            onTime: ratioPercent(n(h.onTime), n(h.collected)),
            days: h.days === null ? null : perOne(h.days, 1),
            noShows: n(h.noShows),
            waiting: n(h.waiting),
          },
        })),
      }),
      table({
        id: 'staff',
        title: 'Staff activity',
        subtitle:
          'Lots each person added, and items they handed over at a desk',
        columns: [
          { key: 'name', label: 'Staff member', format: 'text' },
          { key: 'lots', label: 'Lots added', format: 'count' },
          {
            key: 'share',
            label: 'Share of lots',
            format: 'percent',
            share: true,
          },
          { key: 'handed', label: 'Items handed over', format: 'count' },
        ],
        rows: staff.map((s) => ({
          id: s.id,
          cells: {
            name: s.name ?? 'Added by the system',
            lots: n(s.lots),
            share: ratioPercent(n(s.lots), staffLots),
            handed: n(s.handed),
          },
        })),
      }),
    ],
    heatmap: null,
  };
}
