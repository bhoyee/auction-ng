import { z } from 'zod';

export const staffSessionRules = {
  idleMs: 15 * 60_000,
  warningMs: 60_000,
  maximumMs: 8 * 60 * 60_000,
  activityIntervalMs: 15_000,
  checkIntervalMs: 30_000,
} as const;
/** Staff sign-in protections (owner-approved 2026-12-12). */
export const staffSignInRules = {
  /** Wrong passwords or codes in a row before the account locks. */
  maxFailures: 5,
  lockMs: 15 * 60_000,
  /** A device not used for this long counts as new and triggers an email. */
  newDeviceMs: 90 * 24 * 60 * 60_000,
  resetLinkMs: 30 * 60_000,
  /** Failed sign-ins shown on the staff member page cover this period. */
  failureWindowMs: 30 * 24 * 60 * 60_000,
} as const;
export const staffSessionStateSchema = z
  .object({
    serverTime: z.iso.datetime(),
    idleExpiresAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export type StaffSessionState = z.infer<typeof staffSessionStateSchema>;
export const staffActivitySchema = z.object({}).strict();
