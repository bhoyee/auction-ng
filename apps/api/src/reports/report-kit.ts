import {
  bucketLabel,
  bucketOf,
  fromLedgerKobo,
  reportBuckets,
  reportMetrics,
  type ReportChart,
  type ReportHeatmap,
  type ReportKpi,
  type ReportMetric,
  type ReportQuery,
  type ReportRange,
  type ReportTable,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { Tx } from '../lot-setup/lot-setup-base';

// Pieces every report is built from (Reports part 2, 2026-12-10).

/** Kobo or a count from the database, as a safe JavaScript number. */
export const n = (v: bigint | number | null | undefined) => {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  return v < 0n ? -fromLedgerKobo(-v) : fromLedgerKobo(v);
};

export function kpi(
  metric: ReportMetric,
  value: number | null,
  previous: number | null,
  note: string | null = null,
): ReportKpi {
  const d = reportMetrics[metric];
  return {
    metric,
    label: d.label,
    definition: d.definition,
    format: d.format,
    good: d.good,
    value,
    previous,
    note,
  };
}

/** Everything a report needs to know about the request. */
export type ReportContext = {
  tx: Tx;
  q: ReportQuery;
  range: ReportRange;
  /** Earliest day any figure needs (the comparison may start first). */
  earliest: string;
  metricsAt: Date | null;
  now: Date;
  today: string;
  permissions: readonly string[];
  categories: { id: string; name: string; members: string[] }[];
  locations: { id: string; name: string }[];
  /** Category ids in the chosen top-level category, or null for all. */
  members: string[] | null;
  /** `AND location_id = … AND category_id = ANY(…)` for the filters chosen. */
  filter: Prisma.Sql;
};
export type ReportBody = {
  kpis: ReportKpi[];
  chart: ReportChart;
  tables: ReportTable[];
  heatmap: ReportHeatmap | null;
  /** How a row is counted in time, for the header sentence. */
  rule: string;
};

export const inRange = (day: string, r: { from: string; to: string }) =>
  day >= r.from && day <= r.to;

/**
 * Sums day rows into the report's buckets, with the comparison period lined
 * up bucket for bucket underneath.
 */
export function bucketChart(
  range: ReportRange,
  rows: { day: string; values: Record<string, number> }[],
  chart: Omit<ReportChart, 'points' | 'subtitle'> & { subtitle?: string },
): ReportChart {
  const keys = chart.series.map((s) => s.key);
  const current = new Map<string, Record<string, number>>();
  const before = new Map<string, Record<string, number>>();
  const addTo = (
    map: Map<string, Record<string, number>>,
    key: string,
    values: Record<string, number>,
  ) => {
    const into = map.get(key) ?? {};
    for (const k of keys) into[k] = (into[k] ?? 0) + (values[k] ?? 0);
    map.set(key, into);
  };
  for (const row of rows) {
    if (inRange(row.day, range))
      addTo(current, bucketOf(row.day, range.group), row.values);
    else if (range.previous && inRange(row.day, range.previous))
      addTo(before, bucketOf(row.day, range.group), row.values);
  }
  const zeroes = () => Object.fromEntries(keys.map((k) => [k, 0]));
  const prevStarts = range.previous
    ? reportBuckets(range.previous.from, range.previous.to, range.group)
    : [];
  return {
    ...chart,
    subtitle:
      chart.subtitle ??
      (range.previous && chart.kind === 'bars'
        ? 'solid = this period, dashed = the period it is compared with'
        : 'per ' + range.group),
    points: reportBuckets(range.from, range.to, range.group).map(
      (bucket, i) => {
        const prevKey = prevStarts[i];
        return {
          bucket,
          label: bucketLabel(bucket, range.group),
          values: { ...zeroes(), ...current.get(bucket) },
          previous:
            range.previous && chart.kind === 'bars'
              ? { ...zeroes(), ...(prevKey ? before.get(prevKey) : {}) }
              : null,
        };
      },
    ),
  };
}

/** Lagos midnight starting this date, as an instant. */
export const lagosStart = (day: string) =>
  new Date(Date.parse(day + 'T00:00:00.000Z') - 3_600_000);
/** Lagos midnight after this date, as an instant. */
export const lagosEnd = (day: string) =>
  new Date(Date.parse(day + 'T00:00:00.000Z') + 86_400_000 - 3_600_000);

/** A one-decimal ratio, or null when there is nothing to divide by. */
export const perOne = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 10) / 10 : null;

export function table(
  t: Omit<ReportTable, 'totals' | 'drill' | 'note'> &
    Partial<Pick<ReportTable, 'totals' | 'drill' | 'note'>>,
): ReportTable {
  return { totals: null, drill: null, note: null, ...t };
}
