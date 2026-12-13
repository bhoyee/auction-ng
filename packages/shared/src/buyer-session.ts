import { z } from 'zod';

export const buyerSessionRules = {
  idleMs: 15 * 60_000,
  warningMs: 60_000,
  activityIntervalMs: 15_000,
  checkIntervalMs: 30_000,
  activityUserLimit: 60,
  // Many buyers share one address on Nigerian mobile networks, so the address
  // limit only stops floods; the per-buyer limit does the real work.
  activityIpLimit: 6_000,
} as const;
/**
 * App sign-ins (owner-approved 2026-12-13): no idle sign-out; the sign-in lasts
 * 90 days from the last time the app renewed it, like shopping apps. The
 * website keeps the 15-minute idle rule.
 */
export const mobileBuyerSessionRules = {
  lifetimeMs: 90 * 24 * 60 * 60_000,
} as const;
/** When a buyer sign-in ends for inactivity: never before its own end on the app. */
export function buyerIdleEndsAt(session: {
  client: string;
  buyerLastActiveAt: Date;
  expiresAt: Date;
}) {
  return session.client === 'mobile'
    ? session.expiresAt.getTime()
    : Math.min(
        session.buyerLastActiveAt.getTime() + buyerSessionRules.idleMs,
        session.expiresAt.getTime(),
      );
}
/** Session renewals per 15 minutes; every full page load is one renewal. */
export const sessionRefreshLimits = { session: 300, ip: 6_000 } as const;
export const buyerSessionStateSchema = z
  .object({
    serverTime: z.iso.datetime(),
    idleExpiresAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export const buyerActivitySchema = z.object({}).strict();
export type BuyerSessionState = z.infer<typeof buyerSessionStateSchema>;
