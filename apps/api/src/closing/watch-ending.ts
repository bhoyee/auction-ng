import {
  WATCH_ENDING_MIN_MS,
  WATCH_ENDING_REMINDER_MS,
} from '@auction-ng/shared';
import { z } from 'zod';
import type { LedgerService } from '../ledger/ledger-service';
import { encryptPii } from '../security/pii';

type Db = LedgerService['db'];
type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];

export const WATCH_ENDING_ITEM_TEMPLATE = 'watch-ending-item-v1';
export const WATCH_ENDING_TEMPLATE = 'watch-ending-v1';
/** Items listed in one reminder email. */
export const WATCH_ENDING_EMAIL_ITEMS = 10;

/** What is queued for the email and push: lot ids only, read at send time. */
export const watchEndingMailSchema = z
  .object({
    lotIds: z.array(z.uuid()).min(1).max(WATCH_ENDING_EMAIL_ITEMS),
    total: z.number().int().positive(),
  })
  .strict();
export type WatchEndingMail = z.infer<typeof watchEndingMailSchema>;

/**
 * Ending-soon reminders (2026-11-28, search & retention step 5). About an
 * hour before a watched item ends, a buyer who watched it before that point
 * and hasn't bid gets one bell notice per item, and one combined email and
 * phone notification per check. Once per scheduled run (soft-close
 * extensions don't repeat it). Nothing here moves money.
 */
export async function enqueueWatchEndingReminders(db: Db) {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      {
        userId: string;
        lotId: string;
        scheduleVersion: number;
        emailCiphertext: Uint8Array | null;
      }[]
    >`SELECT w.user_id AS "userId", w.lot_id AS "lotId",
        l.schedule_version AS "scheduleVersion", u.email_ciphertext AS "emailCiphertext"
      FROM lots l
      JOIN watchlist w ON w.lot_id = l.id
      JOIN users u ON u.id = w.user_id
      WHERE l.status = 'open' AND l.paused_at IS NULL
        AND l.archived_at IS NULL AND l.deleted_at IS NULL
        AND l.end_at > now() + ${WATCH_ENDING_MIN_MS} * interval '1 millisecond'
        AND l.end_at <= now() + ${WATCH_ENDING_REMINDER_MS} * interval '1 millisecond'
        AND w.created_at <= l.end_at - ${WATCH_ENDING_REMINDER_MS} * interval '1 millisecond'
        AND w.ending_reminded_version IS DISTINCT FROM l.schedule_version
        AND u.role = 'buyer' AND u.status = 'active'
        AND u.email_verified_at IS NOT NULL AND u.ending_soon_reminders
        AND NOT EXISTS (SELECT 1 FROM bids b WHERE b.lot_id = l.id AND b.user_id = u.id)
      ORDER BY w.user_id, l.end_at, l.id
      LIMIT 200
      FOR UPDATE OF w SKIP LOCKED`;
    const byUser = new Map<string, typeof rows>();
    for (const row of rows)
      byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
    for (const [userId, items] of byUser) {
      for (const item of items)
        await tx.notification.createMany({
          data: [
            {
              userId,
              channel: 'in_app',
              template: WATCH_ENDING_ITEM_TEMPLATE,
              status: 'sent',
              sentAt: new Date(),
              reference: `watch-ending:${item.lotId}:${item.scheduleVersion}:${userId}`,
              payloadCiphertext: encryptPii(
                JSON.stringify({ emailCiphertext: null, message: {} }),
                'notification',
              ),
            },
          ],
          skipDuplicates: true,
        });
      const first = items[0];
      if (first) {
        const message: WatchEndingMail = {
          lotIds: items.slice(0, WATCH_ENDING_EMAIL_ITEMS).map((i) => i.lotId),
          total: items.length,
        };
        await tx.notification.createMany({
          data: [
            {
              userId,
              channel: 'email',
              template: WATCH_ENDING_TEMPLATE,
              reference: `watch-ending-mail:${userId}:${first.lotId}:${first.scheduleVersion}`,
              payloadCiphertext: encryptPii(
                JSON.stringify({
                  emailCiphertext: first.emailCiphertext
                    ? Buffer.from(first.emailCiphertext).toString('base64')
                    : null,
                  message,
                }),
                'notification',
              ),
            },
          ],
          skipDuplicates: true,
        });
      }
      for (const item of items)
        await tx.watchlist.update({
          where: { userId_lotId: { userId, lotId: item.lotId } },
          data: { endingRemindedVersion: item.scheduleVersion },
        });
    }
    return { reminded: rows.length };
  });
}

/**
 * Items from a queued reminder that still deserve it: still watched, open,
 * not paused, ending in the future, not bid on, and reminders still on.
 */
export async function watchEndingItems(
  tx: Tx,
  userId: string,
  mail: WatchEndingMail,
) {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { name: true, status: true, endingSoonReminders: true },
  });
  if (!user || user.status !== 'active' || !user.endingSoonReminders)
    return { user, items: [] };
  const lots = await tx.lot.findMany({
    where: {
      id: { in: mail.lotIds },
      status: 'open',
      pausedAt: null,
      archivedAt: null,
      deletedAt: null,
      endAt: { gt: new Date() },
      watchlist: { some: { userId } },
      bids: { none: { userId } },
    },
    orderBy: [{ endAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      lotNumber: true,
      endAt: true,
      images: {
        where: { isDefect: false },
        orderBy: { sortOrder: 'asc' },
        take: 1,
        select: { url: true },
      },
    },
  });
  return { user, items: lots };
}
