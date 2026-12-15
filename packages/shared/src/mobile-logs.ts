import { z } from 'zod';

// Engineering › Mobile logs (2026-12-15): crashes and errors the installed
// apps already send to Sentry. Read-only, for staff with system.view; never
// who the person was.
export const mobileLogStatuses = ['unresolved', 'resolved'] as const;
export type MobileLogStatus = (typeof mobileLogStatuses)[number];
export const mobileLogPeriods = ['24h', '14d', '30d'] as const;
export type MobileLogPeriod = (typeof mobileLogPeriods)[number];
/** `refused`: Sentry no longer accepts our read-only token. */
export const mobileLogStates = ['ok', 'not-set-up', 'refused'] as const;

const count = z.number().int().nonnegative();
const at = z.iso.datetime();
const text = z.string().max(300);

export const mobileLogIdSchema = z.string().regex(/^\d{1,20}$/);
export const mobileLogEntrySchema = z
  .object({
    id: mobileLogIdSchema,
    title: text,
    /** Where it happened, when Sentry knows. */
    place: text,
    status: z.enum([...mobileLogStatuses, 'ignored']),
    /** The app closed, rather than carrying on after the error. */
    crash: z.boolean(),
    count,
    people: count,
    firstAt: at,
    lastAt: at,
  })
  .strict();
export const mobileLogQuerySchema = z
  .object({
    status: z.enum(mobileLogStatuses).default('unresolved'),
    period: z.enum(mobileLogPeriods).default('14d'),
    cursor: z
      .string()
      .regex(/^\d{1,20}:\d{1,10}:[01]$/)
      .optional(),
  })
  .strict();
export const mobileLogPageSchema = z
  .object({
    state: z.enum(mobileLogStates),
    checkedAt: at.nullable(),
    items: z.array(mobileLogEntrySchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const mobileLogDetailSchema = mobileLogEntrySchema
  .extend({
    /** The newest report of this error. */
    latest: z
      .object({
        at: at.nullable(),
        appVersion: text.nullable(),
        phone: text.nullable(),
        system: text.nullable(),
        steps: z
          .array(
            z
              .object({
                where: text,
                file: text,
                line: count.nullable(),
                ours: z.boolean(),
              })
              .strict(),
          )
          .max(12),
      })
      .strict()
      .nullable(),
    link: z
      .url({ protocol: /^https$/, hostname: /(^|\.)sentry\.io$/ })
      .nullable(),
  })
  .strict();

export type MobileLogEntry = z.infer<typeof mobileLogEntrySchema>;
export type MobileLogQuery = z.input<typeof mobileLogQuerySchema>;
export type MobileLogPage = z.infer<typeof mobileLogPageSchema>;
export type MobileLogDetail = z.infer<typeof mobileLogDetailSchema>;
