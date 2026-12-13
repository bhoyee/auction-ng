import { requireStaffPermission } from '../auth/staff-access';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  catalogueDetailSchema,
  publicLotResultSchema,
  fromLedgerKobo,
  catalogueLotSchema,
  catalogueImageSchema,
  draftLotSchema,
  imageRules,
  catalogueRules,
  pastAuctionPageSchema,
  type CatalogueList,
  batchPickProblem,
  type CreateLotInput,
  type EditLotInput,
  type ImageUploadInput,
  merchandisingRules,
  topDealAdminLotSchema,
  topDealAdminPageSchema,
  topDealEditSchema,
  autoRelistEditSchema,
  fixedPriceEditSchema,
  dealBandsMatch,
  dealPageSchema,
  type DealFilters,
  type PublicBrowseState,
  publicConditionListSchema,
  BRAND_FIELD_KEY,
} from '@auction-ng/shared';
import { createDatabase } from '../database/client';
import {
  lotSetupReferences,
  publishProblems,
} from '../lot-setup/publish-rules';
import type { Prisma } from '../generated/prisma/client';
import { encryptPii } from '../security/pii';
import { generateImages, generateSharePreview } from './image-processing';
import type { ImageStore } from './image-store';
import { comingSoonLot } from './public-lots';
import {
  COMING_SOON_MAX,
  comingSoonCursorSchema,
  comingSoonOrder,
  comingSoonPage,
} from './coming-soon-order';
import { effectiveCategory } from '../lot-setup/category-service';

const include = {
  _count: { select: { bids: true } },
  category: true,
  location: true,
  images: {
    where: { thumbnailUrl: { not: null } },
    orderBy: { sortOrder: 'asc' as const },
    take: imageRules.maxImages,
  },
} satisfies Prisma.LotInclude;
type Lot = Prisma.LotGetPayload<{ include: typeof include }>;
type Tx = Prisma.TransactionClient;
const anchorSchema = z
  .object({
    id: z.uuid(),
    value: z.string().max(100),
    filter: z.string().max(1000),
  })
  .strict();
const encode = (id: string, value: string, filter: string) =>
  Buffer.from(JSON.stringify({ id, value, filter })).toString('base64url');

function decode(cursor: string | undefined, filter: string) {
  if (!cursor) return undefined;
  try {
    const parsed = anchorSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString()),
    );
    if (parsed.filter !== filter) throw new Error();
    return parsed;
  } catch {
    throw new BadRequestException('Use the next cursor with the same filters.');
  }
}
function image(row: Lot['images'][number]) {
  return catalogueImageSchema.parse({
    id: row.id,
    url: row.url,
    thumbnailUrl: row.thumbnailUrl,
    sortOrder: row.sortOrder,
    width: row.width,
    height: row.height,
    thumbnailBytes: row.thumbnailBytes,
  });
}
function dto(lot: Lot) {
  return catalogueLotSchema.parse({
    fixedPriceKobo:
      lot.fixedPriceKobo === null ? null : Number(lot.fixedPriceKobo),
    isTopDeal: lot.isTopDeal,
    comingSoon: lot.status === 'draft' && lot.comingSoonAt !== null,
    topDealOrder: lot.topDealOrder,
    id: lot.id,
    lotNumber: lot.lotNumber,
    title: lot.title,
    bidCount: lot._count.bids,
    condition: lot.condition,
    status: lot.status,
    categoryId: lot.categoryId,
    locationId: lot.locationId,
    startPriceKobo: Number(lot.startPriceKobo),
    retailPriceKobo: Number(lot.retailPriceKobo),
    currentPriceKobo: null,
    priceSource: 'unavailable',
    createdAt: lot.createdAt.toISOString(),
    startsAt: lot.startAt.toISOString(),
    endsAt: new Date(
      lot.pausedAt
        ? Date.now() + Math.max(0, lot.endAt.getTime() - lot.pausedAt.getTime())
        : lot.endAt.getTime(),
    ).toISOString(),
    category: {
      id: lot.category.id,
      name: lot.category.name,
      slug: lot.category.slug,
      parentId: lot.category.parentId,
    },
    location: {
      id: lot.location.id,
      name: lot.location.name,
      code: lot.location.code,
    },
    thumbnail: lot.images[0] ? image(lot.images[0]) : null,
    secondaryThumbnailUrl: lot.images[1]?.thumbnailUrl ?? null,
  });
}
function draft(lot: Prisma.LotGetPayload<object>) {
  return draftLotSchema.parse({
    id: lot.id,
    lotNumber: lot.lotNumber,
    title: lot.title,
    description: lot.description,
    condition: lot.condition,
    retailPriceKobo: Number(lot.retailPriceKobo),
    startPriceKobo: Number(lot.startPriceKobo),
    categoryId: lot.categoryId,
    binId: lot.binId,
    brandId: lot.brandId,
    details: lot.details ?? {},
    locationId: lot.locationId,
    startsAt: lot.startAt.toISOString(),
    endsAt: lot.endAt.toISOString(),
    status: lot.status,
    updatedAt: lot.updatedAt.toISOString(),
  });
}
function fields(input: Partial<CreateLotInput>) {
  const { startsAt, endsAt, ...rest } = input;
  return {
    ...rest,
    ...(startsAt ? { startAt: new Date(startsAt) } : {}),
    ...(endsAt ? { endAt: new Date(endsAt) } : {}),
  };
}
async function audit(
  tx: Tx,
  actorId: string,
  action: string,
  entityId: string,
  before: unknown,
  after: unknown,
) {
  await tx.auditLog.create({
    data: {
      actorId,
      action,
      entityType: 'lot',
      entityId,
      beforeCiphertext:
        before === null ? null : encryptPii(JSON.stringify(before), 'audit'),
      afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
    },
  });
}
/**
 * Upcoming search (2026-12-13): every word must appear in the item name,
 * brand or lot number. Upcoming lists are small, so no search index is needed.
 */
export function upcomingWords(q?: string): Prisma.LotWhereInput {
  const words = (q ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return {};
  return {
    AND: words.map((word) => ({
      OR: [
        { title: { contains: word, mode: 'insensitive' as const } },
        { lotNumber: { contains: word, mode: 'insensitive' as const } },
        {
          brand: { name: { contains: word, mode: 'insensitive' as const } },
        },
      ],
    })),
  };
}
export class CatalogueService {
  readDealStates?: (
    ids: string[],
  ) => Promise<{ states: (PublicBrowseState | null)[]; serverTime: string }>;
  readonly db: ReturnType<typeof createDatabase>;
  private processing = 0;
  /** Recent link-preview pictures by photo address; photos never change in place. */
  private readonly sharePreviews = new Map<string, Buffer>();
  constructor(
    databaseUrl?: string,
    private readonly store?: ImageStore,
    onQuery?: (query: string) => void,
  ) {
    this.db = createDatabase(databaseUrl ?? process.env.DATABASE_URL, onQuery);
  }
  async onModuleDestroy() {
    await this.db.$disconnect();
  }
  async pastAuctions(input: { limit: number; cursor?: string }) {
    const filter = 'paid-past-auctions-v1';
    const cursor = decode(input.cursor, filter);
    if (cursor && !z.iso.datetime().safeParse(cursor.value).success)
      throw new BadRequestException('Invalid past deals cursor.');
    const now = new Date();
    const rows = await this.db.lot.findMany({
      where: {
        status: 'closed',
        endAt: { lte: now },
        invoiceLines: { some: { invoice: { status: 'paid' } } },
        ...(cursor
          ? {
              OR: [
                { endAt: { lt: new Date(cursor.value) } },
                { endAt: new Date(cursor.value), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ endAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      include: {
        ...include,
        invoiceLines: {
          where: { invoice: { status: 'paid' } },
          select: { hammerKobo: true },
          take: 1,
        },
      },
    });
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return pastAuctionPageSchema.parse({
      items: items.map((lot) => ({
        ...dto(lot),
        finalPriceKobo: Number(lot.invoiceLines[0]?.hammerKobo),
      })),
      nextCursor:
        rows.length > input.limit && last
          ? encode(last.id, last.endAt.toISOString(), filter)
          : null,
      serverTime: now.toISOString(),
    });
  }
  async list(input: CatalogueList) {
    const now = new Date();
    const filter = JSON.stringify([
      input.categoryId ?? null,
      input.locationId ?? null,
      input.endingSoon ?? false,
      input.minPriceKobo ?? null,
      input.maxPriceKobo ?? null,
      input.topDeals ?? false,
    ]);
    const cursor = decode(input.cursor, filter);
    if (
      cursor &&
      !(input.topDeals
        ? /^\d{1,4}$/.test(cursor.value)
        : z.iso.datetime().safeParse(cursor.value).success)
    )
      throw new BadRequestException('Invalid catalogue cursor.');
    const rows = await this.db.lot.findMany({
      where: {
        status: {
          in: [...catalogueRules.endingSoonStatuses],
        },
        startAt: { lte: now },
        categoryId: input.categoryId,
        locationId: input.locationId,
        startPriceKobo: { gte: input.minPriceKobo, lte: input.maxPriceKobo },
        ...(input.topDeals ? { isTopDeal: true } : {}),
        AND: [
          {
            OR: [
              { pausedAt: { not: null } },
              {
                endAt: {
                  gt: new Date(
                    now.getTime() +
                      (input.topDeals ? merchandisingRules.closingWindowMs : 0),
                  ),
                  ...(input.endingSoon
                    ? { lte: new Date(now.getTime() + imageRules.endingSoonMs) }
                    : {}),
                },
              },
            ],
          },
        ],
        ...(cursor
          ? {
              OR: input.topDeals
                ? [
                    { topDealOrder: { gt: Number(cursor.value) } },
                    {
                      topDealOrder: Number(cursor.value),
                      id: { gt: cursor.id },
                    },
                  ]
                : [
                    { endAt: { gt: new Date(cursor.value) } },
                    { endAt: new Date(cursor.value), id: { gt: cursor.id } },
                  ],
            }
          : {}),
      },
      orderBy: input.topDeals
        ? [{ topDealOrder: 'asc' }, { id: 'asc' }]
        : [{ endAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      include,
    });
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items: items.map(dto),
      nextCursor:
        rows.length > input.limit && last
          ? encode(
              last.id,
              input.topDeals
                ? String(last.topDealOrder)
                : last.endAt.toISOString(),
              filter,
            )
          : null,
      serverTime: now.toISOString(),
    };
  }
  async upcoming(input: { limit: number; cursor?: string; q?: string }) {
    const cursor = decode(input.cursor, 'upcoming-v1');
    if (cursor && !z.iso.datetime().safeParse(cursor.value).success)
      throw new BadRequestException('Invalid upcoming cursor.');
    const now = new Date();
    const rows = await this.db.lot.findMany({
      where: {
        status: 'scheduled',
        endAt: { gt: now },
        ...upcomingWords(input.q),
        ...(cursor
          ? {
              OR: [
                { startAt: { gt: new Date(cursor.value) } },
                { startAt: new Date(cursor.value), id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      include,
    });
    const items = rows.slice(0, input.limit),
      last = items.at(-1);
    return {
      items: items.map(dto),
      nextCursor:
        rows.length > input.limit && last
          ? encode(last.id, last.startAt.toISOString(), 'upcoming-v1')
          : null,
      serverTime: now.toISOString(),
    };
  }
  /**
   * Coming soon, date to be announced (owner decision 2026-11-14). Order
   * (owner, 2026-12-02): items announced in the last 2 days first, newest
   * first; then everything else in a shuffle that changes once a day at
   * midnight Lagos time and is the same for every buyer that day. The cursor
   * keeps the day and the moment the list was first read, so paging stays
   * consistent across midnight and new announcements don't shift pages.
   */
  async comingSoon(input: { limit: number; cursor?: string; q?: string }) {
    const cursor = decode(input.cursor, 'coming-soon-v2');
    const now = new Date();
    let page = comingSoonPage(now);
    if (cursor) {
      const parsed = comingSoonCursorSchema.safeParse(
        (() => {
          try {
            return JSON.parse(cursor.value) as unknown;
          } catch {
            return null;
          }
        })(),
      );
      if (!parsed.success)
        throw new BadRequestException('Invalid coming soon cursor.');
      page = parsed.data;
    }
    const anchor = new Date(page.t);
    const all = await this.db.lot.findMany({
      where: {
        ...comingSoonLot,
        comingSoonAt: { not: null, lte: anchor },
        ...upcomingWords(input.q),
      },
      select: { id: true, comingSoonAt: true },
      take: COMING_SOON_MAX,
    });
    const order = comingSoonOrder(all, page.d, anchor);
    const ids = order.slice(page.o, page.o + input.limit);
    const rows = ids.length
      ? await this.db.lot.findMany({ where: { id: { in: ids } }, include })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = ids
      .map((id) => byId.get(id))
      .filter((row): row is NonNullable<typeof row> => !!row);
    const last = ids.at(-1);
    return {
      items: items.map(dto),
      nextCursor:
        order.length > page.o + input.limit && last
          ? encode(
              last,
              JSON.stringify({ ...page, o: page.o + input.limit }),
              'coming-soon-v2',
            )
          : null,
      serverTime: now.toISOString(),
    };
  }
  async deals(input: DealFilters) {
    if (!this.readDealStates)
      throw new ServiceUnavailableException(
        'Live filters are unavailable. Try again.',
      );
    const { cursor: rawCursor, limit, ...selections } = input;
    const filter = `deals-v1:${JSON.stringify(selections)}`;
    const cursor = decode(rawCursor, filter);
    const top = input.section === 'top-deals';
    if (
      cursor &&
      !(top
        ? /^\d{1,4}$/.test(cursor.value)
        : z.iso.datetime().safeParse(cursor.value).success)
    )
      throw new BadRequestException('Invalid deals cursor.');
    const rows = await this.db.lot.findMany({
      where: {
        status: { in: ['open', 'closing'] },
        startAt: { lte: new Date() },
        // A main category also lists its sub-categories' deals (2026-12-13).
        ...(input.categoryId
          ? {
              category: {
                OR: [{ id: input.categoryId }, { parentId: input.categoryId }],
              },
            }
          : {}),
        condition: { in: input.conditions },
        ...(top ? { isTopDeal: true } : {}),
        // Instant Win: lots offering Buy Now, the same rule the lot page uses
        // to show the purchase panel.
        ...(input.section === 'instant-win'
          ? { fixedPriceKobo: { not: null } }
          : {}),
        ...(cursor
          ? {
              OR: top
                ? [
                    { topDealOrder: { gt: Number(cursor.value) } },
                    {
                      topDealOrder: Number(cursor.value),
                      id: { gt: cursor.id },
                    },
                  ]
                : [
                    { endAt: { gt: new Date(cursor.value) } },
                    { endAt: new Date(cursor.value), id: { gt: cursor.id } },
                  ],
            }
          : {}),
      },
      orderBy: top
        ? [{ topDealOrder: 'asc' }, { id: 'asc' }]
        : [{ endAt: 'asc' }, { id: 'asc' }],
      take: 201,
      include: { ...include, images: { ...include.images, take: 2 } },
    });
    const candidates = rows.slice(0, 200);
    const live = await this.readDealStates(candidates.map((row) => row.id));
    const now = Date.parse(live.serverTime);
    const items: ReturnType<typeof dto>[] = [];
    let scanned = 0,
      unavailableLiveCount = 0;
    for (const row of candidates) {
      const state = live.states[scanned];
      scanned++;
      if (!state) {
        unavailableLiveCount++;
        continue;
      }
      const buyNowPrice =
        input.section === 'instant-win' && row.fixedPriceKobo !== null
          ? Number(row.fixedPriceKobo)
          : undefined;
      if (!dealBandsMatch(state, input, now, buyNowPrice)) continue;
      const remaining = state.endsAt - now;
      if (top && remaining <= merchandisingRules.closingWindowMs) continue;
      if (
        input.section === 'ending-soon' &&
        remaining > imageRules.endingSoonMs
      )
        continue;
      items.push({ ...dto(row), endsAt: new Date(state.endsAt).toISOString() });
      if (items.length === limit) break;
    }
    const last = candidates[scanned - 1];
    return dealPageSchema.parse({
      items,
      serverTime: live.serverTime,
      unavailableLiveCount,
      nextCursor:
        rows.length > scanned && last
          ? encode(
              last.id,
              top ? String(last.topDealOrder) : last.endAt.toISOString(),
              filter,
            )
          : null,
    });
  }
  private async merchandisingAdmin(tx: Tx, actorId: string) {
    await requireStaffPermission(tx, actorId, 'auctions.manage');
  }

  async merchandisingList(
    actorId: string,
    input: {
      limit: number;
      cursor?: string;
      reference?: string;
      unsoldOnly?: boolean;
    },
  ) {
    if (input.cursor && !z.uuid().safeParse(input.cursor).success)
      throw new BadRequestException('Invalid admin lot cursor.');
    return this.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'inventory.read');
      const rows = await tx.lot.findMany({
        where: {
          archivedAt: null,
          ...(input.cursor ? { id: { gt: input.cursor } } : {}),
          ...(input.reference ? { lotNumber: input.reference } : {}),
          ...(input.unsoldOnly
            ? {
                status: 'closed',
                settlement: { is: { status: 'unsold', relistLotId: null } },
              }
            : {}),
        },
        orderBy: { id: 'asc' },
        take: input.limit + 1,
        include,
      });
      const items = rows.slice(0, input.limit);
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'lots.top_deals_viewed',
          entityType: 'catalogue',
          entityId: 'top-deals',
          afterCiphertext: encryptPii(
            JSON.stringify({
              reference: input.reference ?? null,
              returned: items.length,
            }),
            'audit',
          ),
        },
      });
      return topDealAdminPageSchema.parse({
        items: items.map((lot) => ({
          ...dto(lot),
          autoRelistEnabled: lot.autoRelistEnabled,
          autoRelistCount: lot.autoRelistCount,
          updatedAt: lot.updatedAt.toISOString(),
        })),
        nextCursor: rows.length > input.limit ? items.at(-1)?.id : null,
      });
    });
  }
  async editTopDeal(
    actorId: string,
    id: string,
    input: z.infer<typeof topDealEditSchema>,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.merchandisingAdmin(tx, actorId);
      await tx.$queryRaw`SELECT id FROM lots WHERE id=${id}::uuid FOR UPDATE`;
      const before = await tx.lot.findUnique({ where: { id }, include });
      if (!before) throw new NotFoundException('Lot not found.');
      if (before.updatedAt.toISOString() !== input.expectedUpdatedAt)
        throw new ConflictException(
          'This lot changed. Reload it before saving.',
        );
      if (
        input.isTopDeal &&
        (!merchandisingRules.editableStatuses.some(
          (status) => status === before.status,
        ) ||
          // A draft's end time is only a placeholder until it's scheduled.
          (before.status !== 'draft' && before.endAt <= new Date()))
      )
        throw new ConflictException(
          'Only upcoming or active lots can be featured.',
        );
      const updated = await tx.lot.update({
        where: { id },
        data: {
          isTopDeal: input.isTopDeal,
          topDealOrder: input.topDealOrder,
          updatedAt: new Date(
            Math.max(Date.now(), before.updatedAt.getTime() + 1),
          ),
        },
        include,
      });
      await audit(
        tx,
        actorId,
        'lots.top_deal_updated',
        id,
        { isTopDeal: before.isTopDeal, topDealOrder: before.topDealOrder },
        { isTopDeal: updated.isTopDeal, topDealOrder: updated.topDealOrder },
      );
      return topDealAdminLotSchema.parse({
        ...dto(updated),
        autoRelistEnabled: updated.autoRelistEnabled,
        autoRelistCount: updated.autoRelistCount,
        updatedAt: updated.updatedAt.toISOString(),
      });
    });
  }
  async editAutoRelist(
    actorId: string,
    id: string,
    input: z.infer<typeof autoRelistEditSchema>,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.merchandisingAdmin(tx, actorId);
      await tx.$queryRaw`SELECT id FROM lots WHERE id=${id}::uuid FOR UPDATE`;
      const before = await tx.lot.findUnique({ where: { id }, include });
      if (!before) throw new NotFoundException('Lot not found.');
      if (
        before.updatedAt.toISOString() !== input.expectedUpdatedAt ||
        !['draft', 'scheduled', 'open', 'closing'].includes(before.status) ||
        before.endAt <= new Date()
      )
        throw new ConflictException(
          'This deal changed or ended. Reload before saving.',
        );
      const updated = await tx.lot.update({
        where: { id },
        data: {
          autoRelistEnabled: input.autoRelistEnabled,
          updatedAt: new Date(
            Math.max(Date.now(), before.updatedAt.getTime() + 1),
          ),
        },
        include,
      });
      await audit(
        tx,
        actorId,
        'lots.auto_relist_updated',
        id,
        { autoRelistEnabled: before.autoRelistEnabled },
        { autoRelistEnabled: updated.autoRelistEnabled },
      );
      return topDealAdminLotSchema.parse({
        ...dto(updated),
        autoRelistEnabled: updated.autoRelistEnabled,
        autoRelistCount: updated.autoRelistCount,
        updatedAt: updated.updatedAt.toISOString(),
      });
    });
  }
  async editFixedPrice(
    actorId: string,
    id: string,
    input: z.infer<typeof fixedPriceEditSchema>,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.merchandisingAdmin(tx, actorId);
      await tx.$queryRaw`SELECT id FROM lots WHERE id=${id}::uuid FOR UPDATE`;
      const before = await tx.lot.findUnique({ where: { id }, include });
      if (!before) throw new NotFoundException();
      if (
        before.updatedAt.toISOString() !== input.expectedUpdatedAt ||
        !['draft', 'scheduled', 'open', 'closing'].includes(before.status) ||
        before.endAt <= new Date()
      )
        throw new ConflictException(
          'Reload this deal before changing its fixed price.',
        );
      if (
        await tx.purchase.findFirst({
          where: {
            lotId: id,
            status: 'pending',
            expiresAt: { gt: new Date() },
          },
        })
      )
        throw new ConflictException(
          'Wait until the current checkout reservation ends.',
        );
      const updated = await tx.lot.update({
        where: { id },
        data: {
          fixedPriceKobo:
            input.fixedPriceKobo === null ? null : BigInt(input.fixedPriceKobo),
          updatedAt: new Date(
            Math.max(Date.now(), before.updatedAt.getTime() + 1),
          ),
        },
        include,
      });
      await audit(
        tx,
        actorId,
        'lots.fixed_price_updated',
        id,
        { fixedPriceKobo: before.fixedPriceKobo?.toString() ?? null },
        { fixedPriceKobo: updated.fixedPriceKobo?.toString() ?? null },
      );
      return topDealAdminLotSchema.parse({
        ...dto(updated),
        autoRelistEnabled: updated.autoRelistEnabled,
        autoRelistCount: updated.autoRelistCount,
        updatedAt: updated.updatedAt.toISOString(),
      });
    });
  }
  async result(id: string) {
    const lot = await this.db.lot.findFirst({
      where: {
        id,
        OR: [
          { status: { in: [...catalogueRules.publicStatuses] } },
          comingSoonLot,
          {
            status: 'cancelled',
            // Lots deleted while live (no bids) are gone for buyers.
            deletedAt: null,
            controls: {
              some: {
                operation: 'cancel',
                status: { in: ['committed', 'completed'] },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        status: true,
        settlement: { select: { status: true } },
        invoiceLines: {
          where: { invoice: { status: 'paid' } },
          select: { hammerKobo: true },
          take: 1,
        },
      },
    });
    if (!lot) throw new NotFoundException('This lot is not available.');
    const paid = lot.status === 'closed' ? lot.invoiceLines[0] : undefined;
    const state =
      // A coming-soon draft has not started, like a scheduled lot.
      lot.status === 'scheduled' || lot.status === 'draft'
        ? 'scheduled'
        : paid
          ? 'sold'
          : lot.settlement?.status === 'unsold'
            ? 'unsold'
            : lot.status === 'closing' ||
                lot.settlement?.status === 'frozen' ||
                lot.settlement?.status === 'payment_due'
              ? 'closing'
              : ['closed', 'cancelled'].includes(lot.status)
                ? 'closed'
                : 'open';
    return publicLotResultSchema.parse({
      lotId: lot.id,
      state,
      finalPriceKobo: paid ? fromLedgerKobo(paid.hammerKobo) : null,
      serverTime: new Date().toISOString(),
    });
  }
  async detail(id: string) {
    return this.publicDetail({ id });
  }
  /**
   * JPEG link preview of a public lot's first photo, for WhatsApp and other
   * social previews. Same visibility as the lot page.
   */
  async sharePreview(id: string) {
    const lot = await this.publicDetail({ id });
    const photo = lot.images[0];
    if (!photo) throw new NotFoundException('This lot has no photo yet.');
    const cached = this.sharePreviews.get(photo.url);
    if (cached) return cached;
    const bytes = await this.store?.readPublic?.(photo.url).catch(() => null);
    const preview = bytes
      ? await generateSharePreview(bytes).catch(() => null)
      : null;
    if (!preview) throw new NotFoundException('This lot has no photo yet.');
    if (this.sharePreviews.size >= 100) {
      const oldest = this.sharePreviews.keys().next();
      if (!oldest.done) this.sharePreviews.delete(oldest.value);
    }
    this.sharePreviews.set(photo.url, preview);
    return preview;
  }
  /** The same public lot, found by its lot code (readable addresses). */
  async detailByNumber(lotNumber: string) {
    return this.publicDetail({ lotNumber });
  }
  private async publicDetail(key: { id: string } | { lotNumber: string }) {
    const lot = await this.db.lot.findFirst({
      where: {
        ...key,
        OR: [
          { status: { in: [...catalogueRules.publicStatuses] } },
          comingSoonLot,
          {
            status: 'cancelled',
            // Lots deleted while live (no bids) are gone for buyers.
            deletedAt: null,
            controls: {
              some: {
                operation: 'cancel',
                status: { in: ['committed', 'completed'] },
              },
            },
          },
        ],
      },
      include,
    });
    if (!lot) throw new NotFoundException('This lot is not available.');
    const storagePolicy = await this.db.pickupStorageCentre.findUnique({
      where: { locationId: lot.locationId },
    });
    return catalogueDetailSchema.parse({
      pickupStorage: storagePolicy?.enabled
        ? {
            dailyKobo: fromLedgerKobo(storagePolicy.dailyKobo),
            capKobo: fromLedgerKobo(storagePolicy.capKobo),
          }
        : null,
      ...dto(lot),
      description: lot.description,
      images: lot.images.map(image),
      location: { ...dto(lot).location, address: lot.location.address },
      ...(await this.buyerFacts(lot)),
    });
  }
  /** Included items, defects, brand and the item details buyers may see. */
  private async buyerFacts(lot: Lot) {
    const [rules, brand] = await Promise.all([
      effectiveCategory(this.db, lot.category),
      lot.brandId
        ? this.db.brand.findUnique({
            where: { id: lot.brandId },
            select: { name: true },
          })
        : null,
    ]);
    const values =
      lot.details &&
      typeof lot.details === 'object' &&
      !Array.isArray(lot.details)
        ? (lot.details as Record<string, unknown>)
        : {};
    const text = (value: unknown) =>
      typeof value === 'boolean'
        ? value
          ? 'Yes'
          : 'No'
        : Array.isArray(value)
          ? value.map(String).join(', ')
          : typeof value === 'number' || typeof value === 'string'
            ? String(value).trim()
            : '';
    return {
      included: lot.included,
      defects: lot.defects,
      brand: brand?.name ?? null,
      details: rules.fields
        // Brand shows on its own; staff-only fields never reach buyers.
        .filter((f) => f.showToBuyers && f.key !== BRAND_FIELD_KEY)
        .map((f) => ({ name: f.name, value: text(values[f.key]) }))
        .filter((d) => d.value !== ''),
    };
  }
  async searchMatches(ids: string[], input: CatalogueList, now: Date) {
    if (!ids.length) return [];
    const rows = await this.db.lot.findMany({
      where: {
        id: { in: ids },
        status: { in: [...catalogueRules.endingSoonStatuses] },
        startAt: { lte: now },
        categoryId: input.categoryId,
        locationId: input.locationId,
        startPriceKobo: { gte: input.minPriceKobo, lte: input.maxPriceKobo },
        OR: [
          { pausedAt: { not: null } },
          {
            endAt: {
              gt: now,
              ...(input.endingSoon
                ? { lte: new Date(now.getTime() + imageRules.endingSoonMs) }
                : {}),
            },
          },
        ],
      },
      include,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [dto(row)] : [];
    });
  }
  // Condition labels and badge colours staff set in Lot setup, for buyer
  // badges on the website and the app. Includes switched-off conditions so
  // existing items still show their badge.
  async conditions() {
    const rows = await this.db.condition.findMany({
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
    });
    return publicConditionListSchema.parse({
      items: rows.map((r) => ({
        key: r.key,
        label: r.label,
        meaning: r.meaning,
        colour: r.colour,
        active: r.active,
      })),
    });
  }
  async categories(input: { limit: number; cursor?: string; icons?: '1' }) {
    const cursor = decode(input.cursor, 'categories');
    const rows = await this.db.category.findMany({
      where: {
        archivedAt: null,
        ...(cursor
          ? {
              OR: [
                { slug: { gt: cursor.value } },
                { slug: cursor.value, id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ slug: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      select: {
        id: true,
        name: true,
        slug: true,
        parentId: true,
        // The icon staff chose (buyer category menu and page, 2026-11-29).
        icon: true,
        _count: {
          select: {
            lots: {
              where: {
                status: { in: [...catalogueRules.endingSoonStatuses] },
                startAt: { lte: new Date() },
                endAt: { gt: new Date() },
              },
            },
          },
        },
      },
    });
    const items = rows
      .slice(0, input.limit)
      .map(({ _count, icon, ...category }) => ({
        ...category,
        // Only when asked: installed apps reject unknown fields.
        ...(input.icons ? { icon } : {}),
        activeLotCount: _count.lots,
      }));
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > input.limit && last
          ? encode(last.id, last.slug, 'categories')
          : null,
    };
  }
  async locations(input: { limit: number; cursor?: string }) {
    const cursor = decode(input.cursor, 'locations');
    const rows = await this.db.location.findMany({
      where: {
        archivedAt: null,
        ...(cursor
          ? {
              OR: [
                { code: { gt: cursor.value } },
                { code: cursor.value, id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      // The address is public: it is already shown on every lot page.
      select: { id: true, name: true, code: true, address: true },
    });
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > input.limit && last
          ? encode(last.id, last.code, 'locations')
          : null,
    };
  }
  private async staff(tx: Tx, actorId: string) {
    await requireStaffPermission(tx, actorId, 'inventory.write');
  }

  async getDraft(actorId: string, id: string) {
    return this.db.$transaction(async (tx) => {
      await this.staff(tx, actorId);
      const lot = await tx.lot.findUnique({ where: { id } });
      if (!lot || lot.status !== 'draft' || lot.archivedAt || lot.deletedAt)
        throw new NotFoundException('Draft lot not found.');
      const result = draft(lot);
      await audit(tx, actorId, 'lots.draft_viewed', id, null, { id });
      return result;
    });
  }
  private async lockDraft(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM lots WHERE id=${id}::uuid FOR UPDATE`;
    const lot = await tx.lot.findUnique({ where: { id } });
    if (!lot || lot.archivedAt || lot.deletedAt)
      throw new NotFoundException('Lot not found.');
    if (lot.status !== 'draft')
      throw new ConflictException('Only draft lots can be edited.');
    return lot;
  }
  // Photos can change on drafts, scheduled and live lots (Lots inventory,
  // owner decision 2026-11-13); never on ended, archived or deleted lots.
  private async lockPhotos(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM lots WHERE id=${id}::uuid FOR UPDATE`;
    const lot = await tx.lot.findUnique({ where: { id } });
    if (!lot || lot.archivedAt || lot.deletedAt)
      throw new NotFoundException('Lot not found.');
    if (!['draft', 'scheduled', 'open', 'closing'].includes(lot.status))
      throw new ConflictException('Photos can’t change after a lot has ended.');
    return lot;
  }
  private async references(tx: Tx, categoryId: string, locationId: string) {
    await tx.$queryRaw`SELECT id FROM categories WHERE id=${categoryId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM locations WHERE id=${locationId}::uuid FOR SHARE`;
    if (
      !(await tx.category.findFirst({
        where: { id: categoryId, archivedAt: null },
      })) ||
      !(await tx.location.findFirst({
        where: { id: locationId, archivedAt: null },
      }))
    )
      throw new BadRequestException(
        'Choose an existing category and pickup location.',
      );
  }
  async create(actorId: string, input: CreateLotInput, transaction?: Tx) {
    const work = async (tx: Tx) => {
      await this.staff(tx, actorId);
      await this.references(tx, input.categoryId, input.locationId);
      // Every new lot needs an open batch at its pickup location.
      if (!input.batchId)
        throw new BadRequestException(
          'Pick the batch this item came from. Add the batch first if it isn’t there.',
        );
      await tx.$queryRaw`SELECT id FROM batches WHERE id=${input.batchId}::uuid FOR NO KEY UPDATE`;
      const batch = await tx.batch.findUnique({ where: { id: input.batchId } });
      const problem = batch
        ? batchPickProblem({
            status: batch.status,
            locationId: batch.locationId,
            lotLocationId: input.locationId,
          })
        : 'Pick a batch from the list.';
      if (!batch || batch.deletedAt || problem)
        throw new BadRequestException(problem ?? 'Pick an active batch.');
      await lotSetupReferences(tx, {
        locationId: input.locationId,
        binId: input.binId ?? null,
        brandId: input.brandId ?? null,
      });
      if (input.lotNumber) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.lotNumber},707))`;
        if (await tx.lot.findUnique({ where: { lotNumber: input.lotNumber } }))
          throw new ConflictException('This lot number is already used.');
      }
      const row = await tx.lot.create({
        data: {
          ...fields(input),
          supplierId: batch.supplierId,
          batchId: batch.id,
          lotNumber: input.lotNumber,
          title: input.title,
          description: input.description,
          condition: input.condition,
          retailPriceKobo: BigInt(input.retailPriceKobo),
          startPriceKobo: BigInt(input.startPriceKobo),
          categoryId: input.categoryId,
          locationId: input.locationId,
          startAt: new Date(input.startsAt),
          endAt: new Date(input.endsAt),
        },
      });
      const result = draft(row);
      await audit(tx, actorId, 'lots.created', row.id, null, result);
      return result;
    };
    return transaction ? work(transaction) : this.db.$transaction(work);
  }
  async edit(actorId: string, id: string, input: EditLotInput) {
    return this.db.$transaction(async (tx) => {
      await this.staff(tx, actorId);
      const before = await this.lockDraft(tx, id);
      if (before.updatedAt.toISOString() !== input.expectedUpdatedAt)
        throw new ConflictException(
          'This lot changed. Reload it before editing.',
        );
      const { expectedUpdatedAt: _, ...changes } = input;
      void _;
      await this.references(
        tx,
        changes.categoryId ?? before.categoryId,
        changes.locationId ?? before.locationId,
      );
      // A lot moving to another location cannot keep a bin from the old one.
      const binId =
        changes.binId !== undefined
          ? changes.binId
          : changes.locationId && changes.locationId !== before.locationId
            ? null
            : before.binId;
      if (changes.locationId && changes.locationId !== before.locationId)
        changes.binId = binId;
      await lotSetupReferences(tx, {
        locationId: changes.locationId ?? before.locationId,
        binId,
        brandId:
          changes.brandId !== undefined ? changes.brandId : before.brandId,
        currentBinId: before.binId,
      });
      if (
        Date.parse(changes.endsAt ?? before.endAt.toISOString()) <=
        Date.parse(changes.startsAt ?? before.startAt.toISOString())
      )
        throw new BadRequestException('End must follow start.');
      const row = await tx.lot.update({
        where: { id },
        data: {
          ...fields(changes),
          updatedAt: new Date(
            Math.max(Date.now(), before.updatedAt.getTime() + 1),
          ),
        },
      });
      const result = draft(row);
      await audit(tx, actorId, 'lots.edited', id, draft(before), result);
      // A public "Coming soon" draft that no longer meets the publish rules
      // leaves Upcoming (owner decision 2026-11-14).
      if (row.comingSoonAt) {
        const problems = await publishProblems(tx, id);
        if (problems.length) {
          await tx.lot.update({
            where: { id },
            data: { comingSoonAt: null },
          });
          await audit(
            tx,
            actorId,
            'lots.coming_soon_updated',
            id,
            { comingSoon: true },
            { comingSoon: false, reason: problems.join(' ') },
          );
        }
      }
      return result;
    });
  }
  async beginUpload(actorId: string, lotId: string, input: ImageUploadInput) {
    const store = this.store;
    if (!store)
      throw new ServiceUnavailableException('Image storage is not configured.');
    const upload = await this.db.$transaction(async (tx) => {
      await this.staff(tx, actorId);
      await this.lockPhotos(tx, lotId);
      const requestKey = `${actorId}:${input.idempotencyKey}`;
      const prior = await tx.imageUpload.findUnique({ where: { requestKey } });
      if (prior) {
        if (
          prior.lotId !== lotId ||
          prior.sha256 !== input.sha256 ||
          prior.sizeBytes !== input.sizeBytes ||
          prior.contentType !== input.contentType ||
          prior.sortOrder !== input.sortOrder
        )
          throw new ConflictException('Use a new key for a different photo.');
        if (
          prior.status !== 'pending' ||
          prior.expiresAt.getTime() <= Date.now()
        )
          throw new ConflictException(
            'This upload finished or expired. Start a new upload.',
          );
        return prior;
      }
      const occupied = await tx.lotImage.findFirst({
        where: { lotId, sortOrder: input.sortOrder },
      });
      const pending = await tx.imageUpload.findFirst({
        where: {
          lotId,
          sortOrder: input.sortOrder,
          status: 'pending',
          expiresAt: { gt: new Date() },
        },
      });
      if (occupied || pending)
        throw new ConflictException('Choose an unused photo position.');
      const id = randomUUID();
      const objectKey = `incoming/${lotId}/${id}`;
      const row = await tx.imageUpload.create({
        data: {
          id,
          lotId,
          actorId,
          requestKey,
          objectKey,
          contentType: input.contentType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          sortOrder: input.sortOrder,
          expiresAt: new Date(Date.now() + imageRules.uploadSeconds * 1000),
        },
      });
      await audit(tx, actorId, 'lots.image_upload_requested', lotId, null, {
        uploadId: id,
        sortOrder: input.sortOrder,
      });
      return row;
    });
    const remaining = Math.floor(
      (upload.expiresAt.getTime() - Date.now()) / 1000,
    );
    if (remaining < 1)
      throw new ConflictException('This upload expired. Start a new upload.');
    return {
      uploadId: upload.id,
      uploadUrl: await store.presign(
        upload.objectKey,
        upload.contentType,
        upload.sizeBytes,
        upload.sha256,
        remaining,
      ),
      expiresAt: upload.expiresAt.toISOString(),
      headers: {
        'Content-Type': upload.contentType,
        'x-amz-meta-sha256': upload.sha256,
      },
    };
  }
  async completeUpload(actorId: string, lotId: string, uploadId: string) {
    const store = this.store;
    if (!store)
      throw new ServiceUnavailableException('Image storage is not configured.');
    const upload = await this.db.$transaction(async (tx) => {
      await this.staff(tx, actorId);
      await this.lockPhotos(tx, lotId);
      const row = await tx.imageUpload.findFirst({
        where: { id: uploadId, actorId, lotId },
      });
      if (!row) throw new NotFoundException('Upload not found.');
      return row;
    });
    if (upload.status === 'ready')
      return image(
        await this.db.lotImage.findUniqueOrThrow({ where: { id: uploadId } }),
      );
    if (upload.expiresAt.getTime() <= Date.now())
      throw new ConflictException('Upload expired. Start a new upload.');
    if (this.processing >= 2)
      throw new ServiceUnavailableException(
        'Photo processing is busy. Try again shortly.',
      );
    this.processing++;
    try {
      let bytes: Buffer;
      try {
        bytes = await store.read(upload.objectKey);
      } catch {
        throw new BadRequestException(
          'Upload the complete photo before confirming it.',
        );
      }
      if (
        bytes.length !== upload.sizeBytes ||
        createHash('sha256').update(bytes).digest('hex') !== upload.sha256
      )
        throw new BadRequestException(
          'The uploaded photo does not match the accepted file.',
        );
      const processed = await generateImages(bytes, upload.contentType);
      const prefix = `catalogue/${lotId}/${uploadId}`;
      const thumbnailUrl = await store.write(
        `${prefix}/320.webp`,
        processed.thumbnail,
      );
      const url = await store.write(`${prefix}/960.webp`, processed.display);
      return await this.db.$transaction(async (tx) => {
        await this.staff(tx, actorId);
        await this.lockPhotos(tx, lotId);
        const current = await tx.imageUpload.findUniqueOrThrow({
          where: { id: uploadId },
        });
        if (current.status === 'ready')
          return image(
            await tx.lotImage.findUniqueOrThrow({ where: { id: uploadId } }),
          );
        if (
          await tx.lotImage.findFirst({
            where: { lotId, sortOrder: upload.sortOrder },
          })
        )
          throw new ConflictException('This photo position was filled.');
        const row = await tx.lotImage.create({
          data: {
            id: uploadId,
            lotId,
            sortOrder: upload.sortOrder,
            url,
            thumbnailUrl,
            width: processed.width,
            height: processed.height,
            thumbnailBytes: processed.thumbnail.length,
          },
        });
        await tx.imageUpload.update({
          where: { id: uploadId },
          data: { status: 'ready' },
        });
        const result = image(row);
        await audit(tx, actorId, 'lots.image_added', lotId, null, result);
        return result;
      });
    } finally {
      this.processing--;
    }
  }
}
