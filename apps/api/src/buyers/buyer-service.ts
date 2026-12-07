import { BadRequestException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { decryptPii } from '../security/pii';
import { savedSearchNoticeSchema } from '../saved-searches/saved-search-email';
import { lotMessageSchema } from '../staff-admin/lot-message-email';
import {
  buyerBidPageSchema,
  buyerPreBidPageSchema,
  buyerNotificationPageSchema,
  buyerInvoicePageSchema,
  buyerInvoiceDetailSchema,
  watchPageSchema,
  catalogueRules,
  fromLedgerKobo,
  awaitingPickupStatuses,
  watchActivityPageSchema,
  bidStatusSchema,
} from '@auction-ng/shared';
import { createDatabase } from '../database/client';
import { bidHistoryPrice } from './bid-history';
import { storageCaseCharge } from '../pickup/storage-collection';
import type { Prisma } from '../generated/prisma/client';
import { visibleLot } from '../catalogue/public-lots';

function notWonLot(userId: string): Prisma.LotWhereInput {
  return {
    AND: [
      {
        OR: [
          { settlement: { is: null } },
          { settlement: { is: { winnerId: null } } },
          { settlement: { is: { winnerId: { not: userId } } } },
        ],
      },
      { purchases: { none: { userId, status: 'paid' } } },
    ],
  };
}

/**
 * A buyer's outcome on one of their bids. Shared by My bids and the photo
 * status pill so both always agree: a reopened round, a staff-approved
 * cancellation or a fixed-price sale cancels the bid; otherwise the
 * settlement decides won or lost.
 */
export function bidOutcome(
  userId: string,
  lot: {
    bidRound: number;
    settlement: { winnerId: string | null } | null;
    cancellationApprovals: unknown[];
    purchases: unknown[];
  },
  bidRound: number,
): 'cancelled' | 'won' | 'lost' | 'pending' {
  if (lot.cancellationApprovals.length || bidRound < lot.bidRound)
    return 'cancelled';
  if (lot.purchases.length) return 'cancelled';
  if (!lot.settlement) return 'pending';
  return lot.settlement.winnerId === userId ? 'won' : 'lost';
}

const lotSelect = {
  id: true,
  lotNumber: true,
  title: true,
  status: true,
  images: {
    select: { thumbnailUrl: true },
    orderBy: { sortOrder: 'asc' },
    take: 1,
  },
  location: { select: { name: true } },
} as const;
function buyerLot(lot: {
  id: string;
  lotNumber: string;
  title: string;
  status: string;
  images: { thumbnailUrl: string | null }[];
  location: { name: string };
}) {
  return {
    id: lot.id,
    lotNumber: lot.lotNumber,
    title: lot.title,
    status: lot.status,
    thumbnailUrl: lot.images[0]?.thumbnailUrl ?? null,
    locationName: lot.location.name,
  };
}
const cursorSchema = z
  .object({ id: z.uuid(), at: z.iso.datetime(), scope: z.string() })
  .strict();
function decode(cursor: string | undefined, scope: string) {
  if (!cursor) return undefined;
  try {
    const value = cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString()),
    );
    if (value.scope !== scope) throw new Error();
    return value;
  } catch {
    throw new BadRequestException('Use the next cursor for this list.');
  }
}
function next(id: string, at: Date, scope: string) {
  return Buffer.from(
    JSON.stringify({ id, at: at.toISOString(), scope }),
  ).toString('base64url');
}
function money<
  T extends {
    hammerTotalKobo: bigint;
    premiumKobo: bigint;
    lotFeeKobo: bigint;
    vatKobo: bigint;
    totalKobo: bigint;
  },
>(row: T) {
  const { purchase, ...rest } = row as T & { purchase?: { id: string } | null };
  return {
    ...rest,
    saleType: purchase ? 'fixed_price' : 'auction',
    hammerTotalKobo: fromLedgerKobo(row.hammerTotalKobo),
    premiumKobo: fromLedgerKobo(row.premiumKobo),
    lotFeeKobo: fromLedgerKobo(row.lotFeeKobo),
    vatKobo: fromLedgerKobo(row.vatKobo),
    totalKobo: fromLedgerKobo(row.totalKobo),
  };
}
// Every list, count and "mark as read" uses the same notices, so the bell
// can always be cleared.
const buyerNotices = [
  'auction-result-v1',
  'watch-lost-v1',
  'watch-launch-v1',
  'outbid-v1',
  'lot-message-v1',
  'withdrawal-v1',
  'support-v1',
  'prebid-v1',
  'bid-cancellation-v1',
  'staff-refund-v1',
  'invoice-v1',
  'pickup-storage-v1',
  'bid-placed-v1',
  'wallet-funded-v1',
  'saved-search-v1',
  'watch-ending-item-v1',
];
/**
 * The saved search behind an in-app saved-search notice. It links to the
 * first new item: installed apps accept only /lots/<id> style links until
 * the mobile update ships.
 */
function savedNotice(payloadCiphertext: Uint8Array) {
  const notice = savedSearchNoticeSchema.parse(
    z
      .object({ message: z.unknown() })
      .parse(
        JSON.parse(decryptPii(Buffer.from(payloadCiphertext), 'notification')),
      ).message,
  );
  return {
    title:
      notice.count === 1
        ? `A new deal matches “${notice.query}”`
        : `${notice.count} new deals match “${notice.query}”`,
  };
}
/** "Tunde replied: Your refund is on its way…", or a plain line. */
function supportNotice(payloadCiphertext: Uint8Array) {
  const plain = 'An update from GiddyDeal support';
  try {
    const parsed = z
      .object({
        message: z
          .object({
            heading: z.string().max(200).optional(),
            agent: z.string().max(80).optional(),
            excerpt: z.string().max(400).optional(),
          })
          .loose(),
      })
      .safeParse(
        JSON.parse(decryptPii(Buffer.from(payloadCiphertext), 'notification')),
      );
    if (!parsed.success) return plain;
    const { heading, agent, excerpt } = parsed.data.message;
    if (agent && excerpt) {
      const line = excerpt.replace(/\s+/g, ' ').trim();
      const name = agent.trim().split(/\s+/)[0] || 'Support';
      return `${name} replied: ${line.length > 80 ? line.slice(0, 79).trimEnd() + '…' : line}`;
    }
    return heading || plain;
  } catch {
    return plain;
  }
}
const invoiceSelect = {
  purchase: { select: { id: true } },
  id: true,
  number: true,
  status: true,
  hammerTotalKobo: true,
  premiumKobo: true,
  lotFeeKobo: true,
  vatKobo: true,
  totalKobo: true,
  createdAt: true,
} as const;

export class BuyerService {
  async notificationSummary(userId: string) {
    const [unread, awaitingPickup] = await Promise.all([
      this.db.notification.count({
        where: {
          userId,
          template: {
            in: buyerNotices,
          },
          readAt: null,
        },
      }),
      this.db.fulfilment.count({
        where: {
          userId,
          type: 'pickup',
          collectedAt: null,
          status: { in: [...awaitingPickupStatuses] },
          invoice: { status: 'paid' },
        },
      }),
    ]);
    return { unread, awaitingPickup };
  }
  /**
   * Estimated savings on paid items: retail estimate minus the item price
   * paid (hammer or Buy Now price, before fees and tax), clamped at zero per
   * item so a lot that sold above its estimate never reduces the total.
   * One aggregate query; refunded and unpaid invoices are excluded.
   */
  async savings(userId: string) {
    const [row] = await this.db.$queryRaw<
      { saved: bigint | null; items: bigint }[]
    >`SELECT COALESCE(SUM(GREATEST(l.retail_price_kobo - il.hammer_kobo, 0)), 0)::bigint AS saved,
             COUNT(*)::bigint AS items
        FROM invoice_lines il
        JOIN invoices i ON i.id = il.invoice_id
        JOIN lots l ON l.id = il.lot_id
       WHERE i.user_id = ${userId}::uuid AND i.status = 'paid'`;
    return {
      savedKobo: fromLedgerKobo(row?.saved ?? 0n),
      paidItems: fromLedgerKobo(row?.items ?? 0n),
    };
  }
  async reminders(userId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { endingSoonReminders: true },
    });
    return { endingSoon: user?.endingSoonReminders ?? true };
  }
  async setReminders(userId: string, endingSoon: boolean) {
    await this.db.user.update({
      where: { id: userId },
      data: { endingSoonReminders: endingSoon },
    });
    return { endingSoon };
  }
  async emailPreferences(userId: string) {
    const user = await this.db.user.findUnique({
      where: { id: userId },
      select: { marketingOptIn: true },
    });
    return { newsAndOffers: user?.marketingOptIn ?? false };
  }
  async setEmailPreferences(userId: string, newsAndOffers: boolean) {
    await this.db.user.updateMany({
      where: { id: userId, marketingOptIn: !newsAndOffers },
      data: { marketingOptIn: newsAndOffers, marketingOptInAt: new Date() },
    });
    return { newsAndOffers };
  }
  async readNotifications(userId: string, ids: string[]) {
    const result = await this.db.notification.updateMany({
      where: {
        userId,
        id: { in: ids },
        template: {
          in: buyerNotices,
        },
        readAt: null,
      },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
  async watchActivity(
    userId: string,
    view: 'watching' | 'won' | 'lost',
    limit: number,
    cursor?: string,
  ) {
    const scope = `watch-activity:${userId}:${view}`;
    const anchor = decode(cursor, scope);
    const won = {
      OR: [
        { settlement: { is: { winnerId: userId } } },
        { purchases: { some: { userId, status: 'paid' } } },
      ],
    };
    const notWon = notWonLot(userId);
    const rows = await this.db.watchlist.findMany({
      where: {
        userId,
        lot:
          view === 'won'
            ? won
            : view === 'lost'
              ? { status: 'closed', ...notWon }
              : {
                  AND: [visibleLot(catalogueRules.browseStatuses), notWon],
                },
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), lotId: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { lotId: 'desc' }],
      take: limit + 1,
      select: {
        lotId: true,
        createdAt: true,
        lot: {
          select: {
            ...lotSelect,
            startPriceKobo: true,
            retailPriceKobo: true,
            startAt: true,
            endAt: true,
            location: { select: { name: true, address: true } },
            settlement: { select: { winnerId: true, hammerKobo: true } },
            purchases: {
              where: { status: 'paid' },
              select: { userId: true, priceKobo: true },
              take: 1,
            },
          },
        },
      },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return watchActivityPageSchema.parse({
      items: page.map(({ lot }) => {
        const purchase = lot.purchases[0];
        const price = purchase?.priceKobo ?? lot.settlement?.hammerKobo;
        return {
          id: lot.id,
          title: lot.title,
          lotNumber: lot.lotNumber,
          thumbnailUrl: lot.images[0]?.thumbnailUrl ?? null,
          locationName: lot.location.name,
          locationAddress: lot.location.address,
          startPriceKobo: fromLedgerKobo(lot.startPriceKobo),
          retailPriceKobo: fromLedgerKobo(lot.retailPriceKobo),
          finalPriceKobo: price == null ? null : fromLedgerKobo(price),
          endsAt: lot.endAt.toISOString(),
          startsAt: lot.startAt.toISOString(),
          status: lot.status,
          outcome:
            view === 'won'
              ? 'won'
              : view === 'watching'
                ? 'watching'
                : purchase || lot.settlement?.winnerId
                  ? 'lost'
                  : lot.settlement
                    ? 'unsold'
                    : 'pending',
        };
      }),
      nextCursor:
        rows.length > limit && last
          ? next(last.lotId, last.createdAt, scope)
          : null,
    });
  }
  async notifications(
    userId: string,
    limit: number,
    cursor?: string,
    messagesOnly = false,
  ) {
    const scope = `${messagesOnly ? 'bidder-messages' : 'notifications'}:${userId}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.notification.findMany({
      where: {
        userId,
        ...(messagesOnly ? { readAt: null } : {}),
        template: {
          in: messagesOnly ? ['lot-message-v1'] : buyerNotices,
        },
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        createdAt: true,
        reference: true,
        readAt: true,
        template: true,
        payloadCiphertext: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return buyerNotificationPageSchema.parse({
      items: page.map((row) => ({
        id: row.id,
        title: row.reference?.startsWith('watch-ending:')
          ? 'An item you watched ends in about an hour. Bid now if you want it'
          : row.reference?.startsWith('saved-search:')
            ? savedNotice(row.payloadCiphertext).title
            : row.reference?.startsWith('lot-message:')
              ? 'GiddyDeal item update: ' +
                lotMessageSchema.parse(
                  z
                    .object({ message: z.unknown() })
                    .parse(
                      JSON.parse(
                        decryptPii(
                          Buffer.from(row.payloadCiphertext),
                          'notification',
                        ),
                      ),
                    ).message,
                ).message
              : row.reference?.startsWith('storage:')
                ? row.reference.startsWith('storage:waive:')
                  ? 'Your storage charge has been waived'
                  : row.reference.startsWith('storage:extend:')
                    ? 'Your collection deadline has changed'
                    : row.reference.startsWith('storage:ready:')
                      ? 'Your item is ready. Check your collection deadline'
                      : 'Collection reminder: check your pickup deadline'
                : row.reference?.startsWith('watch-live:')
                  ? 'An item you watched is live. Bidding is open'
                  : row.reference?.startsWith('watch-soon:')
                    ? 'An item you watched starts soon. Check its launch time'
                    : row.reference?.startsWith('staff-refund:')
                      ? 'A refund was paid to your wallet'
                      : row.reference?.startsWith('invoice:')
                        ? 'Your invoice was sent again'
                        : row.reference?.startsWith('rebid:')
                          ? 'A deal reopened. Place a fresh bid if interested'
                          : row.reference?.startsWith('bid-cancel:')
                            ? 'Your bid cancellation is complete; view the fee in your wallet'
                            : row.reference?.startsWith('prebid:')
                              ? 'Your pre-bid was cancelled; reserved funds were released'
                              : row.reference?.startsWith('support:')
                                ? supportNotice(row.payloadCiphertext)
                                : row.reference?.startsWith('withdrawal:')
                                  ? row.reference.endsWith(':levy_returned')
                                    ? 'The ₦50 stamp duty is back in your wallet'
                                    : row.reference.endsWith(':levy_kept')
                                      ? 'Paystack kept the ₦50 stamp duty on your withdrawal'
                                      : row.reference.endsWith(':review')
                                        ? 'Your withdrawal is being reviewed'
                                        : row.reference.endsWith(':received')
                                          ? 'We’ve received your withdrawal'
                                          : row.reference.endsWith(
                                                ':id_requested',
                                              )
                                            ? 'Please confirm your identity for your withdrawal'
                                            : row.reference.endsWith(
                                                  ':rejected',
                                                )
                                              ? 'Your withdrawal was declined; the money is back in your wallet'
                                              : row.reference.endsWith(
                                                    ':cancelled',
                                                  )
                                                ? 'Your withdrawal was cancelled'
                                                : row.reference.endsWith(
                                                      ':success',
                                                    )
                                                  ? 'Your withdrawal was sent'
                                                  : row.reference.endsWith(
                                                        ':reversed',
                                                      )
                                                    ? 'Your withdrawal was reversed'
                                                    : 'Your withdrawal did not complete'
                                  : row.reference?.startsWith('bid-placed:')
                                    ? 'Your bid is live. You are the highest bidder'
                                    : row.reference?.startsWith(
                                          'wallet-funded:',
                                        )
                                      ? 'Your wallet has been funded'
                                      : row.reference?.startsWith('outbid:')
                                        ? 'You were outbid. View item to bid again'
                                        : row.reference?.startsWith(
                                              'watch-lost:',
                                            )
                                          ? 'Another buyer won an item you watched'
                                          : row.reference?.startsWith(
                                                'bid-lost:',
                                              )
                                            ? 'Another buyer won an item you bid on'
                                            : row.reference?.startsWith(
                                                  'purchase:',
                                                )
                                              ? 'Your Buy Now purchase is confirmed'
                                              : 'Your deal result is ready',
        href: row.reference?.startsWith('watch-ending:')
          ? `/lots/${z.uuid().parse(row.reference.split(':')[1])}`
          : row.reference?.startsWith('saved-search:')
            ? `/lots/${z.uuid().parse(row.reference.split(':')[2])}`
            : row.reference?.startsWith('lot-message:')
              ? '/lots/' + z.uuid().parse(row.reference.split(':')[1])
              : row.reference?.startsWith('storage:')
                ? '/awaiting-pickup'
                : row.reference?.startsWith('watch-live:') ||
                    row.reference?.startsWith('watch-soon:')
                  ? '/lots/' + z.uuid().parse(row.reference.split(':')[1])
                  : // The installed app refuses any other invoice address.
                    row.reference?.startsWith('invoice:')
                    ? '/invoices'
                    : row.reference?.startsWith('staff-refund:')
                      ? '/wallet'
                      : row.reference?.startsWith('rebid:') ||
                          row.reference?.startsWith('bid-cancel:')
                        ? '/lots/' + z.uuid().parse(row.reference.split(':')[1])
                        : row.reference?.startsWith('prebid:')
                          ? '/upcoming-deals'
                          : row.reference?.startsWith('support:')
                            ? '/customer-service?conversation=' +
                              z.uuid().parse(row.reference.split(':')[1])
                            : row.reference?.startsWith('withdrawal:')
                              ? '/wallet'
                              : row.reference?.startsWith('bid-placed:')
                                ? `/lots/${z.uuid().parse(row.reference.split(':')[3])}`
                                : row.reference?.startsWith('wallet-funded:')
                                  ? '/wallet'
                                  : row.reference?.startsWith('outbid:')
                                    ? `/lots/${z.uuid().parse(row.reference.split(':')[3])}`
                                    : row.reference?.startsWith(
                                          'watch-lost:',
                                        ) ||
                                        row.reference?.startsWith('bid-lost:')
                                      ? `/lots/${z.uuid().parse(row.reference.split(':')[1])}`
                                      : row.reference?.startsWith('purchase:')
                                        ? '/awaiting-pickup'
                                        : '/invoices',
        createdAt: row.createdAt.toISOString(),
        readAt: row.readAt?.toISOString() ?? null,
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.id, last.createdAt, scope)
          : null,
    });
  }
  readonly db;
  constructor(databaseUrl?: string) {
    this.db = createDatabase(databaseUrl ?? process.env.DATABASE_URL);
  }
  async onModuleDestroy() {
    await this.db.$disconnect();
  }

  async watch(userId: string, lotId: string, watching: boolean) {
    const lot = await this.db.lot.findFirst({
      // Coming-soon drafts can be watched (alerts when they're scheduled).
      where: { id: lotId, ...visibleLot(catalogueRules.publicStatuses) },
      select: { id: true },
    });
    if (!lot) throw new NotFoundException();
    if (watching)
      await this.db.watchlist.upsert({
        where: { userId_lotId: { userId, lotId } },
        create: { userId, lotId },
        update: {},
      });
    else await this.db.watchlist.deleteMany({ where: { userId, lotId } });
    return { watching };
  }
  async watched(userId: string, lotIds: string[]) {
    const rows = await this.db.watchlist.findMany({
      where: { userId, lotId: { in: lotIds } },
      select: { lotId: true },
    });
    return { lotIds: rows.map((row) => row.lotId) };
  }
  /** The buyer's own position on up to 50 displayed lots, in one query. */
  async bidStatus(userId: string, lotIds: string[]) {
    const lots = await this.db.lot.findMany({
      where: { id: { in: lotIds }, bids: { some: { userId } } },
      select: {
        id: true,
        status: true,
        bidRound: true,
        settlement: { select: { winnerId: true } },
        cancellationApprovals: {
          where: {
            buyerId: userId,
            status: { in: ['committed', 'completed'] },
          },
          select: { id: true },
          take: 1,
        },
        purchases: {
          where: { status: 'paid' },
          select: { id: true },
          take: 1,
        },
        bids: {
          where: { userId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: {
            acceptance: { select: { intent: { select: { bidRound: true } } } },
          },
        },
      },
    });
    const items = lots.flatMap(
      (lot): { lotId: string; state: 'bidding' | 'won' | 'lost' }[] => {
        const outcome = bidOutcome(
          userId,
          lot,
          lot.bids[0]?.acceptance?.intent.bidRound ?? 0,
        );
        if (outcome === 'won' || outcome === 'lost')
          return [{ lotId: lot.id, state: outcome }];
        if (outcome === 'pending' && ['open', 'closing'].includes(lot.status))
          return [{ lotId: lot.id, state: 'bidding' as const }];
        return [];
      },
    );
    return bidStatusSchema.parse({ items });
  }
  async watchCount(userId: string) {
    return {
      count: await this.db.watchlist.count({
        where: {
          userId,
          lot: {
            AND: [visibleLot(catalogueRules.browseStatuses), notWonLot(userId)],
          },
        },
      }),
    };
  }
  async lotHistory(lotId: string, limit: number, cursor?: string) {
    const lot = await this.db.lot.findFirst({
      // A coming-soon draft has no bids yet: an empty history, not an error.
      where: { id: lotId, ...visibleLot(catalogueRules.publicStatuses) },
      select: { id: true },
    });
    if (!lot) throw new NotFoundException();
    const scope = `lot-history:${lotId}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.bid.findMany({
      where: {
        lotId,
        role: 'request',
        acceptanceId: { not: null },
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        createdAt: true,
        acceptance: { select: { result: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        ...bidHistoryPrice(row.acceptance?.result, lotId),
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.id, last.createdAt, scope)
          : null,
    };
  }
  async watches(userId: string, limit: number, cursor?: string) {
    const scope = `watch:${userId}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.watchlist.findMany({
      where: {
        userId,
        lot: visibleLot(catalogueRules.publicStatuses),
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), lotId: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { lotId: 'desc' }],
      take: limit + 1,
      select: { lot: { select: lotSelect }, createdAt: true, lotId: true },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return watchPageSchema.parse({
      items: page.map(({ lot, createdAt }) => ({
        lot: buyerLot(lot),
        createdAt: createdAt.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.lotId, last.createdAt, scope)
          : null,
    });
  }
  async preBids(
    userId: string,
    limit: number,
    cursor?: string,
    view: 'incoming' | 'cancelled' = 'incoming',
  ) {
    const scope = `prebid:${userId}:${view}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.preBid.findMany({
      where: {
        userId,
        status:
          view === 'incoming' ? { in: ['active', 'launching'] } : 'cancelled',
        ...(view === 'incoming' ? { lot: { status: 'scheduled' } } : {}),
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        lot: { select: { ...lotSelect, startAt: true } },
        hold: { select: { status: true, amountKobo: true } },
      },
    });
    const page = rows.slice(0, limit),
      last = page.at(-1);
    const serverTime = new Date().toISOString();
    return buyerPreBidPageSchema.parse({
      items: page.map((row) => ({
        id: row.id,
        lotId: row.lotId,
        lot: buyerLot(row.lot),
        maxKobo: fromLedgerKobo(row.maxKobo),
        totalKobo: fromLedgerKobo(row.totalKobo),
        reservedKobo:
          row.hold.status === 'active'
            ? fromLedgerKobo(row.hold.amountKobo)
            : 0,
        feeVersion: row.feeVersion,
        revision: row.revision,
        status: row.status,
        startsAt: row.lot.startAt.toISOString(),
        serverTime,
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.id, last.createdAt, scope)
          : null,
      serverTime,
    });
  }
  async bids(userId: string, limit: number, cursor?: string, lotId?: string) {
    const scope = lotId ? `bid:${userId}:${lotId}` : `bid:${userId}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.bid.findMany({
      where: {
        userId,
        ...(lotId ? { lotId } : {}),
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        lot: {
          select: {
            ...lotSelect,
            settlement: { select: { winnerId: true } },
            bidRound: true,
            cancellationApprovals: {
              where: {
                buyerId: userId,
                status: { in: ['committed', 'completed'] },
              },
              select: { id: true },
              take: 1,
            },
            purchases: {
              where: { status: 'paid' },
              select: { id: true },
              take: 1,
            },
          },
        },
        amountKobo: true,
        isProxy: true,
        acceptance: { select: { intent: { select: { bidRound: true } } } },
        createdAt: true,
      },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return buyerBidPageSchema.parse({
      items: page.map((row) => ({
        id: row.id,
        lot: buyerLot(row.lot),
        amountKobo: fromLedgerKobo(row.amountKobo),
        automatic: row.isProxy,
        cancellationReason: row.lot.cancellationApprovals.length
          ? 'staff_cancelled'
          : (row.acceptance?.intent.bidRound ?? 0) < row.lot.bidRound
            ? 'reopened'
            : row.lot.purchases.length
              ? 'fixed_price'
              : undefined,
        outcome: bidOutcome(
          userId,
          row.lot,
          row.acceptance?.intent.bidRound ?? 0,
        ),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.id, last.createdAt, scope)
          : null,
    });
  }
  async invoices(
    userId: string,
    limit: number,
    cursor?: string,
    view: 'all' | 'purchases' | 'collections' = 'all',
  ) {
    const scope =
      view === 'all' ? `invoice:${userId}` : `invoice:${userId}:${view}`;
    const anchor = decode(cursor, scope);
    const rows = await this.db.invoice.findMany({
      where: {
        userId,
        ...(view === 'purchases' ? { purchase: { isNot: null } } : {}),
        ...(view === 'collections'
          ? {
              status: 'paid',
              fulfilment: {
                is: {
                  type: 'pickup',
                  status: { in: [...awaitingPickupStatuses] },
                  collectedAt: null,
                },
              },
            }
          : {}),
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: new Date(anchor.at) } },
                { createdAt: new Date(anchor.at), id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      select: invoiceSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return buyerInvoicePageSchema.parse({
      items: page.map((row) => ({
        ...money(row),
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor:
        rows.length > limit && last
          ? next(last.id, last.createdAt, scope)
          : null,
    });
  }
  async invoice(userId: string, id: string) {
    const row = await this.db.invoice.findFirst({
      where: { id, userId },
      select: {
        ...invoiceSelect,
        lines: {
          select: {
            lot: { select: lotSelect },
            totalKobo: true,
            storageCase: true,
          },
        },
        fulfilment: {
          select: { status: true, location: { select: { name: true } } },
        },
      },
    });
    if (!row) throw new NotFoundException();
    const { fulfilment, lines, ...summary } = row;
    return buyerInvoiceDetailSchema.parse({
      ...money(summary),
      createdAt: row.createdAt.toISOString(),
      lines: lines.map((line) => ({
        lot: buyerLot(line.lot),
        totalKobo: fromLedgerKobo(line.totalKobo),
        storage: line.storageCase
          ? {
              dueAt: line.storageCase.dueAt.toISOString(),
              dailyKobo: fromLedgerKobo(line.storageCase.dailyKobo),
              capKobo: fromLedgerKobo(line.storageCase.capKobo),
              outstandingKobo: storageCaseCharge(line.storageCase, new Date())
                .outstandingKobo,
              waived: line.storageCase.waived,
            }
          : null,
      })),
      pickup: fulfilment
        ? { location: fulfilment.location.name, status: fulfilment.status }
        : null,
    });
  }
}
