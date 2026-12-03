import { createHash } from 'node:crypto';
import { z } from 'zod';

// Upcoming › Coming soon (no date) order (owner, 2026-12-02).

/** Coming soon items announced this recently show first (owner, 2026-12-02). */
export const COMING_SOON_NEW_MS = 2 * 86_400_000;
export const COMING_SOON_MAX = 5000;
export const comingSoonCursorSchema = z
  .object({
    d: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    t: z.number().int().positive(),
    o: z.number().int().min(0).max(COMING_SOON_MAX),
  })
  .strict();
/** Today in Lagos (UTC+1) and the moment this list was first read. */
export function comingSoonPage(now: Date) {
  const lagos = new Date(now.getTime() + 3_600_000);
  return {
    d: lagos.toISOString().slice(0, 10),
    t: now.getTime(),
    o: 0,
  };
}
/**
 * New announcements first (newest first), then the rest in the day's shuffle:
 * a stable hash of the Lagos date and the lot, the same for every buyer.
 */
export function comingSoonOrder(
  lots: { id: string; comingSoonAt: Date | null }[],
  day: string,
  anchor: Date,
) {
  const cutoff = anchor.getTime() - COMING_SOON_NEW_MS;
  const at = (l: { comingSoonAt: Date | null }) =>
    l.comingSoonAt?.getTime() ?? 0;
  const fresh = lots
    .filter((l) => at(l) >= cutoff)
    .sort((a, b) => at(b) - at(a) || (a.id < b.id ? -1 : 1));
  const rest = lots
    .filter((l) => at(l) < cutoff)
    .map((l) => ({
      id: l.id,
      key: createHash('sha256')
        .update(day + ':' + l.id)
        .digest('hex'),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...fresh.map((l) => l.id), ...rest.map((l) => l.id)];
}
