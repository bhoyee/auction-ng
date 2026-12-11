import { z } from 'zod';
import {
  reportCompares,
  reportDescriptions,
  reportIds,
  type ReportGroup,
  type ReportId,
  type ReportQuery,
} from './reports';

// Insights › Reports part 4 (2026-12-11): scheduled email reports. Only admin
// accounts receive them, plus addresses an admin adds (owner decision).

export const scheduleFrequencies = ['daily', 'weekly', 'monthly'] as const;
export type ScheduleFrequency = (typeof scheduleFrequencies)[number];
export const scheduleFormats = ['pdf', 'xlsx'] as const;
export type ScheduleFormat = (typeof scheduleFormats)[number];
export const scheduleStatuses = ['active', 'paused'] as const;
export const scheduleRunStatuses = [
  'queued',
  'running',
  'sent',
  'partly_sent',
  'failed',
] as const;
export type ScheduleRunStatus = (typeof scheduleRunStatuses)[number];
/** Most added addresses one schedule may have. */
export const SCHEDULE_MAX_EMAILS = 20;
export const SCHEDULE_MAX_ADMINS = 50;
/** Attachments above this go unattached; the email says so. */
export const SCHEDULE_MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export const weekdayNames = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const filterId = z.union([z.literal('all'), z.uuid()]);
export const scheduleQuerySchema = z
  .object({
    location: filterId.default('all'),
    category: filterId.default('all'),
    compare: z.enum(reportCompares).default('prev_period'),
  })
  .strict();
export type ScheduleQuery = z.output<typeof scheduleQuerySchema>;

const formatsSchema = z
  .array(z.enum(scheduleFormats))
  .min(1, 'Pick PDF, Excel or both.')
  .max(2)
  .refine((f) => new Set(f).size === f.length, 'Pick each format once.');

export const scheduleInputSchema = z
  .object({
    report: z.enum(reportIds),
    query: scheduleQuerySchema.default({
      location: 'all',
      category: 'all',
      compare: 'prev_period',
    }),
    formats: formatsSchema,
    frequency: z.enum(scheduleFrequencies),
    sendHour: z.number().int().min(0).max(23),
    weekday: z.number().int().min(1).max(7).nullable().default(null),
    monthDay: z.number().int().min(1).max(28).nullable().default(null),
    admins: z
      .array(z.uuid())
      .max(SCHEDULE_MAX_ADMINS)
      .refine((a) => new Set(a).size === a.length, 'Pick each admin once.'),
    // Left out by anyone who isn't an admin: the added addresses stay as
    // they are. Only admins may add, change or remove them.
    emails: z
      .array(z.email('Enter a valid email address.').max(254))
      .max(SCHEDULE_MAX_EMAILS, `Add up to ${SCHEDULE_MAX_EMAILS} addresses.`)
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.frequency === 'weekly' && v.weekday === null)
      ctx.addIssue({
        code: 'custom',
        path: ['weekday'],
        message: 'Pick the day of the week.',
      });
    if (v.frequency === 'monthly' && v.monthDay === null)
      ctx.addIssue({
        code: 'custom',
        path: ['monthDay'],
        message: 'Pick the day of the month.',
      });
    if (v.admins.length + (v.emails?.length ?? 0) === 0 && v.emails)
      ctx.addIssue({
        code: 'custom',
        path: ['admins'],
        message: 'Pick at least one admin or add an email address.',
      });
  })
  .transform((v) => ({
    ...v,
    weekday: v.frequency === 'weekly' ? v.weekday : null,
    monthDay: v.frequency === 'monthly' ? v.monthDay : null,
  }));
export type ScheduleInput = z.input<typeof scheduleInputSchema>;

export const scheduleSchema = z.object({
  id: z.uuid(),
  report: z.enum(reportIds),
  title: z.string(),
  query: scheduleQuerySchema,
  formats: z.array(z.enum(scheduleFormats)),
  frequency: z.enum(scheduleFrequencies),
  sendHour: z.number().int(),
  weekday: z.number().int().nullable(),
  monthDay: z.number().int().nullable(),
  label: z.string(),
  status: z.enum(scheduleStatuses),
  pausedReason: z.string().nullable(),
  nextRunAt: z.iso.datetime(),
  lastRunAt: z.iso.datetime().nullable(),
  lastStatus: z.enum(['sent', 'partly_sent', 'failed']).nullable(),
  createdBy: z.string(),
  canEdit: z.boolean(),
  admins: z.array(z.object({ id: z.uuid(), name: z.string() })),
  // Full addresses for admins; masked for everyone else.
  emails: z.array(z.string()),
});
export type ReportSchedule = z.infer<typeof scheduleSchema>;
export const scheduleListSchema = z.object({
  items: z.array(scheduleSchema),
  canAddEmails: z.boolean(),
});
export const scheduleAdminsSchema = z.object({
  items: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export const scheduleRunSchema = z.object({
  id: z.uuid(),
  from: z.iso.date(),
  to: z.iso.date(),
  isTest: z.boolean(),
  status: z.enum(scheduleRunStatuses),
  sent: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
export const scheduleRunListSchema = z.object({
  items: z.array(scheduleRunSchema),
});
export const scheduleDeleteResultSchema = z.object({
  deleted: z.literal(true),
});
export const scheduleUnsubscribeResultSchema = z.object({
  title: z.string(),
  email: z.string(),
  stopped: z.boolean(),
});
export const scheduleTestResultSchema = z.object({
  status: z.enum(scheduleRunStatuses),
  sentTo: z.string(),
});

// ------------------------------------------------------------- timing --
// Lagos is UTC+1 all year (no daylight saving).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const lagosDate = (at: Date) =>
  new Date(at.getTime() + HOUR).toISOString().slice(0, 10);
const addDays = (d: string, by: number) =>
  new Date(Date.parse(d + 'T00:00:00Z') + by * DAY).toISOString().slice(0, 10);
/** 1 = Monday … 7 = Sunday. */
const isoWeekday = (d: string) =>
  ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
const lagosMoment = (d: string, hour: number) =>
  new Date(Date.parse(d + 'T00:00:00Z') - HOUR + hour * HOUR);

type Timing = {
  frequency: ScheduleFrequency;
  sendHour: number;
  weekday: number | null;
  monthDay: number | null;
};

/** The first send time strictly after `now`. */
export function nextRunAt(s: Timing, now = new Date()) {
  const today = lagosDate(now);
  for (let i = 0; i < 62; i++) {
    const d = addDays(today, i);
    const due =
      s.frequency === 'daily' ||
      (s.frequency === 'weekly' && isoWeekday(d) === s.weekday) ||
      (s.frequency === 'monthly' && Number(d.slice(8, 10)) === s.monthDay);
    const at = lagosMoment(d, s.sendHour);
    if (due && at > now) return at;
  }
  throw new Error('No send time found for this schedule.');
}

/**
 * The period a send covers, from the Lagos day it goes out: yesterday,
 * the last full Monday–Sunday week, or the last full calendar month. A send
 * that runs late after downtime still covers the latest whole period, once.
 */
export function schedulePeriod(frequency: ScheduleFrequency, at = new Date()) {
  const today = lagosDate(at);
  if (frequency === 'daily') {
    const d = addDays(today, -1);
    return { from: d, to: d };
  }
  if (frequency === 'weekly') {
    const monday = addDays(today, 1 - isoWeekday(today));
    return { from: addDays(monday, -7), to: addDays(monday, -1) };
  }
  const first = today.slice(0, 8) + '01';
  const to = addDays(first, -1);
  return { from: to.slice(0, 8) + '01', to };
}

const groupFor: Record<ScheduleFrequency, ReportGroup> = {
  daily: 'day',
  weekly: 'day',
  monthly: 'week',
};
/** The report settings for one send. */
export function scheduleReportQuery(
  frequency: ScheduleFrequency,
  query: ScheduleQuery,
  period: { from: string; to: string },
): ReportQuery {
  return {
    period: 'custom',
    from: period.from,
    to: period.to,
    group: groupFor[frequency],
    compare: query.compare,
    location: query.location,
    category: query.category,
  };
}

export function hourLabel(hour: number) {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:00 ${hour < 12 ? 'am' : 'pm'}`;
}
const ordinal = (n: number) =>
  n +
  (n % 100 >= 11 && n % 100 <= 13
    ? 'th'
    : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ??
      'th'));
/** "Daily at 7:00 am", "Weekly on Monday at 7:00 am", "Monthly on the 1st at 7:00 am". */
export function scheduleLabel(s: Timing) {
  const time = hourLabel(s.sendHour);
  if (s.frequency === 'daily') return `Daily at ${time}`;
  if (s.frequency === 'weekly')
    return `Weekly on ${weekdayNames[(s.weekday ?? 1) - 1]} at ${time}`;
  return `Monthly on the ${ordinal(s.monthDay ?? 1)} at ${time}`;
}
export function scheduleTitle(report: ReportId, frequency: ScheduleFrequency) {
  const label = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[
    frequency
  ];
  return `${label} ${reportDescriptions[report].name} report`;
}
