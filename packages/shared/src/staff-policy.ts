import { z } from 'zod';
import { twoFactorProofSchema } from './two-factor-schemas';

// Staff access policy (owner-approved 2026-12-15): two-step sign-in is
// required after a short grace period, and sensitive actions ask staff to
// confirm it's them. See docs/specs/staff-access-policy.md.
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
export const staffPolicyRules = {
  /** Days a staff member may work before two-step sign-in is required. */
  twoStepGraceMs: 7 * DAY_MS,
  /** One confirmation covers sensitive actions for this long. */
  confirmMs: 10 * 60_000,
  /** A country stays usual for a person this long after their last sign-in. */
  usualCountryMs: 180 * DAY_MS,
  /** Unusual hours compare with a person's own sign-ins over this period. */
  usualHoursMs: 90 * DAY_MS,
  usualHoursMinimum: 20,
  usualHoursMargin: 2,
} as const;

/** Error codes the staff site acts on. */
export const STAFF_CONFIRM_REQUIRED = 'STAFF_CONFIRM_REQUIRED';
export const STAFF_TWO_STEP_SETUP = 'STAFF_TWO_STEP_SETUP';

export const staffAttentionSchema = z.enum([
  'new-device',
  'new-country',
  'unusual-hour',
  'unusual-activity',
]);
export type StaffAttention = z.infer<typeof staffAttentionSchema>;

export const staffConfirmStatusSchema = z
  .object({
    /** ok: carry on; confirm: confirm first; setup: turn on two-step first. */
    state: z.enum(['ok', 'confirm', 'setup']),
    reasons: z.array(staffAttentionSchema),
    /** Two-step sign-in is on, so the authenticator confirms. */
    authenticator: z.boolean(),
    /** When two-step sign-in becomes required; null when it is already on. */
    twoStepDueAt: z.iso.datetime().nullable(),
    confirmedUntil: z.iso.datetime().nullable(),
    serverTime: z.iso.datetime(),
  })
  .strict();
export type StaffConfirmStatus = z.infer<typeof staffConfirmStatusSchema>;

/** Without an authenticator: the password first, then an emailed code. */
export const staffConfirmStartSchema = z
  .object({ password: z.string().min(1).max(128) })
  .strict();
export const staffConfirmChallengeSchema = z
  .object({ id: z.uuid(), expiresAt: z.iso.datetime() })
  .strict();
export const staffConfirmFinishSchema = z.union([
  z.object({ factor: twoFactorProofSchema }).strict(),
  z.object({ id: z.uuid(), code: z.string().regex(/^\d{6}$/) }).strict(),
]);
export type StaffConfirmFinish = z.input<typeof staffConfirmFinishSchema>;

/** "3 days", "1 day", "5 hours": the time left to turn on two-step sign-in. */
export function staffTwoStepTimeLeft(dueAt: string, now: number) {
  const left = Math.max(0, Date.parse(dueAt) - now);
  const unit = (value: number, name: string) =>
    `${value} ${name}${value === 1 ? '' : 's'}`;
  if (left >= DAY_MS) return unit(Math.ceil(left / DAY_MS), 'day');
  if (left >= HOUR_MS) return unit(Math.ceil(left / HOUR_MS), 'hour');
  return 'less than an hour';
}
