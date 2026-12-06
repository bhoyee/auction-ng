import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  LOT_NUMBER_PATTERN,
  catalogueRules,
  lotPath,
  suggestSavedReplies,
  supportCardSchema,
  supportCardsInputSchema,
  supportLinkSearchInputSchema,
  supportLinkSearchSchema,
  supportSavedReplyCreateSchema,
  supportSavedReplyListInputSchema,
  supportSavedReplyPageSchema,
  supportSavedReplySchema,
  supportSavedReplySuggestSchema,
  supportSavedReplyUpdateSchema,
  type SupportCard,
  type SupportLinkResult,
  ledgerNumber,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { visibleLot } from '../catalogue/public-lots';
import { bidOutcome } from '../buyers/buyer-service';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import type { SupportService } from './support-service';
import type { HelpArticleService } from './help-article-service';
import type { SupportAssistantService } from './support-assistant-service';

// Support part 2b (2026-12-06): link cards built for whoever is reading,
// saved replies (personal, or shared by team leads), suggestions and the
// staff "insert link" search.

type Tx = Prisma.TransactionClient;
export function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new BadRequestException(
      result.error.issues[0]?.message ?? 'Check the fields.',
    );
  return result.data;
}
const kobo = (value: bigint) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new BadRequestException();
  return n;
};
const anchorSchema = z.object({ title: z.string(), id: z.uuid() }).strict();
export function readCursor(value: string | undefined, scope: string) {
  if (!value) return undefined;
  const [body, signature] = value.split('.');
  if (
    !body ||
    !signature ||
    value.split('.').length !== 2 ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(hashPii(scope + ':' + body, 'support-cursor')),
    )
  )
    throw new BadRequestException('Use the page controls to load this list.');
  try {
    return anchorSchema.parse(
      JSON.parse(Buffer.from(body, 'base64url').toString()),
    );
  } catch {
    throw new BadRequestException('Use the page controls to load this list.');
  }
}
export function writeCursor(
  anchor: z.infer<typeof anchorSchema>,
  scope: string,
) {
  const body = Buffer.from(JSON.stringify(anchor)).toString('base64url');
  return body + '.' + hashPii(scope + ':' + body, 'support-cursor');
}
const replyInclude = { updatedBy: { select: { name: true } } } as const;
type ReplyRow = Prisma.SupportSavedReplyGetPayload<{
  include: typeof replyInclude;
}>;
/** Suggestions read at most this many replies. */
const SUGGEST_SCAN = 200;

export class SupportComposerService {
  /** Part 3a: help articles and the assistant's cards (set by the app). */
  articles?: HelpArticleService;
  assistant?: SupportAssistantService;
  constructor(
    private readonly ledger: LedgerService,
    private readonly support: SupportService,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private get db() {
    return this.ledger.db;
  }
  private async access(tx: Tx, who: AuthIdentity) {
    const access = await requireStaffPermission(
      tx,
      who.user.id,
      'support.manage',
    );
    return { lead: access.permissions.includes('support.lead') };
  }

  // ── Cards ────────────────────────────────────────────────────────────────
  /**
   * Cards for links in one conversation, built for its buyer: their bid
   * position, their invoice, their wallet. Anything else is "missing",
   * whether it doesn't exist or isn't theirs.
   */
  async cards(who: AuthIdentity, conversationId: string, query: unknown) {
    const { refs } = input(supportCardsInputSchema, query);
    const { buyerId } = await this.support.access(who, conversationId);
    const now = this.now();
    const lotRefs = refs.filter((r) => r.type === 'lot').map((r) => r.ref);
    const invoiceRefs = refs
      .filter((r) => r.type === 'invoice')
      .map((r) => r.ref);
    const [lots, invoices, wallet] = await Promise.all([
      lotRefs.length
        ? this.db.lot.findMany({
            where: {
              AND: [
                {
                  OR: [
                    {
                      id: {
                        in: lotRefs.filter((r) => !LOT_NUMBER_PATTERN.test(r)),
                      },
                    },
                    {
                      lotNumber: {
                        in: lotRefs.filter((r) => LOT_NUMBER_PATTERN.test(r)),
                      },
                    },
                  ],
                },
                visibleLot(catalogueRules.publicStatuses),
                { deletedAt: null },
              ],
            },
            select: {
              id: true,
              lotNumber: true,
              title: true,
              status: true,
              startAt: true,
              endAt: true,
              startPriceKobo: true,
              bidRound: true,
              images: {
                select: { thumbnailUrl: true },
                orderBy: { sortOrder: 'asc' },
                take: 1,
              },
              settlement: { select: { winnerId: true } },
              cancellationApprovals: {
                where: { buyerId, status: { in: ['committed', 'completed'] } },
                select: { id: true },
                take: 1,
              },
              purchases: {
                where: { status: 'paid' },
                select: { id: true },
                take: 1,
              },
              bids: {
                where: { userId: buyerId, acceptanceId: { not: null } },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                take: 1,
                select: {
                  acceptance: {
                    select: { intent: { select: { bidRound: true } } },
                  },
                },
              },
            },
            take: 5,
          })
        : [],
      invoiceRefs.length
        ? this.db.invoice.findMany({
            where: { id: { in: invoiceRefs }, userId: buyerId },
            select: { id: true, number: true, totalKobo: true, status: true },
          })
        : [],
      refs.some((r) => r.type === 'wallet')
        ? this.db.wallet.findUnique({
            where: { userId: buyerId },
            select: { id: true },
          })
        : null,
    ]);
    // The latest accepted price for each lot (at most five lookups).
    const prices = new Map(
      await Promise.all(
        lots.map(async (lot) => {
          const last = await this.db.bid.findFirst({
            where: {
              lotId: lot.id,
              role: 'request',
              acceptanceId: { not: null },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              acceptance: {
                select: {
                  result: true,
                  intent: { select: { bidRound: true } },
                },
              },
            },
          });
          const result = z
            .object({
              state: z.object({
                currentPriceKobo: z.number().int().positive(),
                leader: z.object({ bidderId: z.uuid() }),
              }),
            })
            .safeParse(last?.acceptance?.result);
          const current =
            result.success &&
            (last?.acceptance?.intent.bidRound ?? 0) === lot.bidRound;
          return [
            lot.id,
            current && result.success
              ? {
                  price: result.data.state.currentPriceKobo,
                  leader: result.data.state.leader.bidderId,
                }
              : null,
          ] as const;
        }),
      ),
    );
    const slugs = refs.filter((r) => r.type === 'article').map((r) => r.ref);
    const [articles, extra] = await Promise.all([
      slugs.length && this.articles ? this.articles.cards(slugs) : [],
      refs.some((r) => r.type === 'transfer' || r.type === 'pickup') &&
      this.assistant
        ? this.assistant.cards(buyerId, refs)
        : { payments: [], missed: [], pickups: [], journals: [] },
    ]);
    // No wallet yet reads as ₦0; a wallet that doesn't add up isn't shown.
    let balances: { available: number; held: number } | null = refs.some(
      (r) => r.type === 'wallet',
    )
      ? { available: 0, held: 0 }
      : null;
    if (wallet)
      try {
        const b = await this.ledger.readBalances(this.db, wallet.id);
        balances = {
          available: Math.max(0, kobo(b.availableKobo)),
          held: Math.max(0, kobo(b.heldKobo)),
        };
      } catch {
        balances = null;
      }
    const items = refs.map((ref): SupportCard => {
      const missing = { type: 'missing' as const, ref: ref.ref };
      if (ref.type === 'wallet')
        return balances
          ? {
              type: 'wallet',
              ref: 'me',
              availableKobo: balances.available,
              heldKobo: balances.held,
              path: '/wallet',
            }
          : missing;
      if (ref.type === 'invoice') {
        const row = invoices.find((i) => i.id === ref.ref);
        return row
          ? {
              type: 'invoice',
              ref: ref.ref,
              id: row.id,
              number: row.number,
              totalKobo: kobo(row.totalKobo),
              status: row.status,
              path: `/invoices/${row.id}`,
            }
          : missing;
      }
      if (ref.type === 'article') {
        const a = articles.find((x) => x.slug === ref.ref);
        return a
          ? {
              type: 'article',
              ref: ref.ref,
              title: a.title,
              summary: a.summary,
              path: `/help/${a.slug}`,
            }
          : missing;
      }
      if (ref.type === 'transfer') {
        const id = ref.ref.slice(2);
        const p = ref.ref.startsWith('p-')
          ? extra.payments.find((x) => x.id === id)
          : undefined;
        if (p) {
          const journal = extra.journals.find((j) => j.subjectId === p.id);
          return {
            type: 'transfer',
            ref: ref.ref,
            amountKobo: kobo(p.amountKobo),
            receivedAt: (p.verifiedAt ?? p.createdAt).toISOString(),
            credited: p.status === 'credited',
            entry: journal ? ledgerNumber(journal.seq) : null,
          };
        }
        const r = ref.ref.startsWith('r-')
          ? extra.missed.find((x) => x.id === id)
          : undefined;
        return r && r.paystackKobo !== null
          ? {
              type: 'transfer',
              ref: ref.ref,
              amountKobo: kobo(r.paystackKobo),
              receivedAt: r.createdAt.toISOString(),
              // Staff may have credited it since; the item then closes.
              credited: r.status !== 'open',
              entry: null,
            }
          : missing;
      }
      if (ref.type === 'pickup') {
        const f = extra.pickups.find((x) => x.invoiceId === ref.ref);
        return f
          ? {
              type: 'pickup',
              ref: ref.ref,
              invoiceNumber: f.invoice.number,
              hub: f.location.name,
              address: f.location.address,
              slotAt: f.slotAt?.toISOString() ?? null,
              path: '/pickup-passes',
            }
          : missing;
      }
      const lot = lots.find((l) => l.id === ref.ref || l.lotNumber === ref.ref);
      if (!lot) return missing;
      const live = ['open', 'closing'].includes(lot.status) && lot.endAt > now;
      const state = live
        ? 'live'
        : lot.startAt > now && !lot.settlement
          ? 'upcoming'
          : 'ended';
      const price = prices.get(lot.id) ?? null;
      const myRound = lot.bids[0]?.acceptance?.intent.bidRound;
      let position: 'winning' | 'outbid' | 'won' | 'lost' | null = null;
      if (myRound !== undefined) {
        const outcome = bidOutcome(buyerId, lot, myRound);
        if (outcome === 'won' || outcome === 'lost') position = outcome;
        else if (outcome === 'pending' && live)
          position = price?.leader === buyerId ? 'winning' : 'outbid';
      }
      return {
        type: 'lot',
        ref: ref.ref,
        id: lot.id,
        lotNumber: lot.lotNumber,
        title: lot.title,
        path: lotPath(lot),
        imageUrl: lot.images[0]?.thumbnailUrl ?? null,
        priceKobo: price?.price ?? kobo(lot.startPriceKobo),
        endAt: lot.endAt.toISOString(),
        state,
        position,
      };
    });
    return { items: items.map((item) => supportCardSchema.parse(item)) };
  }

  // ── Link search (staff) ──────────────────────────────────────────────────
  /** Lots, this buyer's invoices and wallet, to insert as a link. */
  async linkSearch(who: AuthIdentity, query: unknown) {
    const value = input(supportLinkSearchInputSchema, query);
    await this.db.$transaction((tx) => this.access(tx, who));
    const { buyerId } = await this.support.access(who, value.ticket);
    const q = value.q;
    const upper = q.toUpperCase();
    const contains = q
      ? { contains: q, mode: 'insensitive' as const }
      : undefined;
    const [exact, bidOn, live, invoices] = await Promise.all([
      LOT_NUMBER_PATTERN.test(upper)
        ? this.db.lot.findFirst({
            where: {
              lotNumber: upper,
              deletedAt: null,
              ...visibleLot(catalogueRules.publicStatuses),
            },
            select: { id: true, title: true, lotNumber: true, status: true },
          })
        : null,
      // Lots this buyer bid on: what a support chat is usually about.
      this.db.lot.findMany({
        where: {
          deletedAt: null,
          bids: { some: { userId: buyerId } },
          ...(contains ? { title: contains } : {}),
        },
        orderBy: [{ endAt: 'desc' }, { id: 'desc' }],
        take: 5,
        select: { id: true, title: true, lotNumber: true, status: true },
      }),
      q.length >= 3
        ? this.db.lot.findMany({
            where: {
              deletedAt: null,
              status: { in: ['open', 'closing'] },
              title: contains,
            },
            orderBy: [{ endAt: 'asc' }, { id: 'asc' }],
            take: 4,
            select: { id: true, title: true, lotNumber: true, status: true },
          })
        : [],
      this.db.invoice.findMany({
        where: {
          userId: buyerId,
          ...(q ? { number: { contains: upper } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 4,
        select: { id: true, number: true, totalKobo: true, status: true },
      }),
    ]);
    const items: SupportLinkResult[] = [];
    const seen = new Set<string>();
    for (const lot of [exact, ...bidOn, ...live]) {
      if (!lot || seen.has(lot.id)) continue;
      seen.add(lot.id);
      items.push({
        type: 'lot',
        label: lot.title,
        detail: `${lot.lotNumber} · ${lot.status === 'open' || lot.status === 'closing' ? 'Live' : 'Ended or upcoming'}`,
        path: lotPath(lot),
      });
    }
    for (const invoice of invoices)
      items.push({
        type: 'invoice',
        label: `Invoice ${invoice.number}`,
        detail: invoice.status,
        path: `/invoices/${invoice.id}`,
      });
    if (this.articles)
      for (const a of await this.articles.search(q, undefined, q ? 3 : 2))
        items.push({
          type: 'article',
          label: a.title,
          detail: 'Help article',
          path: `/help/${a.slug}`,
        });
    if (!q || 'wallet'.startsWith(q.toLowerCase()))
      items.push({
        type: 'wallet',
        label: 'Wallet',
        detail: 'Balance and activity',
        path: '/wallet',
      });
    return supportLinkSearchSchema.parse({ items: items.slice(0, 10) });
  }

  // ── Saved replies ────────────────────────────────────────────────────────
  private present(row: ReplyRow, me: string, lead: boolean) {
    return supportSavedReplySchema.parse({
      id: row.id,
      title: row.title,
      body: row.body,
      categoryKey: row.categoryKey,
      shared: row.ownerId === null,
      canEdit: row.ownerId === me || (row.ownerId === null && lead),
      archived: !!row.archivedAt,
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      updatedByName: row.updatedBy.name,
    });
  }
  private visible(me: string): Prisma.SupportSavedReplyWhereInput {
    return { OR: [{ ownerId: me }, { ownerId: null }] };
  }

  async listReplies(who: AuthIdentity, query: unknown) {
    const value = input(supportSavedReplyListInputSchema, query);
    const me = who.user.id;
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      const scope = `${me}:saved-replies:${value.scope}:${value.q}`;
      const anchor = readCursor(value.cursor, scope);
      const where: Prisma.SupportSavedReplyWhereInput = {
        AND: [
          value.scope === 'mine'
            ? { ownerId: me }
            : value.scope === 'shared'
              ? { ownerId: null }
              : this.visible(me),
          { archivedAt: value.scope === 'archived' ? { not: null } : null },
          value.q
            ? {
                OR: [
                  { title: { contains: value.q, mode: 'insensitive' } },
                  { body: { contains: value.q, mode: 'insensitive' } },
                ],
              }
            : {},
          anchor
            ? {
                OR: [
                  { title: { gt: anchor.title } },
                  { title: anchor.title, id: { gt: anchor.id } },
                ],
              }
            : {},
        ],
      };
      const rows = await tx.supportSavedReply.findMany({
        where,
        include: replyInclude,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        take: value.limit + 1,
      });
      const page = rows.slice(0, value.limit);
      const last = page.at(-1);
      return supportSavedReplyPageSchema.parse({
        items: page.map((row) => this.present(row, me, lead)),
        nextCursor:
          rows.length > value.limit && last
            ? writeCursor({ title: last.title, id: last.id }, scope)
            : null,
        canShare: lead,
      });
    });
  }

  async createReply(who: AuthIdentity, body: unknown) {
    const value = input(supportSavedReplyCreateSchema, body);
    const me = who.user.id;
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      if (value.shared && !lead)
        throw new ForbiddenException(
          'Only a support team lead can share replies with the team.',
        );
      const ownerId = value.shared ? null : me;
      // A retry of the same reply returns the one already saved.
      const same = await tx.supportSavedReply.findFirst({
        where: {
          ownerId,
          archivedAt: null,
          title: { equals: value.title, mode: 'insensitive' },
        },
        include: replyInclude,
      });
      if (same) {
        if (same.body === value.body && same.createdById === me)
          return this.present(same, me, lead);
        throw new ConflictException(
          'A saved reply with this title already exists. Choose another title.',
        );
      }
      if (
        value.categoryKey &&
        !(await tx.supportCategory.findUnique({
          where: { key: value.categoryKey },
        }))
      )
        throw new BadRequestException('Choose a category from the list.');
      let row: ReplyRow;
      try {
        row = await tx.supportSavedReply.create({
          data: {
            ownerId,
            title: value.title,
            body: value.body,
            categoryKey: value.categoryKey,
            createdById: me,
            updatedById: me,
          },
          include: replyInclude,
        });
      } catch (failure) {
        if (
          failure instanceof Prisma.PrismaClientKnownRequestError &&
          failure.code === 'P2002'
        )
          throw new ConflictException(
            'A saved reply with this title already exists. Choose another title.',
          );
        throw failure;
      }
      await tx.auditLog.create({
        data: {
          actorId: me,
          action: 'support.saved_reply_created',
          entityType: 'support_saved_reply',
          entityId: row.id,
          afterCiphertext: encryptPii(
            JSON.stringify({
              title: row.title,
              body: row.body,
              categoryKey: row.categoryKey,
              shared: value.shared,
            }),
            'audit',
          ),
        },
      });
      return this.present(row, me, lead);
    });
  }

  async updateReply(who: AuthIdentity, id: string, body: unknown) {
    const replyId = input(z.uuid(), id);
    const value = input(supportSavedReplyUpdateSchema, body);
    const me = who.user.id;
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      await tx.$queryRaw`SELECT id FROM support_saved_replies WHERE id=${replyId}::uuid FOR UPDATE`;
      const row = await tx.supportSavedReply.findFirst({
        where: { id: replyId, ...this.visible(me) },
        include: replyInclude,
      });
      if (!row) throw new NotFoundException('Saved reply not found.');
      if (!(row.ownerId === me || (row.ownerId === null && lead)))
        throw new ForbiddenException(
          'Only a support team lead can change shared replies.',
        );
      if (row.version !== value.expectedVersion)
        throw new ConflictException(
          'This reply changed since you opened it. Refresh and try again.',
        );
      if (
        value.categoryKey &&
        !(await tx.supportCategory.findUnique({
          where: { key: value.categoryKey },
        }))
      )
        throw new BadRequestException('Choose a category from the list.');
      const before = {
        title: row.title,
        body: row.body,
        categoryKey: row.categoryKey,
        archived: !!row.archivedAt,
      };
      let updated: ReplyRow;
      try {
        updated = await tx.supportSavedReply.update({
          where: { id: replyId },
          data: {
            ...(value.title !== undefined ? { title: value.title } : {}),
            ...(value.body !== undefined ? { body: value.body } : {}),
            ...(value.categoryKey !== undefined
              ? { categoryKey: value.categoryKey }
              : {}),
            ...(value.archived !== undefined
              ? { archivedAt: value.archived ? this.now() : null }
              : {}),
            version: { increment: 1 },
            updatedById: me,
            updatedAt: this.now(),
          },
          include: replyInclude,
        });
      } catch (failure) {
        if (
          failure instanceof Prisma.PrismaClientKnownRequestError &&
          failure.code === 'P2002'
        )
          throw new ConflictException(
            'A saved reply with this title already exists. Choose another title.',
          );
        throw failure;
      }
      await tx.auditLog.create({
        data: {
          actorId: me,
          action:
            value.archived === true
              ? 'support.saved_reply_archived'
              : 'support.saved_reply_updated',
          entityType: 'support_saved_reply',
          entityId: replyId,
          beforeCiphertext: encryptPii(JSON.stringify(before), 'audit'),
          afterCiphertext: encryptPii(
            JSON.stringify({
              title: updated.title,
              body: updated.body,
              categoryKey: updated.categoryKey,
              archived: !!updated.archivedAt,
            }),
            'audit',
          ),
        },
      });
      return this.present(updated, me, lead);
    });
  }

  /** Up to three replies for this ticket's category and last buyer message. */
  async suggest(who: AuthIdentity, ticket: string) {
    const id = input(z.uuid(), ticket);
    const me = who.user.id;
    const { lead } = await this.db.$transaction((tx) => this.access(tx, who));
    const conversation = await this.support.access(who, id);
    const [last, replies] = await Promise.all([
      this.db.supportMessage.findFirst({
        where: {
          conversationId: id,
          kind: 'buyer',
          internal: false,
          deletedAt: null,
        },
        orderBy: { sequence: 'desc' },
        select: { bodyCiphertext: true },
      }),
      this.db.supportSavedReply.findMany({
        where: { ...this.visible(me), archivedAt: null },
        include: replyInclude,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        take: SUGGEST_SCAN,
      }),
    ]);
    const lastBuyerText = last
      ? decryptPii(Buffer.from(last.bodyCiphertext), 'support-text')
      : '';
    const picked = suggestSavedReplies(replies, {
      category: conversation.categoryKey,
      lastBuyerText,
    });
    return supportSavedReplySuggestSchema.parse({
      items: picked.map((row) => this.present(row, me, lead)),
    });
  }
}
