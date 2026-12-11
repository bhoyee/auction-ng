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
