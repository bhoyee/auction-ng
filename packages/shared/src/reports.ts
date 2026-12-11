import { z } from 'zod';
import { shiftDay, watDay } from './admin-overview-schemas';

// Insights › Reports (2026-12-10). Every setting lives in the address so a
// report link shared on WhatsApp opens the same view. Dates are Lagos days
// (WAT, UTC+1, no daylight saving); weeks start on Monday.

export const reportIds = [
  'sales',
  'auctions',
  'inventory',
  'buyers',
  'finance',
  'operations',
  'support',
] as const;
export type ReportId = (typeof reportIds)[number];

export const reportPeriods = [
  '30d',
  'quarter',
  'this_year',
  'last12m',
  'custom',
] as const;
export type ReportPeriod = (typeof reportPeriods)[number];
export const reportGroups = ['day', 'week', 'month'] as const;
export type ReportGroup = (typeof reportGroups)[number];
export const reportCompares = ['none', 'prev_period', 'prev_year'] as const;
export type ReportCompare = (typeof reportCompares)[number];

export const reportPeriodLabels: Record<ReportPeriod, string> = {
  '30d': '30 days',
  quarter: 'Quarter',
  this_year: 'This year',
  last12m: 'Last 12 months',
  custom: 'Custom',
};
export const reportCompareLabels: Record<ReportCompare, string> = {
  none: 'No comparison',
  prev_period: 'period before',
  prev_year: 'year before',
};

const day = z.iso.date();
const filterId = z.union([z.literal('all'), z.uuid()]);
/** Longest custom range: five years of days. */
export const REPORT_MAX_DAYS = 366 * 5;

export const reportQuerySchema = z
  .object({
    period: z.enum(reportPeriods).default('last12m'),
    group: z.enum(reportGroups).optional(),
    compare: z.enum(reportCompares).default('prev_year'),
    location: filterId.default('all'),
    category: filterId.default('all'),
    from: day.optional(),
    to: day.optional(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.period !== 'custom') return;
    if (!q.from || !q.to)
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a start and an end date for a custom period.',
      });
    else if (q.from > q.to)
      ctx.addIssue({
        code: 'custom',
        message: 'The start date must be on or before the end date.',
      });
    else if (daysBetween(q.from, q.to) > REPORT_MAX_DAYS)
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a period of five years or less.',
      });
  });
export type ReportQueryInput = z.input<typeof reportQuerySchema>;
export type ReportQuery = z.output<typeof reportQuerySchema>;

/** Inclusive number of days from `from` to `to`. */
export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}
const monthStart = (d: string) => d.slice(0, 7) + '-01';
function addMonths(d: string, by: number) {
  const [y, m] = d.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}
/** Last day of the month that `month` (YYYY-MM) names. */
function monthEnd(month: string) {
  return shiftDay(addMonths(month + '-01', 1) + '-01', -1);
}
/**
 * The same date a year earlier. 29 February becomes 28 February, so the
 * year before a leap-year range is still a real range.
 */
export function shiftYear(d: string, by = -1) {
  const y = Number(d.slice(0, 4)) + by;
  const rest = d.slice(5);
  if (rest === '02-29') {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return `${y}-02-${leap ? '29' : '28'}`;
  }
  return `${y}-${rest}`;
}
const isMonthAligned = (from: string, to: string) =>
  from.endsWith('-01') && to === monthEnd(to.slice(0, 7));

export type ReportRange = {
  from: string;
  to: string;
  previous: { from: string; to: string } | null;
  group: ReportGroup;
  groups: readonly ReportGroup[];
};

/** Groupings that give between 2 and 400 points for a range of this many days. */
export function allowedGroups(days: number): ReportGroup[] {
  const out: ReportGroup[] = [];
  if (days >= 2 && days <= 92) out.push('day');
  if (days >= 14 && days <= 731) out.push('week');
  if (days >= 45) out.push('month');
  return out.length ? out : ['day'];
}

/** The Lagos dates a report covers, and the period it is compared with. */
export function resolveReportRange(
  q: ReportQuery,
  now = new Date(),
): ReportRange {
  const today = watDay(now);
  let from: string;
  let to = today;
  let fallback: ReportGroup = 'month';
  switch (q.period) {
    case '30d':
      from = shiftDay(today, -29);
      fallback = 'day';
      break;
    case 'quarter': {
      const m = Number(today.slice(5, 7));
      from = `${today.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, '0')}-01`;
      fallback = 'week';
      break;
    }
    case 'this_year':
      from = today.slice(0, 4) + '-01-01';
      break;
    case 'last12m':
      // Twelve whole months, ending with last month.
      from = addMonths(monthStart(today), -12) + '-01';
      to = shiftDay(monthStart(today), -1);
      break;
    case 'custom':
      from = q.from ?? today;
      to = q.to ?? today;
      fallback = daysBetween(from, to) <= 62 ? 'day' : 'month';
      break;
  }
  const groups = allowedGroups(daysBetween(from, to));
  const group =
    q.group && groups.includes(q.group)
      ? q.group
      : groups.includes(fallback)
        ? fallback
        : (groups[groups.length - 1] ?? 'day');
  return {
    from,
    to,
    previous: reportComparisonRange(from, to, q.compare),
    group,
    groups,
  };
}

/** The equal-length period a report is compared with, or null. */
export function reportComparisonRange(
  from: string,
  to: string,
  compare: ReportCompare,
): { from: string; to: string } | null {
  if (compare === 'none') return null;
  if (compare === 'prev_year')
    return { from: shiftYear(from), to: shiftYear(to) };
  if (isMonthAligned(from, to)) {
    const months =
      (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
      Number(to.slice(5, 7)) -
      Number(from.slice(5, 7)) +
      1;
    const start = addMonths(from, -months);
    return { from: start + '-01', to: shiftDay(from, -1) };
  }
  const length = daysBetween(from, to);
  return { from: shiftDay(from, -length), to: shiftDay(from, -1) };
}

/** Monday of the week a Lagos date falls in. */
export function weekStart(d: string) {
  const weekday = (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return shiftDay(d, -weekday);
}
/** The first day of the bucket a date belongs to. */
export function bucketOf(d: string, group: ReportGroup) {
  return group === 'day' ? d : group === 'week' ? weekStart(d) : monthStart(d);
}
/** Every bucket start from `from` to `to`, in order. */
export function reportBuckets(from: string, to: string, group: ReportGroup) {
  const out: string[] = [];
  let at = bucketOf(from, group);
  while (at <= to) {
    out.push(at);
    at =
      group === 'day'
        ? shiftDay(at, 1)
        : group === 'week'
          ? shiftDay(at, 7)
          : addMonths(at, 1) + '-01';
  }
  return out;
}

// Month names written out here so every browser shows "Sep", not "Sept".
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const monthName = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1] ?? d;
const monthYear = { format: (d: string) => `${monthName(d)} ${d.slice(0, 4)}` };
const dayMonth = {
  format: (d: string) => `${Number(d.slice(8, 10))} ${monthName(d)}`,
};
const dayMonthYear = {
  format: (d: string) => `${dayMonth.format(d)} ${d.slice(0, 4)}`,
};

/** "Dec 2025 – Nov 2026" or "1 Oct – 10 Dec 2026". */
export function describeRange(from: string, to: string) {
  if (isMonthAligned(from, to))
    return from.slice(0, 7) === to.slice(0, 7)
      ? monthYear.format(from)
      : `${monthYear.format(from)} – ${monthYear.format(to)}`;
  return from.slice(0, 4) === to.slice(0, 4)
    ? `${dayMonth.format(from)} – ${dayMonthYear.format(to)}`
    : `${dayMonthYear.format(from)} – ${dayMonthYear.format(to)}`;
}
/** Short label for a bucket on a chart axis. */
export function bucketLabel(start: string, group: ReportGroup) {
  return group === 'month' ? monthName(start) : dayMonth.format(start);
}

// "When lots get the most bids": eight 3-hour blocks of the Lagos day.
export const heatBlocks = [
  '12–3am',
  '3–6am',
  '6–9am',
  '9–12pm',
  '12–3pm',
  '3–6pm',
  '6–9pm',
  '9–12am',
] as const;
export const heatWeekdays = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
] as const;
/** Weekday (Monday = 0) and 3-hour block of a moment, in Lagos time. */
export function heatCell(at: Date) {
  const lagos = new Date(at.getTime() + 3_600_000);
  return {
    weekday: (lagos.getUTCDay() + 6) % 7,
    block: Math.floor(lagos.getUTCHours() / 3),
  };
}

/** Kobo shown compactly: ₦783.5M, ₦1.21bn, ₦23.6k. */
export function compactNaira(kobo: number) {
  const naira = kobo / 100;
  const abs = Math.abs(naira);
  const sign = naira < 0 ? '−' : '';
  const [value, unit] =
    abs >= 1e9
      ? [abs / 1e9, 'bn']
      : abs >= 1e6
        ? [abs / 1e6, 'M']
        : abs >= 1e3
          ? [abs / 1e3, 'k']
          : [abs, ''];
  const digits = unit === 'bn' ? 2 : 1;
  const text = unit
    ? value.toFixed(digits).replace(/\.0+$/, '')
    : String(Math.round(value));
  return `${sign}₦${text}${unit}`;
}

/** Share as a percentage with one decimal, or null when there is no base. */
export function ratioPercent(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}
/** Average to the whole naira (round half up), in kobo; null when empty. */
export function averageNaira(totalKobo: number, count: number) {
  return count > 0 ? Math.floor(totalKobo / count / 100 + 0.5) * 100 : null;
}
/** Whole-kobo average (round half up), or null when nothing was counted. */
export function averageKobo(total: number, count: number) {
  return count > 0 ? Math.floor(total / count + 0.5) : null;
}

// ---- Response shapes ----

const money = z.number().int().safe();
const count = z.number().int().safe().nonnegative();

export const reportKpiSchema = z
  .object({
    metric: z.string(),
    label: z.string(),
    definition: z.string(),
    format: z.enum(['money', 'count', 'percent', 'days', 'minutes']),
    good: z.enum(['up', 'down', 'info']),
    value: z.number().nullable(),
    previous: z.number().nullable(),
    /** Extra words after the change, e.g. "86.1% sell-through". */
    note: z.string().nullable(),
  })
  .strict();
export type ReportKpi = z.infer<typeof reportKpiSchema>;

export const reportSeriesPointSchema = z
  .object({
    bucket: day,
    label: z.string(),
    values: z.record(z.string(), z.number()),
    previous: z.record(z.string(), z.number()).nullable(),
  })
  .strict();
export type ReportSeriesPoint = z.infer<typeof reportSeriesPointSchema>;

export const reportChartSchema = z
  .object({
    title: z.string(),
    subtitle: z.string(),
    kind: z.enum(['bars', 'stacked', 'lines']),
    format: z.enum(['money', 'count', 'percent']),
    series: z.array(z.object({ key: z.string(), label: z.string() }).strict()),
    points: z.array(reportSeriesPointSchema),
  })
  .strict();
export type ReportChart = z.infer<typeof reportChartSchema>;

export const reportColumnSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    format: z.enum(['text', 'money', 'count', 'percent', 'days', 'minutes']),
    /** Draw a small share bar next to the value. */
    share: z.boolean().optional(),
  })
  .strict();
export type ReportColumn = z.infer<typeof reportColumnSchema>;
const cell = z.union([z.string(), z.number(), z.null()]);
export const reportTableSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    subtitle: z.string(),
    columns: z.array(reportColumnSchema),
    rows: z.array(
      z.object({ id: z.string(), cells: z.record(z.string(), cell) }).strict(),
    ),
    totals: z.record(z.string(), cell).nullable(),
    /** Rows open a drill-down of this kind. */
    drill: z.enum(['category', 'location']).nullable(),
    note: z.string().nullable(),
  })
  .strict();
export type ReportTable = z.infer<typeof reportTableSchema>;

export const reportHeatmapSchema = z
  .object({
    title: z.string(),
    subtitle: z.string(),
    /** Seven weekdays × eight blocks; null where no lot ended. */
    cells: z.array(z.array(z.number().nullable()).length(8)).length(7),
    takeaway: z.string().nullable(),
  })
  .strict();
export type ReportHeatmap = z.infer<typeof reportHeatmapSchema>;

export const reportFilterOptionSchema = z
  .object({ id: z.string(), name: z.string() })
  .strict();
export const reportResponseSchema = z
  .object({
    report: z.enum(reportIds),
    status: z.enum(['ready', 'preparing']),
    updatedAt: z.iso.datetime().nullable(),
    range: z
      .object({
        from: day,
        to: day,
        previousFrom: day.nullable(),
        previousTo: day.nullable(),
        group: z.enum(reportGroups),
        groups: z.array(z.enum(reportGroups)),
      })
      .strict(),
    description: z.string(),
    filters: z
      .object({
        locations: z.array(reportFilterOptionSchema),
        categories: z.array(reportFilterOptionSchema),
      })
      .strict(),
    kpis: z.array(reportKpiSchema),
    chart: reportChartSchema,
    tables: z.array(reportTableSchema),
    heatmap: reportHeatmapSchema.nullable(),
  })
  .strict();
export type ReportResponse = z.infer<typeof reportResponseSchema>;

/** Drill-down: one category or location's trend and its top lots. */
export const reportDrillSchema = z
  .object({
    kind: z.enum(['category', 'location']),
    id: z.uuid(),
    name: z.string(),
    chart: reportChartSchema,
    topLots: z.array(
      z
        .object({
          id: z.uuid(),
          lotNumber: z.string(),
          title: z.string(),
          closedOn: day,
          hammerKobo: money,
          retailKobo: money,
          bids: count,
        })
        .strict(),
    ),
  })
  .strict();
export type ReportDrill = z.infer<typeof reportDrillSchema>;

export const reportCardSchema = z
  .object({
    report: z.enum(reportIds),
    available: z.boolean(),
    value: z.number().nullable(),
    format: z.enum(['money', 'count', 'percent', 'minutes']),
    label: z.string(),
    spark: z.array(z.number()),
  })
  .strict();
export const reportsOverviewSchema = z
  .object({
    updatedAt: z.iso.datetime().nullable(),
    cards: z.array(reportCardSchema),
    canManage: z.boolean(),
  })
  .strict();
export type ReportsOverview = z.infer<typeof reportsOverviewSchema>;

export const reportDescriptions: Record<
  ReportId,
  { name: string; blurb: string }
> = {
  sales: {
    name: 'Sales',
    blurb: 'GMV, lots sold, hammer and recovery by category, place and time',
  },
  auctions: {
    name: 'Auctions',
    blurb: 'Sell-through, bids per lot, run times and unsold lots',
  },
  inventory: {
    name: 'Inventory',
    blurb: 'Stock on hand, ageing, batch and supplier recovery',
  },
  buyers: {
    name: 'Buyers',
    blurb: 'New and returning bidders, retention, top buyers',
  },
  finance: {
    name: 'Finance',
    blurb: 'P&L by month, fees, refunds, expenses, float',
  },
  operations: {
    name: 'Operations',
    blurb: 'Intake speed, pickups on time, no-shows',
  },
  support: {
    name: 'Support',
    blurb: 'Reply times, SLA, solved by assistant, ratings',
  },
};

/**
 * The permission each report needs (2026-12-10): Finance needs finance.read,
 * Support needs support.lead, the rest need reports.view.
 */
export const reportPermission: Record<ReportId, string> = {
  sales: 'reports.view',
  auctions: 'reports.view',
  inventory: 'reports.view',
  buyers: 'reports.view',
  finance: 'finance.read',
  operations: 'reports.view',
  support: 'support.lead',
};
/** Which of the Location and Category filters each report uses. */
export const reportFilters: Record<
  ReportId,
  { location: boolean; category: boolean; groups: boolean }
> = {
  sales: { location: true, category: true, groups: true },
  auctions: { location: true, category: true, groups: true },
  inventory: { location: true, category: true, groups: true },
  buyers: { location: false, category: false, groups: true },
  finance: { location: false, category: false, groups: false },
  operations: { location: true, category: false, groups: true },
  support: { location: false, category: false, groups: true },
};
/** Finance figures are kept by month: widen a range to whole months. */
export function wholeMonths(range: ReportRange, today: string): ReportRange {
  const widen = (from: string, to: string) => {
    const end = monthEnd(to.slice(0, 7));
    return { from: monthStart(from), to: end > today ? today : end };
  };
  const now = widen(range.from, range.to);
  return {
    ...now,
    previous: range.previous
      ? widen(range.previous.from, range.previous.to)
      : null,
    group: 'month',
    groups: ['month'],
  };
}
export function canOpenReport(
  report: ReportId,
  permissions: readonly string[],
) {
  return permissions.includes(reportPermission[report]);
}

/** Header sentence describing the settings, e.g. for the Sales report. */
export function describeReport(
  range: Pick<ReportRange, 'from' | 'to' | 'group' | 'previous'>,
  compare: ReportCompare,
  /** Location undefined: the report has no location filter. */
  filters: { location?: string | null; category: string | null },
  rule: string,
) {
  return [
    describeRange(range.from, range.to),
    'by ' + range.group,
    ...(filters.location === undefined
      ? []
      : [filters.location ?? 'all locations']),
    ...(filters.category ? [filters.category] : []),
    ...(range.previous ? ['vs the ' + reportCompareLabels[compare]] : []),
    rule,
  ].join(' · ');
}

/** Address of a report with these settings (defaults left out). */
export function reportPath(
  report: ReportId | 'overview',
  q: Partial<ReportQuery>,
) {
  const params = new URLSearchParams();
  for (const key of [
    'period',
    'group',
    'compare',
    'location',
    'category',
    'from',
    'to',
  ] as const) {
    const value = q[key];
    if (value !== undefined && value !== null) params.set(key, value);
  }
  const text = params.toString();
  return (
    (report === 'overview' ? '/reports' : '/reports/' + report) +
    (text ? '?' + text : '')
  );
}
