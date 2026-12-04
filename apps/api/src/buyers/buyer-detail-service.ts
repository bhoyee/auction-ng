import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  buyerActivityLabels,
  buyerDetailSchema,
  buyerInitials,
  buyerMentionStaffSchema,
  buyerNoteInputSchema,
  buyerPhoneRevealSchema,
  buyerRecordTabSchema,
  buyerSpendSchema,
  buyerTabPageSchemas,
  buyerTabQuerySchema,
  formatBuyerNumber,
  maskAccountNumber,
  maskBuyerPhone,
  maskBvn,
  maskEmail,
  staffPermissionsFor,
  type BuyerRecordTab,
  type BuyerSegment,
  type StaffPermission,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';
import { staffEmailMode } from '../staff-admin/staff-activity-service';
import { signalBuyerChanged } from './buyer-signal';

// Buyer page (owner decisions 2026-12-01): header, cards, profile, and one
// cursor-paged list per tab. Every list uses a fixed number of queries.

type Tx = Prisma.TransactionClient;
const sql = Prisma.sql;
const uuid = z.uuid();

const cursorSchema = z.object({ t: z.string().max(40), id: z.uuid() }).strict();
function readCursor(value?: string) {
  if (!value) return null;
  try {
    const parsed = cursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString()),
    );
    if (Number.isNaN(Date.parse(parsed.t))) throw new Error('bad time');
    return { at: new Date(parsed.t), id: parsed.id };
  } catch {
    throw new BadRequestException('Reload the list and try again.');
  }
}
function writeCursor(at: Date, id: string) {
  return Buffer.from(JSON.stringify({ t: at.toISOString(), id })).toString(
    'base64url',
  );
}
function paged<T extends { cursorAt: Date; cursorId: string }>(
  rows: T[],
  limit: number,
) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    nextCursor:
      rows.length > limit && last
        ? writeCursor(last.cursorAt, last.cursorId)
        : null,
  };
}
function decrypt(value: Uint8Array | null, purpose: string) {
  if (!value) return null;
  try {
    return decryptPii(Buffer.from(value), purpose);
  } catch {
    return null;
  }
}
const num = (v: bigint | number | null | undefined) => Number(v ?? 0);

/** First day of the month in Lagos `back` months ago, as a UTC instant. */
function lagosMonth(now: Date, back: number) {
  const lagos = new Date(now.getTime() + 3_600_000);
  return new Date(
    Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth() - back, 1) - 3_600_000,
  );
}
function monthKey(at: Date) {
  const lagos = new Date(at.getTime() + 3_600_000);
  return `${lagos.getUTCFullYear()}-${String(lagos.getUTCMonth() + 1).padStart(2, '0')}`;
}

type HeadRow = {
  id: string;
  buyer_number: bigint | null;
  name: string;
  phone_ciphertext: Uint8Array | null;
  email_ciphertext: Uint8Array | null;
  bvn_ciphertext: Uint8Array | null;
  bvn_hash: string | null;
  phone_verified_at: Date | null;
  email_verified_at: Date | null;
  email_status: string;
  marketing_opt_in: boolean;
  status: string;
  suspended_until: Date | null;
  created_at: Date;
  updated_at: Date;
  lots_won: number | null;
  lots_bid_on: number | null;
  total_spent_kobo: bigint | null;
  hammer_total_kobo: bigint | null;
  first_win_at: Date | null;
  pickups_due: number | null;
  pickups_on_time: number | null;
  active_strikes: number | null;
  open_flags: number | null;
  last_active_at: Date | null;
  segment: string | null;
  stats_updated_at: Date | null;
  hub: string | null;
};

export class BuyerDetailService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private get db() {
    return this.ledger.db;
  }

  private access(tx: Tx, who: AuthIdentity, permission: StaffPermission) {
    return requireStaffPermission(tx, who.user.id, permission);
  }
  private async buyer(tx: Tx, id: unknown) {
    const parsed = uuid.safeParse(id);
    if (!parsed.success) throw new NotFoundException('Buyer not found.');
    const user = await tx.user.findUnique({
      where: { id: parsed.data },
      select: { id: true, role: true, archivedAt: true, name: true },
    });
    if (!user || user.role !== 'buyer' || user.archivedAt)
      throw new NotFoundException('Buyer not found.');
    return user;
  }

  async detail(who: AuthIdentity, id: unknown) {
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.read');
      const contact = access.permissions.includes('buyers.contact');
      const { id: userId } = await this.buyer(tx, id);
      const [h] = await tx.$queryRaw<HeadRow[]>`
        SELECT u.id::text, u.buyer_number, u.name, u.phone_ciphertext,
          u.email_ciphertext, u.bvn_ciphertext, u.bvn_hash, u.phone_verified_at,
          u.email_verified_at, u.email_status, u.marketing_opt_in, u.status,
          u.suspended_until, u.created_at, u.updated_at,
          s.lots_won, s.lots_bid_on, s.total_spent_kobo, s.hammer_total_kobo,
          s.first_win_at, s.pickups_due, s.pickups_on_time,
          s.active_strikes::int AS active_strikes, s.open_flags,
          s.last_active_at, s.segment, s.updated_at AS stats_updated_at,
          loc.name AS hub
        FROM users u
        LEFT JOIN buyer_stats s ON s.user_id = u.id
        LEFT JOIN locations loc ON loc.id = s.usual_location_id
        WHERE u.id = ${userId}::uuid`;
      if (!h) throw new NotFoundException('Buyer not found.');
      const [c] = await tx.$queryRaw<
        {
          bids: bigint;
          invoices: bigint;
          pickups: bigint;
          tickets: bigint;
          strikes: bigint;
          active_strikes: bigint;
          emails: bigint;
          notes: bigint;
        }[]
      >`
        SELECT
          (SELECT count(DISTINCT lot_id) FROM bids WHERE user_id = ${userId}::uuid) AS bids,
          (SELECT count(*) FROM invoices WHERE user_id = ${userId}::uuid) AS invoices,
          (SELECT count(*) FROM fulfilments WHERE user_id = ${userId}::uuid) AS pickups,
          (SELECT count(*) FROM support_conversations WHERE buyer_id = ${userId}::uuid) AS tickets,
          (SELECT count(*) FROM strikes WHERE user_id = ${userId}::uuid) AS strikes,
          (SELECT count(*) FROM strikes WHERE user_id = ${userId}::uuid AND revoked_at IS NULL) AS active_strikes,
          (SELECT count(*) FROM emails WHERE user_id = ${userId}::uuid AND NOT is_test) AS emails,
          (SELECT count(*) FROM buyer_notes WHERE user_id = ${userId}::uuid) AS notes`;
      const wallet = await tx.wallet.findUnique({
        where: { userId },
        select: { id: true },
      });
      const frozen =
        wallet &&
        (await tx.walletFreeze.findFirst({
          where: { walletId: wallet.id, unfrozenAt: null },
          select: { id: true },
        }));
      let balances: { availableKobo: bigint; heldKobo: bigint } | null = null;
      if (wallet)
        try {
          balances = await this.ledger.readBalances(tx, wallet.id);
        } catch {
          // A wallet that doesn't reconcile shows "—", never a wrong figure.
          balances = null;
        }
      const account = await tx.virtualAccount.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: { bankName: true, accountNumberCiphertext: true },
      });
      const session = await tx.authSession.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        select: { client: true },
      });
      const email = decrypt(h.email_ciphertext, 'email');
      const lotsWon = num(h.lots_won);
      const activeStrikes = num(c?.active_strikes);
      const number = maskAccountNumber(
        decrypt(account?.accountNumberCiphertext ?? null, 'virtual-account'),
      );
      return buyerDetailSchema.parse({
        id: h.id,
        buyerNumber: formatBuyerNumber(h.buyer_number),
        name: h.name,
        initials: buyerInitials(h.name),
        status:
          h.status === 'suspended'
            ? 'suspended'
            : num(h.open_flags) > 0
              ? 'flagged'
              : 'active',
        suspendedUntil:
          h.status === 'suspended'
            ? (h.suspended_until?.toISOString() ?? null)
            : null,
        walletFrozen: Boolean(frozen),
        segment: (h.segment ?? 'new') as BuyerSegment,
        verified: {
          bvn: !!h.bvn_hash,
          phone: !!h.phone_verified_at,
          email: !!h.email_verified_at,
        },
        phone: maskBuyerPhone(decrypt(h.phone_ciphertext, 'phone')),
        email: contact ? email : maskEmail(email),
        emailStatus:
          (['ok', 'bounced', 'complained'] as const).find(
            (s) => s === h.email_status,
          ) ?? 'ok',
        newsAndOffers: h.marketing_opt_in,
        bvn: maskBvn(decrypt(h.bvn_ciphertext, 'bvn')),
        topUpAccount:
          account && number ? { bank: account.bankName, number } : null,
        usualHub: h.hub,
        device: session
          ? session.client === 'mobile'
            ? 'Mobile app'
            : 'Web browser'
          : null,
        joinedAt: h.created_at.toISOString(),
        lastActiveAt: h.last_active_at?.toISOString() ?? null,
        updatedAt: h.updated_at.toISOString(),
        activeStrikes,
        cards: {
          walletAvailableKobo: balances ? Number(balances.availableKobo) : null,
          walletHeldKobo: balances ? Number(balances.heldKobo) : null,
          lotsWon,
          lotsBidOn: num(h.lots_bid_on),
          totalSpentKobo: num(h.total_spent_kobo),
          firstWinAt: h.first_win_at?.toISOString() ?? null,
          averageWinKobo: lotsWon
            ? Math.round(num(h.hammer_total_kobo) / lotsWon)
            : null,
          pickupsDue: num(h.pickups_due),
          pickupsOnTime: num(h.pickups_on_time),
        },
        counts: {
          bids: num(c?.bids),
          invoices: num(c?.invoices),
          pickups: num(c?.pickups),
          tickets: num(c?.tickets),
          strikes: num(c?.strikes),
          emails: num(c?.emails),
          notes: num(c?.notes),
        },
        statsUpdatedAt: h.stats_updated_at?.toISOString() ?? null,
      });
    });
  }

  /** Paid invoice totals (less refunds) per Lagos month, last six months. */
  async spend(who: AuthIdentity, id: unknown) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.read');
      const { id: userId } = await this.buyer(tx, id);
      const now = this.now();
      const from = lagosMonth(now, 5);
      const rows = await tx.$queryRaw<{ month: string; total: bigint }[]>`
        SELECT to_char(date_trunc('month', created_at AT TIME ZONE 'Africa/Lagos'), 'YYYY-MM') AS month,
          COALESCE(sum(total_kobo - refunded_kobo), 0)::bigint AS total
        FROM invoices
        WHERE user_id = ${userId}::uuid AND status IN ('paid', 'refunded')
          AND created_at >= ${from}
        GROUP BY 1`;
      const totals = new Map(rows.map((r) => [r.month, Number(r.total)]));
      return buyerSpendSchema.parse({
        months: [5, 4, 3, 2, 1, 0].map((back) => {
          const month = monthKey(lagosMonth(now, back));
          return { month, totalKobo: totals.get(month) ?? 0 };
        }),
      });
    });
  }

  async tab(who: AuthIdentity, id: unknown, tab: unknown, query: unknown) {
    const which = buyerRecordTabSchema.safeParse(tab);
    if (!which.success) throw new NotFoundException();
    const q = buyerTabQuerySchema.safeParse(query ?? {});
    if (!q.success) throw new BadRequestException('Reload the page.');
    const { limit } = q.data;
    const after = readCursor(q.data.cursor);
    return this.db.$transaction(async (tx) => {
      // Support conversations stay with staff who handle support.
      await this.access(
        tx,
        who,
        which.data === 'tickets' ? 'support.manage' : 'buyers.read',
      );
      await this.access(tx, who, 'buyers.read');
      const { id: userId } = await this.buyer(tx, id);
      const result = await this.records(tx, which.data, userId, limit, after);
      return buyerTabPageSchemas[which.data].parse(result);
    });
  }

  private async records(
    tx: Tx,
    tab: BuyerRecordTab,
    userId: string,
    limit: number,
    after: { at: Date; id: string } | null,
  ) {
    const take = limit + 1;
    // Keyset on (time, id) descending; ids are uuids except where noted.
    const before = (time: Prisma.Sql, idCol: Prisma.Sql) =>
      after
        ? sql`AND (${time}, ${idCol}) < (${after.at}::timestamptz, ${after.id}::uuid)`
        : Prisma.empty;
    switch (tab) {
      case 'bids': {
        const rows = await tx.$queryRaw<
          {
            lot_id: string;
            lot_number: string;
            title: string;
            bids: bigint;
            top: bigint;
            last_at: Date;
            winner_id: string | null;
            hammer: bigint | null;
            settled: boolean;
          }[]
        >`
          SELECT b.lot_id::text, l.lot_number, l.title, b.bids, b.top, b.last_at,
            ls.winner_id::text, ls.hammer_kobo AS hammer, ls.lot_id IS NOT NULL AS settled
          FROM (
            SELECT lot_id, count(*) AS bids, max(amount_kobo) AS top, max(created_at) AS last_at
            FROM bids WHERE user_id = ${userId}::uuid GROUP BY lot_id
          ) b
          JOIN lots l ON l.id = b.lot_id
          LEFT JOIN lot_settlements ls ON ls.lot_id = b.lot_id
          WHERE true ${before(sql`b.last_at`, sql`b.lot_id`)}
          ORDER BY b.last_at DESC, b.lot_id DESC
          LIMIT ${take}`;
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.last_at, cursorId: r.lot_id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            lotId: r.lot_id,
            lotNumber: r.lot_number,
            title: r.title,
            bids: Number(r.bids),
            topBidKobo: Number(r.top),
            lastBidAt: r.last_at.toISOString(),
            result: !r.settled
              ? 'open'
              : r.winner_id === userId
                ? 'won'
                : 'lost',
            hammerKobo: r.hammer === null ? null : Number(r.hammer),
          })),
          nextCursor,
        };
      }
      case 'invoices': {
        const rows = await tx.$queryRaw<
          {
            id: string;
            number: string;
            lots: bigint;
            total: bigint;
            status: string;
            pickup: string | null;
            created_at: Date;
          }[]
        >`
          SELECT i.id::text, i.number, i.total_kobo AS total, i.status, i.created_at,
            (SELECT count(*) FROM invoice_lines il WHERE il.invoice_id = i.id) AS lots,
            f.status AS pickup
          FROM invoices i LEFT JOIN fulfilments f ON f.invoice_id = i.id
          WHERE i.user_id = ${userId}::uuid ${before(sql`i.created_at`, sql`i.id`)}
          ORDER BY i.created_at DESC, i.id DESC
          LIMIT ${take}`;
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.created_at, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            number: r.number,
            lots: Number(r.lots),
            totalKobo: Number(r.total),
            status: r.status,
            pickup: r.pickup,
            createdAt: r.created_at.toISOString(),
          })),
          nextCursor,
        };
      }
      case 'wallet': {
        const rows = await tx.$queryRaw<
          {
            id: string;
            type: string;
            reference: string;
            available: bigint | null;
            held: bigint | null;
            created_at: Date;
          }[]
        >`
          SELECT t.id::text, t.type, t.reference, t.available_delta_kobo AS available,
            t.held_delta_kobo AS held, t.created_at
          FROM ledger_transactions t JOIN wallets w ON w.id = t.wallet_id
          WHERE w.user_id = ${userId}::uuid ${before(sql`t.created_at`, sql`t.id`)}
          ORDER BY t.created_at DESC, t.id DESC
          LIMIT ${take}`;
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.created_at, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            createdAt: r.created_at.toISOString(),
            type: r.type,
            reference: r.reference,
            availableKobo: num(r.available),
            heldKobo: num(r.held),
          })),
          nextCursor,
        };
      }
      case 'pickups': {
        const rows = await tx.$queryRaw<
          {
            id: string;
            invoice_id: string;
            number: string;
            type: string;
            hub: string;
            status: string;
            slot_at: Date | null;
            collected_at: Date | null;
            created_at: Date;
          }[]
        >`
          SELECT f.id::text, f.invoice_id::text, i.number, f.type, loc.name AS hub,
            f.status, f.slot_at, f.collected_at, f.created_at
          FROM fulfilments f
          JOIN invoices i ON i.id = f.invoice_id
          JOIN locations loc ON loc.id = f.location_id
          WHERE f.user_id = ${userId}::uuid ${before(sql`f.created_at`, sql`f.id`)}
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT ${take}`;
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.created_at, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            invoiceId: r.invoice_id,
            invoiceNumber: r.number,
            type: r.type,
            hub: r.hub,
            status: r.status,
            slotAt: r.slot_at?.toISOString() ?? null,
            collectedAt: r.collected_at?.toISOString() ?? null,
            createdAt: r.created_at.toISOString(),
          })),
          nextCursor,
        };
      }
      case 'tickets': {
        const rows = await tx.supportConversation.findMany({
          where: {
            buyerId: userId,
            ...(after
              ? {
                  OR: [
                    { updatedAt: { lt: after.at } },
                    { updatedAt: after.at, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            id: true,
            number: true,
            topic: true,
            status: true,
            subjectCiphertext: true,
            updatedAt: true,
            assignee: { select: { name: true } },
          },
        });
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.updatedAt, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            number: r.number,
            topic: r.topic,
            subject: decrypt(r.subjectCiphertext, 'support-text') ?? '',
            status: r.status,
            assignee: r.assignee?.name ?? null,
            updatedAt: r.updatedAt.toISOString(),
          })),
          nextCursor,
        };
      }
      case 'strikes': {
        const rows = await tx.strike.findMany({
          where: {
            userId,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.at } },
                    { createdAt: after.at, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            id: true,
            reason: true,
            reasonCode: true,
            reasonEntry: { select: { label: true } },
            createdAt: true,
            revokedAt: true,
            issuedBy: { select: { name: true } },
          },
        });
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.createdAt, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            reason: r.reasonCode,
            reasonLabel: r.reasonEntry?.label ?? null,
            note: strikeNote(r.reason),
            issuedBy: r.issuedBy?.name ?? null,
            createdAt: r.createdAt.toISOString(),
            revokedAt: r.revokedAt?.toISOString() ?? null,
          })),
          nextCursor,
        };
      }
      case 'emails': {
        const rows = await tx.email.findMany({
          where: {
            userId,
            isTest: false,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.at } },
                    { createdAt: after.at, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            id: true,
            createdAt: true,
            kind: true,
            status: true,
            isTest: true,
            subjectCiphertext: true,
            sentBy: { select: { name: true } },
          },
        });
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.createdAt, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            subject: decrypt(r.subjectCiphertext, 'email-content') ?? '',
            kind: r.kind === 'news' ? 'news' : 'service',
            sentBy: r.sentBy?.name ?? null,
            status: r.status,
            isTest: r.isTest,
          })),
          nextCursor,
        };
      }
      case 'notes': {
        const rows = await tx.buyerNote.findMany({
          where: {
            userId,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.at } },
                    { createdAt: after.at, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            id: true,
            bodyCiphertext: true,
            mentions: true,
            createdAt: true,
            author: { select: { name: true } },
          },
        });
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.createdAt, cursorId: r.id })),
          limit,
        );
        const mentioned = [...new Set(page.flatMap((r) => r.mentions))];
        const names = new Map(
          (mentioned.length
            ? await tx.user.findMany({
                where: { id: { in: mentioned } },
                select: { id: true, name: true },
              })
            : []
          ).map((u) => [u.id, u.name]),
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            body: decrypt(r.bodyCiphertext, 'buyer-note') ?? '',
            author: r.author.name,
            mentions: r.mentions
              .map((m) => names.get(m))
              .filter((n): n is string => !!n),
            createdAt: r.createdAt.toISOString(),
          })),
          nextCursor,
        };
      }
      case 'activity': {
        const rows = await tx.auditLog.findMany({
          where: {
            entityType: { in: ['user', 'buyer', 'staff-operation'] },
            entityId: userId,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.at } },
                    { createdAt: after.at, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take,
          select: {
            id: true,
            action: true,
            createdAt: true,
            actor: { select: { name: true } },
          },
        });
        const { page, nextCursor } = paged(
          rows.map((r) => ({ ...r, cursorAt: r.createdAt, cursorId: r.id })),
          limit,
        );
        return {
          items: page.map((r) => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            action: r.action,
            label: buyerActivityLabels[r.action] ?? r.action,
            actor: r.actor?.name ?? null,
          })),
          nextCursor,
        };
      }
    }
  }

  /** Shows the full phone number and logs who saw it and when. */
  async revealPhone(who: AuthIdentity, id: unknown) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.contact');
      const { id: userId } = await this.buyer(tx, id);
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { phoneCiphertext: true },
      });
      await tx.phoneReveal.create({
        data: { userId, staffId: who.user.id },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'buyer.phone_revealed',
          entityType: 'buyer',
          entityId: userId,
        },
      });
      return buyerPhoneRevealSchema.parse({
        phone: decrypt(user.phoneCiphertext, 'phone'),
      });
    });
  }

  /** Staff who can be @mentioned in a note: active staff who can see buyers. */
  async mentionStaff(who: AuthIdentity, query: unknown) {
    const q = z
      .object({ q: z.string().trim().max(80).optional() })
      .strict()
      .safeParse(query ?? {});
    if (!q.success) throw new BadRequestException('Search by name.');
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.read');
      const staff = await this.mentionable(tx, q.data.q);
      return buyerMentionStaffSchema.parse({
        items: staff.map((s) => ({ id: s.id, name: s.name })),
      });
    });
  }
  private async mentionable(tx: Tx, q?: string, ids?: string[]) {
    const rows = await tx.user.findMany({
      where: {
        role: {
          in: ['admin', 'manager', 'intake', 'warehouse', 'finance', 'support'],
        },
        status: 'active',
        archivedAt: null,
        hiddenFromStaffDirectory: false,
        staffCredential: { isNot: null },
        ...(ids ? { id: { in: ids } } : {}),
        ...(q ? { name: { contains: q, mode: 'insensitive' as const } } : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: ids ? ids.length : 50,
      select: {
        id: true,
        name: true,
        role: true,
        emailCiphertext: true,
        staffMembership: {
          select: { role: { select: { permissions: true, archivedAt: true } } },
        },
      },
    });
    return rows.filter((r) => {
      const role = r.staffMembership?.role;
      return staffPermissionsFor(
        r.role,
        role ? (role.archivedAt ? [] : role.permissions) : undefined,
      ).includes('buyers.read');
    });
  }

  /** Adds a staff note; mentioned staff are told in their bell (and by email). */
  async addNote(who: AuthIdentity, id: unknown, input: unknown) {
    const parsed = buyerNoteInputSchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestException('Write a note of up to 2,000 characters.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.read');
      const buyer = await this.buyer(tx, id);
      // Same-key retries wait for each other instead of racing the unique key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'buyer-note:' + v.idempotencyKey}))`;
      const prior = await tx.buyerNote.findUnique({
        where: { idempotencyKey: v.idempotencyKey },
        select: { id: true, userId: true, authorId: true },
      });
      if (prior) {
        if (prior.userId !== buyer.id || prior.authorId !== who.user.id)
          throw new ForbiddenException();
        return { id: prior.id, message: 'Note saved.' };
      }
      const wanted = [...new Set(v.mentions)].filter((m) => m !== who.user.id);
      const staff = wanted.length
        ? await this.mentionable(tx, undefined, wanted)
        : [];
      if (staff.length !== wanted.length)
        throw new BadRequestException(
          'One of the people you mentioned can’t see buyers. Remove them and try again.',
        );
      const note = await tx.buyerNote.create({
        data: {
          userId: buyer.id,
          authorId: who.user.id,
          bodyCiphertext: encryptPii(v.body, 'buyer-note'),
          mentions: staff.map((s) => s.id),
          idempotencyKey: v.idempotencyKey,
        },
        select: { id: true },
      });
      for (const person of staff)
        await tx.notification.create({
          data: {
            reference: 'buyer-note:' + note.id + ':' + person.id,
            userId: person.id,
            channel: 'email',
            template: 'staff-activity-v1',
            staffPermission: 'buyers.read',
            payloadCiphertext: encryptPii(
              JSON.stringify({
                emailCiphertext: person.emailCiphertext
                  ? Buffer.from(person.emailCiphertext).toString('base64')
                  : null,
                // The note itself stays in the staff portal, not in email.
                message: {
                  title: access.user.name + ' mentioned you in a note',
                  description:
                    'About buyer ' +
                    buyer.name +
                    '. Open their page to read it.',
                  href: '/?section=buyers&buyer=' + buyer.id + '&tab=notes',
                },
                deliveryMode: staffEmailMode(),
              }),
              'notification',
            ),
          },
        });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'buyer.note_added',
          entityType: 'buyer',
          entityId: buyer.id,
          afterCiphertext: encryptPii(
            JSON.stringify({ noteId: note.id, mentions: staff.length }),
            'audit',
          ),
        },
      });
      await signalBuyerChanged(tx, buyer.id, 'note:' + note.id);
      return { id: note.id, message: 'Note saved.' };
    });
  }
}

/** Strike notes are stored encrypted (base64) by Staff and roles. */
function strikeNote(stored: string) {
  try {
    return decryptPii(Buffer.from(stored, 'base64'), 'audit');
  } catch {
    return '';
  }
}
