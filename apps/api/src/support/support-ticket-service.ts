import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { SUPPORT_CLEARED_MESSAGE } from './support-retention';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  addSupportMinutes,
  supportJoinedLine,
  canMoveTicket,
  formatTicketNo,
  formatRefundRef,
  isWithinSupportHours,
  parseTicketNo,
  staffPermissionsFor,
  supportActiveStates,
  supportBulkActionSchema,
  supportBulkResultSchema,
  supportCategoryLabels,
  supportKpisSchema,
  supportMeSchema,
  supportMeUpdateSchema,
  supportPriorityLabels,
  supportSettingsSchema,
  supportTeamSchema,
  supportTicketActionSchema,
  supportTicketDetailSchema,
  supportTicketListInputSchema,
  supportTicketPageSchema,
  supportTicketStateLabels,
  type StaffPermission,
  type SupportCategory,
  type SupportTicketState,
  type SupportTicketTab,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess, requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import type { SupportService } from './support-service';
import {
  agentLoads,
  onHandoff,
  routeWaiting,
  ticketEvent,
  ticketRules,
} from './support-ticket-flow';

// Staff side of support tickets: Inbox, All tickets, the ticket panel, team
// and settings (owner brief 2026-12-05). Buyer endpoints are unchanged.

type Tx = Prisma.TransactionClient;
const text = (bytes: Uint8Array | null) =>
  bytes ? decryptPii(Buffer.from(bytes), 'support-text') : '';
const active = [...supportActiveStates];
/** Input checks answer 400 with the first problem, never 500. */
function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new BadRequestException(
      result.error.issues[0]?.message ?? 'Check the ticket fields.',
    );
  return result.data;
}

const anchorSchema = z
  .object({
    at: z.iso.datetime(),
    id: z.uuid(),
    d: z.enum(['next', 'prev']),
  })
  .strict();
type Anchor = z.infer<typeof anchorSchema>;
function readCursor(value: string | undefined, scope: string) {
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
function writeCursor(anchor: Anchor, scope: string) {
  const body = Buffer.from(JSON.stringify(anchor)).toString('base64url');
  return body + '.' + hashPii(scope + ':' + body, 'support-cursor');
}

type ListRow = {
  id: string;
  ticket_no: bigint;
  subject_ciphertext: Uint8Array;
  buyer_id: string;
  buyer_name: string;
  channel: string;
  priority: string;
  category_key: string | null;
  state: string;
  assignee_id: string | null;
  assignee_name: string | null;
  sla_first_due_at: Date | null;
  sla_next_due_at: Date | null;
  waiting_since: Date | null;
  handed_over_at: Date | null;
  version: number;
  updated_at: Date;
  last_message_at: Date;
  sort_at: Date;
};

export class SupportTicketService {
  private lastTick = 0;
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
    return {
      ...access,
      lead: access.permissions.includes('support.lead'),
    };
  }

  // ── Lists ────────────────────────────────────────────────────────────────
  private tabWhere(tab: SupportTicketTab, me: string, now: Date) {
    switch (tab) {
      case 'open':
        return Prisma.sql`c.state = ANY(${active}::text[])`;
      case 'waiting':
        return Prisma.sql`c.state = 'waiting'`;
      case 'assistant':
        return Prisma.sql`c.state = 'assistant'`;
      case 'mine':
        return Prisma.sql`c.state = ANY(${active}::text[]) AND c.assignee_id = ${me}::uuid`;
      case 'unassigned':
        return Prisma.sql`c.state = ANY(${active}::text[]) AND c.state <> 'assistant' AND c.assignee_id IS NULL`;
      case 'past_sla':
        return Prisma.sql`(c.sla_first_due_at < ${now} OR c.sla_next_due_at < ${now})`;
      case 'waiting_buyer':
        return Prisma.sql`c.state = 'waiting_buyer'`;
      case 'solved':
        return Prisma.sql`c.state IN ('solved', 'closed')`;
    }
  }

  async list(who: AuthIdentity, query: unknown) {
    const query0 = input(supportTicketListInputSchema, query);
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const me = who.user.id;
      const scope = `${me}:tickets:${query0.tab}:${query0.q}:${query0.channel ?? ''}:${query0.category ?? ''}:${query0.priority ?? ''}:${query0.assignee ?? ''}`;
      const anchor = readCursor(query0.cursor, scope);
      // The waiting queue reads oldest first; everything else newest first.
      const oldestFirst = query0.tab === 'waiting';
      const sortCol = oldestFirst
        ? Prisma.sql`COALESCE(c.waiting_since, c.last_message_at)`
        : Prisma.sql`c.last_message_at`;
      const filters: Prisma.Sql[] = [];
      if (query0.channel)
        filters.push(Prisma.sql`c.channel = ${query0.channel}`);
      if (query0.category)
        filters.push(Prisma.sql`c.category_key = ${query0.category}`);
      if (query0.priority)
        filters.push(Prisma.sql`c.priority = ${query0.priority}`);
      if (query0.assignee === 'none')
        filters.push(Prisma.sql`c.assignee_id IS NULL`);
      else if (query0.assignee)
        filters.push(Prisma.sql`c.assignee_id = ${query0.assignee}::uuid`);
      if (query0.q) {
        const number = parseTicketNo(query0.q);
        const email = /^[^\s@]+@[^\s@]+$/.test(query0.q)
          ? hashPii(query0.q.toLowerCase(), 'email')
          : null;
        const like = '%' + query0.q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
        filters.push(
          Prisma.sql`(${number ?? null}::bigint IS NOT NULL AND c.ticket_no = ${number ?? null}::bigint
            OR b.name ILIKE ${like}
            OR (${email}::text IS NOT NULL AND b.email_hash = ${email}::text))`,
        );
      }
      const base = [this.tabWhere(query0.tab, me, now), ...filters];
      const where = Prisma.join(base, ' AND ');
      // Forward: rows after the anchor in reading order. Backward: rows
      // before it, read in reverse and flipped back.
      const forward = !anchor || anchor.d === 'next';
      const after = oldestFirst === forward;
      const page = anchor
        ? after
          ? Prisma.sql`AND (${sortCol}, c.id) > (${new Date(anchor.at)}, ${anchor.id}::uuid)`
          : Prisma.sql`AND (${sortCol}, c.id) < (${new Date(anchor.at)}, ${anchor.id}::uuid)`
        : Prisma.empty;
      const order = after
        ? Prisma.sql`ORDER BY sort_at ASC, c.id ASC`
        : Prisma.sql`ORDER BY sort_at DESC, c.id DESC`;
      const rows = await tx.$queryRaw<ListRow[]>`
        SELECT c.id::text, c.ticket_no, c.subject_ciphertext, c.buyer_id::text,
          b.name AS buyer_name, c.channel, c.priority, c.category_key, c.state,
          c.assignee_id::text, a.name AS assignee_name, c.sla_first_due_at,
          c.sla_next_due_at, c.waiting_since, c.handed_over_at, c.version, c.updated_at,
          c.last_message_at, ${sortCol} AS sort_at
        FROM support_conversations c
        JOIN users b ON b.id = c.buyer_id
        LEFT JOIN users a ON a.id = c.assignee_id
        WHERE ${where} ${page}
        ${order}
        LIMIT ${query0.limit + 1}`;
      const more = rows.length > query0.limit;
      const pageRows = rows.slice(0, query0.limit);
      if (!forward) pageRows.reverse();
      const first = pageRows[0],
        last = pageRows.at(-1);
      const cursorOf = (r: ListRow, d: 'next' | 'prev') =>
        writeCursor({ at: r.sort_at.toISOString(), id: r.id, d }, scope);
      const ids = pageRows.map((r) => r.id);
      const [previews, unread, counts, total] = await Promise.all([
        ids.length
          ? tx.$queryRaw<
              {
                conversation_id: string;
                body_ciphertext: Uint8Array;
                kind: string;
                author_id: string | null;
                author_name: string | null;
              }[]
            >`SELECT DISTINCT ON (m.conversation_id) m.conversation_id::text,
                m.body_ciphertext, m.kind, m.author_id::text, u.name AS author_name
              FROM support_messages m LEFT JOIN users u ON u.id = m.author_id
              WHERE m.conversation_id = ANY(${ids}::uuid[]) AND NOT m.internal AND m.kind <> 'system'
              ORDER BY m.conversation_id, m.sequence DESC`
          : [],
        ids.length
          ? tx.$queryRaw<{ conversation_id: string; n: number }[]>`
              SELECT m.conversation_id::text, count(*)::int AS n
              FROM support_messages m
              JOIN support_conversations c ON c.id = m.conversation_id
              WHERE m.conversation_id = ANY(${ids}::uuid[]) AND m.kind = 'buyer'
                -- Unread: buyer messages after what staff last saw, or after
                -- the last public staff reply if that came later.
                AND m.sequence > GREATEST(COALESCE(c.staff_seen_sequence, -1),
                  COALESCE((SELECT max(s.sequence) FROM support_messages s
                    WHERE s.conversation_id = m.conversation_id AND s.kind = 'staff' AND NOT s.internal), -1))
              GROUP BY m.conversation_id`
          : [],
        this.counts(tx, me, now),
        tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM support_conversations c
          JOIN users b ON b.id = c.buyer_id WHERE ${where}`,
      ]);
      const preview = new Map(previews.map((p) => [p.conversation_id, p]));
      const unreadBy = new Map(unread.map((u) => [u.conversation_id, u.n]));
      return supportTicketPageSchema.parse({
        items: pageRows.map((r) => {
          const p = preview.get(r.id);
          const body = p ? text(p.body_ciphertext).replace(/\s+/g, ' ') : '';
          const prefix =
            p?.kind === 'staff'
              ? p.author_id === me
                ? 'You: '
                : `${(p.author_name ?? 'Support').split(' ')[0]}: `
              : '';
          return this.row(
            r,
            (prefix + body).slice(0, 140),
            unreadBy.get(r.id) ?? 0,
          );
        }),
        nextCursor:
          last && (forward ? more : true) ? cursorOf(last, 'next') : null,
        prevCursor:
          first && anchor && (forward ? true : more)
            ? cursorOf(first, 'prev')
            : null,
        total: total[0]?.n ?? 0,
        counts,
        serverTime: now.toISOString(),
      });
    });
  }

  private row(r: ListRow, preview: string, unread: number) {
    const due =
      r.sla_first_due_at && r.sla_next_due_at
        ? new Date(
            Math.min(r.sla_first_due_at.getTime(), r.sla_next_due_at.getTime()),
          )
        : (r.sla_first_due_at ?? r.sla_next_due_at);
    return {
      id: r.id,
      ticketNo: formatTicketNo(r.ticket_no),
      subject: text(r.subject_ciphertext),
      preview,
      buyerId: r.buyer_id,
      buyerName: r.buyer_name,
      channel: r.channel,
      priority: r.priority,
      category: r.category_key,
      state: r.state,
      assigneeId: r.assignee_id,
      assigneeName: r.assignee_name,
      slaDueAt: due?.toISOString() ?? null,
      waitingSince: r.waiting_since?.toISOString() ?? null,
      unread,
      byAssistant: !r.handed_over_at,
      version: r.version,
      updatedAt: r.updated_at.toISOString(),
      lastMessageAt: r.last_message_at.toISOString(),
    };
  }

  private async counts(tx: Tx, me: string, now: Date) {
    const [c] = await tx.$queryRaw<Record<string, number>[]>`
      SELECT
        count(*) FILTER (WHERE state = ANY(${active}::text[]))::int AS open,
        count(*) FILTER (WHERE state = 'waiting')::int AS waiting,
        count(*) FILTER (WHERE state = 'assistant')::int AS assistant,
        count(*) FILTER (WHERE state = ANY(${active}::text[]) AND assignee_id = ${me}::uuid)::int AS mine,
        count(*) FILTER (WHERE state = ANY(${active}::text[]) AND state <> 'assistant' AND assignee_id IS NULL)::int AS unassigned,
        count(*) FILTER (WHERE sla_first_due_at < ${now} OR sla_next_due_at < ${now})::int AS past_sla,
        count(*) FILTER (WHERE state = 'waiting_buyer')::int AS waiting_buyer,
        count(*) FILTER (WHERE state IN ('solved', 'closed'))::int AS solved
      FROM support_conversations`;
    return {
      open: c?.open ?? 0,
      waiting: c?.waiting ?? 0,
      assistant: c?.assistant ?? 0,
      mine: c?.mine ?? 0,
      unassigned: c?.unassigned ?? 0,
      past_sla: c?.past_sla ?? 0,
      waiting_buyer: c?.waiting_buyer ?? 0,
      solved: c?.solved ?? 0,
    };
  }

  async kpis(who: AuthIdentity) {
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      // Lagos midnight today, as UTC.
      const today = new Date(
        Math.floor((now.getTime() + 3_600_000) / 86_400_000) * 86_400_000 -
          3_600_000,
      );
      const week = new Date(now.getTime() - 7 * 86_400_000);
      const month = new Date(now.getTime() - 30 * 86_400_000);
      const [k] = await tx.$queryRaw<
        {
          open: number;
          assistant: number;
          waiting: number;
          oldest: Date | null;
          past: number;
          chat: number | null;
          email: number | null;
          done7: number;
          bot7: number;
          rating: number | null;
          ratings: number;
        }[]
      >`
        SELECT
          count(*) FILTER (WHERE state = ANY(${active}::text[]))::int AS open,
          count(*) FILTER (WHERE state = 'assistant')::int AS assistant,
          count(*) FILTER (WHERE state = 'waiting')::int AS waiting,
          min(waiting_since) FILTER (WHERE state = 'waiting') AS oldest,
          count(*) FILTER (WHERE sla_first_due_at < ${now} OR sla_next_due_at < ${now})::int AS past,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - handed_over_at))
            FILTER (WHERE channel = 'live_chat' AND first_replied_at >= ${today}))::float AS chat,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - handed_over_at))
            FILTER (WHERE channel <> 'live_chat' AND first_replied_at >= ${week}))::float AS email,
          count(*) FILTER (WHERE created_at >= ${week} AND state IN ('solved', 'closed'))::int AS done7,
          count(*) FILTER (WHERE created_at >= ${week} AND state IN ('solved', 'closed') AND handed_over_at IS NULL)::int AS bot7,
          avg(rating) FILTER (WHERE rated_at >= ${month})::float AS rating,
          count(*) FILTER (WHERE rated_at >= ${month})::int AS ratings
        FROM support_conversations`;
      const pastCategories = await tx.$queryRaw<
        { category_key: string | null }[]
      >`
        SELECT category_key FROM support_conversations
        WHERE sla_first_due_at < ${now} OR sla_next_due_at < ${now}
        GROUP BY category_key ORDER BY count(*) DESC LIMIT 3`;
      return supportKpisSchema.parse({
        open: k?.open ?? 0,
        withAssistant: k?.assistant ?? 0,
        waiting: k?.waiting ?? 0,
        longestWaitMinutes: k?.oldest
          ? Math.max(
              0,
              Math.floor((now.getTime() - k.oldest.getTime()) / 60_000),
            )
          : 0,
        pastSla: k?.past ?? 0,
        pastSlaCategories: pastCategories.map(
          (c) =>
            supportCategoryLabels[
              (c.category_key ?? 'other') as SupportCategory
            ] ?? 'Other',
        ),
        firstReplyChatSeconds:
          k?.chat == null ? null : Math.max(0, Math.round(k.chat)),
        firstReplyEmailSeconds:
          k?.email == null ? null : Math.max(0, Math.round(k.email)),
        solvedByAssistantPercent: k?.done7
          ? Math.round((100 * k.bot7) / k.done7)
          : null,
        rating: k?.rating == null ? null : Math.round(k.rating * 10) / 10,
        ratings: k?.ratings ?? 0,
      });
    });
  }

  // ── Team and presence ───────────────────────────────────────────────────
  private async ensureAgent(tx: Tx, userId: string) {
    const existing = await tx.supportAgent.findUnique({ where: { userId } });
    if (existing) return existing;
    const team = await tx.supportTeam.findUniqueOrThrow({
      where: { key: 'support' },
    });
    const rules = await ticketRules(tx);
    await tx.supportAgent.createMany({
      data: [{ userId, teamId: team.id, chatLimit: rules.defaultChatLimit }],
      skipDuplicates: true,
    });
    return tx.supportAgent.findUniqueOrThrow({ where: { userId } });
  }

  async me(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      const agent = await this.ensureAgent(tx, who.user.id);
      const loads = await agentLoads(tx, [who.user.id]);
      return supportMeSchema.parse({
        userId: who.user.id,
        presence: agent.presence,
        load: loads.get(who.user.id) ?? 0,
        chatLimit: agent.chatLimit,
        sound: agent.sound,
        titleCount: agent.titleCount,
        lead: access.lead,
      });
    });
  }

  /** Choose online/away/offline, or just say "my screen is open". */
  async updateMe(who: AuthIdentity, body: unknown) {
    const value = input(supportMeUpdateSchema, body ?? {});
    const now = this.now();
    let routed = false;
    await this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const agent = await this.ensureAgent(tx, who.user.id);
      await tx.supportAgent.update({
        where: { userId: who.user.id },
        data: {
          lastActiveAt: now,
          updatedAt: now,
          ...(value.presence ? { presence: value.presence } : {}),
          ...(value.sound === undefined ? {} : { sound: value.sound }),
          ...(value.titleCount === undefined
            ? {}
            : { titleCount: value.titleCount }),
        },
      });
      if (value.presence && value.presence !== agent.presence) {
        await tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: 'support.presence',
            entityType: 'support_agent',
            entityId: who.user.id,
            beforeCiphertext: encryptPii(
              JSON.stringify({ presence: agent.presence }),
              'audit',
            ),
            afterCiphertext: encryptPii(
              JSON.stringify({ presence: value.presence }),
              'audit',
            ),
          },
        });
        routed = value.presence === 'online';
      }
    });
    if (routed) await this.route();
    return this.me(who);
  }

  async team(who: AuthIdentity) {
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const agents = await tx.supportAgent.findMany({
        where: { user: { status: 'active', archivedAt: null } },
        include: { user: { select: { name: true } } },
        orderBy: [{ presence: 'asc' }, { userId: 'asc' }],
        take: 200,
      });
      const loads = await agentLoads(
        tx,
        agents.map((a) => a.userId),
      );
      const rules = await ticketRules(tx);
      const assistantChats = await tx.supportConversation.count({
        where: { state: 'assistant' },
      });
      const rank = { online: 0, away: 1, offline: 2 } as const;
      return supportTeamSchema.parse({
        members: agents
          .map((a) => ({
            userId: a.userId,
            name: a.user.name,
            presence: a.presence,
            load: loads.get(a.userId) ?? 0,
            chatLimit: a.chatLimit,
            lastActiveAt: a.lastActiveAt?.toISOString() ?? null,
          }))
          .sort(
            (x, y) =>
              rank[x.presence as keyof typeof rank] -
                rank[y.presence as keyof typeof rank] ||
              x.name.localeCompare(y.name),
          ),
        assistantChats,
        hours: {
          opensMinute: rules.opensMinute,
          closesMinute: rules.closesMinute,
          openDays: rules.openDays,
        },
        openNow: isWithinSupportHours(now, rules),
      });
    });
  }

  // ── One ticket ──────────────────────────────────────────────────────────
  async detail(who: AuthIdentity, id: string) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    const now = this.now();
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      const c = await tx.supportConversation.findUnique({
        where: { id },
        include: {
          buyer: {
            select: {
              id: true,
              name: true,
              emailCiphertext: true,
              emailVerifiedAt: true,
            },
          },
          assignee: { select: { name: true } },
        },
      });
      if (!c) throw new NotFoundException('Ticket not found.');
      // Cleared 2 years after closing (support part 4).
      const { buyer, buyerId } = c;
      if (!buyer || !buyerId || c.anonymisedAt)
        throw new GoneException(SUPPORT_CLEARED_MESSAGE);
      const [
        stats,
        strikes,
        wallet,
        lastTopUp,
        earlier,
        events,
        agents,
        presence,
        disputed,
        refunds,
      ] = await Promise.all([
        tx.buyerStats.findUnique({
          where: { userId: buyerId },
          select: { lotsWon: true, totalSpentKobo: true, segment: true },
        }),
        tx.strike.count({ where: { userId: buyerId, revokedAt: null } }),
        tx.wallet.findUnique({
          where: { userId: buyerId },
          select: { id: true },
        }),
        tx.payment.findFirst({
          where: { userId: buyerId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { providerRef: true, status: true, createdAt: true },
        }),
        tx.supportConversation.findMany({
          where: { buyerId: buyerId, id: { not: id } },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: 5,
          select: {
            id: true,
            ticketNo: true,
            subjectCiphertext: true,
            state: true,
            updatedAt: true,
          },
        }),
        tx.supportTicketEvent.findMany({
          where: { conversationId: id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 200,
          include: { actor: { select: { name: true } } },
        }),
        this.assignable(tx),
        tx.authSession.findFirst({
          where: {
            userId: buyerId,
            revokedAt: null,
            accessExpiresAt: { gt: now },
          },
          select: { id: true },
        }),
        tx.invoiceDispute.findUnique({
          where: { conversationId: id },
          select: { invoice: { select: { number: true, status: true } } },
        }),
        tx.refundRequest.findMany({
          where: { ticketId: id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 20,
          select: {
            number: true,
            amountKobo: true,
            status: true,
            createdAt: true,
            invoice: { select: { number: true, status: true } },
          },
        }),
      ]);
      const disputeInvoice = disputed?.invoice ?? refunds[0]?.invoice;
      let available = 0,
        held = 0;
      if (wallet)
        try {
          const b = await this.ledger.readBalances(tx, wallet.id);
          available = Number(b.availableKobo);
          held = Number(b.heldKobo);
        } catch {
          // A wallet that doesn't reconcile shows ₦0 here; the buyer page
          // says why.
        }
      const names = new Map(agents.map((a) => [a.id, a.name]));
      const mine = c.assigneeId === who.user.id;
      const state = c.state as SupportTicketState;
      const due =
        c.slaFirstDueAt && c.slaNextDueAt
          ? new Date(
              Math.min(c.slaFirstDueAt.getTime(), c.slaNextDueAt.getTime()),
            )
          : (c.slaFirstDueAt ?? c.slaNextDueAt);
      return supportTicketDetailSchema.parse({
        ticket: {
          id: c.id,
          ticketNo: formatTicketNo(c.ticketNo),
          subject: text(c.subjectCiphertext),
          preview: '',
          buyerId: buyerId,
          buyerName: buyer.name,
          channel: c.channel,
          priority: c.priority,
          category: c.categoryKey,
          state,
          assigneeId: c.assigneeId,
          assigneeName: c.assignee?.name ?? null,
          slaDueAt: due?.toISOString() ?? null,
          waitingSince: c.waitingSince?.toISOString() ?? null,
          unread: 0,
          byAssistant: !c.handedOverAt,
          version: c.version,
          updatedAt: c.updatedAt.toISOString(),
          lastMessageAt: c.lastMessageAt.toISOString(),
          tags: c.tags,
          reference: text(c.referenceCiphertext),
          createdAt: c.createdAt.toISOString(),
          firstRepliedAt: c.firstRepliedAt?.toISOString() ?? null,
          snoozedUntil: c.snoozedUntil?.toISOString() ?? null,
          solvedAt: c.solvedAt?.toISOString() ?? null,
          rating: c.rating,
        },
        buyer: {
          id: buyer.id,
          name: buyer.name,
          email: buyer.emailCiphertext
            ? decryptPii(Buffer.from(buyer.emailCiphertext), 'email')
            : '',
          online: !!presence,
          verified: !!buyer.emailVerifiedAt,
          reseller: stats?.segment === 'reseller',
          strikes,
          walletAvailableKobo: available,
          walletHeldKobo: held,
          spentKobo: Number(stats?.totalSpentKobo ?? 0n),
          wins: stats?.lotsWon ?? 0,
          lastTopUp: lastTopUp
            ? {
                reference: lastTopUp.providerRef,
                credited: lastTopUp.status === 'credited',
                at: lastTopUp.createdAt.toISOString(),
              }
            : null,
          earlier: earlier.map((e) => ({
            id: e.id,
            ticketNo: formatTicketNo(e.ticketNo),
            subject: text(e.subjectCiphertext),
            state: e.state,
            updatedAt: e.updatedAt.toISOString(),
          })),
        },
        events: events.map((e) => ({
          type: e.type,
          actorName: e.actor?.name ?? null,
          text: this.describe(e.type, e.data, names),
          createdAt: e.createdAt.toISOString(),
        })),
        can: {
          take:
            supportActiveStates.includes(state) &&
            state !== 'assistant' &&
            !mine &&
            (!c.assigneeId || access.lead),
          assign: access.lead && state !== 'closed',
          reply: mine && state !== 'solved' && state !== 'closed',
          resolve: (mine || access.lead) && supportActiveStates.includes(state),
          reopen: (mine || access.lead || !c.assigneeId) && state === 'solved',
        },
        agents,
        dispute: disputeInvoice
          ? {
              invoiceNumber: disputeInvoice.number,
              invoiceStatus: disputeInvoice.status,
              disputed: !!disputed,
              canRequestRefund: access.permissions.includes('refunds.request'),
              refunds: refunds.map((r) => ({
                ref: formatRefundRef(r.number),
                amountKobo: Number(r.amountKobo),
                status: r.status,
                createdAt: r.createdAt.toISOString(),
              })),
            }
          : null,
        serverTime: now.toISOString(),
      });
    });
  }

  private describe(
    type: string,
    data: Prisma.JsonValue,
    names: Map<string, string>,
  ) {
    const d =
      data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
    switch (type) {
      case 'created':
        return 'Ticket created';
      case 'state':
        return (
          'Status: ' +
          (supportTicketStateLabels[s('to') as SupportTicketState] ?? s('to'))
        );
      case 'assigned': {
        const to = names.get(s('to')) ?? 'an agent';
        const waited =
          typeof d.waitedMinutes === 'number'
            ? ` · waited ${d.waitedMinutes} min`
            : '';
        return d.auto
          ? `Given to ${to} automatically${waited}`
          : s('to')
            ? `Assigned to ${to}`
            : 'Unassigned';
      }
      case 'transferred':
        return `Transferred to ${names.get(s('to')) ?? 'an agent'}`;
      case 'priority':
        return (
          'Priority: ' +
          (supportPriorityLabels[
            s('to') as keyof typeof supportPriorityLabels
          ] ?? s('to'))
        );
      case 'category':
        return (
          'Category: ' +
          (supportCategoryLabels[s('to') as SupportCategory] ?? s('to'))
        );
      case 'tags':
        return 'Tags changed';
      case 'snoozed':
        return 'Snoozed';
      case 'sla_breached':
        return 'Past its reply time';
      case 'first_reply':
        return 'First reply sent';
      case 'reopened':
        return 'Reopened';
      case 'closed':
        return 'Closed automatically';
      case 'refund':
        return `Refund ${s('ref')} ${
          s('outcome') === 'approved'
            ? 'approved and paid to the wallet'
            : s('outcome') === 'rejected'
              ? 'rejected'
              : 'sent back to the requester'
        }`;
      case 'dispute':
        return `Dispute opened about ${s('invoice')}`;
      default:
        return type;
    }
  }

  /** Active staff who can answer tickets, for the assign list. */
  private async assignable(tx: Tx) {
    const users = await tx.user.findMany({
      where: {
        role: { not: 'buyer' },
        status: 'active',
        archivedAt: null,
      },
      select: {
        id: true,
        name: true,
        role: true,
        staffMembership: {
          select: { role: { select: { permissions: true, archivedAt: true } } },
        },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    return users
      .filter((u) => {
        const role = u.staffMembership?.role;
        return staffPermissionsFor(
          u.role,
          role ? (role.archivedAt ? [] : role.permissions) : undefined,
        ).includes('support.manage');
      })
      .slice(0, 200)
      .map((u) => ({ id: u.id, name: u.name }));
  }

  private async canAnswer(tx: Tx, userId: string) {
    const access = await staffAccess(tx, userId).catch(() => null);
    return !!access?.permissions.includes('support.manage' as StaffPermission);
  }

  async action(who: AuthIdentity, id: string, body: unknown) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    const value = input(supportTicketActionSchema, body);
    const now = this.now();
    let notifySolved = false;
    let handoff = false;
    await this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      await tx.$queryRaw`SELECT id FROM support_conversations WHERE id = ${id}::uuid FOR UPDATE`;
      const replay = await tx.supportTicketEvent.findUnique({
        where: {
          conversationId_requestKey: {
            conversationId: id,
            requestKey: value.idempotencyKey,
          },
        },
      });
      if (replay) return;
      const c = await tx.supportConversation.findUnique({ where: { id } });
      if (!c) throw new NotFoundException('Ticket not found.');
      if (c.anonymisedAt) throw new GoneException(SUPPORT_CLEARED_MESSAGE);
      if (c.version !== value.expectedVersion)
        throw new ConflictException(
          'This ticket changed. Refresh and try again.',
        );
      const state = c.state as SupportTicketState;
      const mine = c.assigneeId === who.user.id;
      const owner = mine || access.lead;
      const key = value.idempotencyKey;
      const update = (data: Prisma.SupportConversationUncheckedUpdateInput) =>
        tx.supportConversation.update({
          where: { id },
          data: { ...data, version: { increment: 1 }, updatedAt: now },
        });
      const audit = (action: string, before: object, after: object) =>
        tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: `support.${action}`,
            entityType: 'support_conversation',
            entityId: id,
            beforeCiphertext: encryptPii(JSON.stringify(before), 'audit'),
            afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
          },
        });
      switch (value.action) {
        case 'take': {
          if (
            !supportActiveStates.includes(state) ||
            state === 'assistant' ||
            mine
          )
            throw new ConflictException('This ticket can’t be taken now.');
          if (c.assigneeId && !access.lead)
            throw new ConflictException(
              'Another agent is handling this ticket.',
            );
          await update({
            assigneeId: who.user.id,
            ...(state === 'waiting' ? { state: 'open' } : {}),
          });
          await this.support.recordSystem(
            tx,
            id,
            supportJoinedLine(who.user.name, now, c.waitingSince),
          );
          await this.ensureAgent(tx, who.user.id);
          await tx.supportAgent.update({
            where: { userId: who.user.id },
            data: { lastAssignedAt: now },
          });
          await ticketEvent(
            tx,
            id,
            c.assigneeId ? 'transferred' : 'assigned',
            who.user.id,
            { to: who.user.id },
            key,
          );
          await audit(
            'take',
            { assigneeId: c.assigneeId },
            { assigneeId: who.user.id },
          );
          break;
        }
        case 'assign': {
          if (!access.lead)
            throw new ForbiddenException(
              'Only a team lead can assign tickets to someone else.',
            );
          if (state === 'closed' || state === 'solved')
            throw new ConflictException('Reopen this ticket first.');
          if (value.assigneeId === c.assigneeId) {
            await ticketEvent(
              tx,
              id,
              'assigned',
              who.user.id,
              { to: value.assigneeId },
              key,
            );
            return;
          }
          if (value.assigneeId) {
            if (!(await this.canAnswer(tx, value.assigneeId)))
              throw new BadRequestException(
                'Choose someone who can answer support tickets.',
              );
            const person = await tx.user.findUniqueOrThrow({
              where: { id: value.assigneeId },
              select: { name: true },
            });
            await update({
              assigneeId: value.assigneeId,
              ...(state === 'waiting' || state === 'assistant'
                ? { state: 'open' }
                : {}),
            });
            await this.support.recordSystem(
              tx,
              id,
              supportJoinedLine(person.name, now, c.waitingSince),
            );
            await this.ensureAgent(tx, value.assigneeId);
            await tx.supportAgent.update({
              where: { userId: value.assigneeId },
              data: { lastAssignedAt: now },
            });
            if (state === 'assistant') handoff = true;
          } else {
            await update({
              assigneeId: null,
              ...(state === 'assistant' ? {} : { state: 'waiting' }),
            });
            if (state !== 'assistant') handoff = true;
          }
          await ticketEvent(
            tx,
            id,
            c.assigneeId && value.assigneeId ? 'transferred' : 'assigned',
            who.user.id,
            { to: value.assigneeId },
            key,
          );
          await audit(
            'assign',
            { assigneeId: c.assigneeId },
            { assigneeId: value.assigneeId },
          );
          break;
        }
        case 'state': {
          if (!owner) throw new ForbiddenException('Take this ticket first.');
          if (!canMoveTicket(state, value.state))
            throw new ConflictException(
              `A ${supportTicketStateLabels[state].toLowerCase()} ticket can’t move to ${supportTicketStateLabels[value.state].toLowerCase()}.`,
            );
          if (value.state === 'open' && !c.assigneeId)
            throw new ConflictException('Take this ticket first.');
          await update({ state: value.state });
          if (value.state === 'solved') {
            await this.support.recordSystem(
              tx,
              id,
              'This conversation has been marked resolved. You can reopen it if you still need help.',
            );
            notifySolved = true;
          }
          await ticketEvent(
            tx,
            id,
            'state',
            who.user.id,
            { to: value.state },
            key,
          );
          await audit('state', { state }, { state: value.state });
          break;
        }
        case 'snooze': {
          if (!owner) throw new ForbiddenException('Take this ticket first.');
          const until = new Date(value.until);
          if (
            until.getTime() <= now.getTime() + 60_000 ||
            until.getTime() > now.getTime() + 30 * 86_400_000
          )
            throw new BadRequestException(
              'Snooze for between a minute and 30 days.',
            );
          if (!canMoveTicket(state, 'snoozed') || !c.assigneeId)
            throw new ConflictException('Only an open ticket can be snoozed.');
          await update({ state: 'snoozed', snoozedUntil: until });
          await ticketEvent(
            tx,
            id,
            'snoozed',
            who.user.id,
            { until: value.until },
            key,
          );
          await audit(
            'snooze',
            { state },
            { state: 'snoozed', until: value.until },
          );
          break;
        }
        case 'reopen': {
          if (state !== 'solved')
            throw new ConflictException(
              state === 'closed'
                ? 'Closed tickets stay closed. Start a new ticket for the buyer.'
                : 'This ticket is still open.',
            );
          if (c.assigneeId && !owner)
            throw new ForbiddenException(
              'Only the assignee or a team lead can reopen this.',
            );
          await update({ state: c.assigneeId ? 'open' : 'waiting' });
          await this.support.recordSystem(
            tx,
            id,
            'This conversation has been reopened for our support team.',
          );
          await ticketEvent(tx, id, 'reopened', who.user.id, {}, key);
          await audit(
            'reopen',
            { state },
            { state: c.assigneeId ? 'open' : 'waiting' },
          );
          if (!c.assigneeId) handoff = true;
          else {
            const rules = await ticketRules(tx);
            await tx.supportConversation.update({
              where: { id },
              data: {
                slaNextDueAt: addSupportMinutes(
                  now,
                  rules.nextReplyMinutes,
                  rules,
                ),
                slaBreachedAt: null,
              },
            });
          }
          break;
        }
        case 'priority':
        case 'category':
        case 'tags': {
          if (!owner && c.assigneeId)
            throw new ForbiddenException('Take this ticket first.');
          if (state === 'closed')
            throw new ConflictException('Closed tickets can’t be changed.');
          const field =
            value.action === 'priority'
              ? { priority: value.priority }
              : value.action === 'category'
                ? { categoryKey: value.category }
                : { tags: [...new Set(value.tags)] };
          const before =
            value.action === 'priority'
              ? c.priority
              : value.action === 'category'
                ? c.categoryKey
                : c.tags.join(',');
          await update(field);
          const to =
            value.action === 'priority'
              ? value.priority
              : value.action === 'category'
                ? value.category
                : [...new Set(value.tags)].join(',');
          await ticketEvent(
            tx,
            id,
            value.action,
            who.user.id,
            { from: before, to },
            key,
          );
          await audit(
            value.action,
            { [value.action]: before },
            { [value.action]: to },
          );
          break;
        }
      }
      if (handoff) await onHandoff(tx, id, now);
      if (notifySolved)
        await this.support.notifyBuyer(
          tx,
          id,
          'Your support conversation was resolved',
        );
    });
    await this.support.signal(id, false);
    if (handoff) await this.route();
    return this.detail(who, id);
  }

  async bulk(who: AuthIdentity, body: unknown) {
    const value = input(supportBulkActionSchema, body);
    let changed = 0,
      skipped = 0;
    for (const [index, id] of [...new Set(value.ids)].entries()) {
      const c = await this.db.supportConversation.findUnique({
        where: { id },
        select: { version: true },
      });
      if (!c) {
        skipped++;
        continue;
      }
      // A stable key per ticket so a retried bulk action changes nothing twice.
      const key = derivedKey(value.idempotencyKey, index);
      try {
        await this.action(who, id, {
          ...(value.action === 'assign'
            ? { action: 'assign', assigneeId: value.assigneeId ?? null }
            : value.action === 'priority'
              ? { action: 'priority', priority: value.priority }
              : { action: 'state', state: 'solved' }),
          expectedVersion: c.version,
          idempotencyKey: key,
        });
        changed++;
      } catch (error) {
        if (error instanceof ForbiddenException) throw error;
        skipped++;
      }
    }
    return supportBulkResultSchema.parse({ changed, skipped });
  }

  // ── Settings ────────────────────────────────────────────────────────────
  async settings(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const rules = await ticketRules(tx);
      return supportSettingsSchema.parse({
        opensMinute: rules.opensMinute,
        closesMinute: rules.closesMinute,
        openDays: [...rules.openDays],
        chatFirstReplyMinutes: rules.chatFirstReplyMinutes,
        ticketFirstReplyMinutes: rules.ticketFirstReplyMinutes,
        nextReplyMinutes: rules.nextReplyMinutes,
        defaultChatLimit: rules.defaultChatLimit,
        autoCloseHours: rules.autoCloseHours,
        awayAfterMinutes: rules.awayAfterMinutes,
      });
    });
  }
  async updateSettings(who: AuthIdentity, body: unknown) {
    const value = input(supportSettingsSchema, body);
    await this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      if (!access.lead)
        throw new ForbiddenException(
          'Only a team lead can change support settings.',
        );
      const before = await ticketRules(tx);
      await tx.supportSettings.upsert({
        where: { id: 1 },
        create: { id: 1, ...value, updatedById: who.user.id },
        update: { ...value, updatedById: who.user.id, updatedAt: this.now() },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'support.settings',
          entityType: 'support_settings',
          entityId: '1',
          beforeCiphertext: encryptPii(JSON.stringify(before), 'audit'),
          afterCiphertext: encryptPii(JSON.stringify(value), 'audit'),
        },
      });
    });
    return this.settings(who);
  }

  // ── Background ──────────────────────────────────────────────────────────
  async route() {
    try {
      const ids = await this.db.$transaction((tx) =>
        routeWaiting(tx, this.now()),
      );
      for (const id of ids) await this.support.signal(id, false);
      return ids.length;
    } catch {
      // The next tick retries; a hand-over is never lost.
      return 0;
    }
  }

  /**
   * Every few seconds from the support worker: start missing clocks, wake
   * snoozed tickets, flag late replies, close old solved tickets, mark idle
   * agents away and give waiting chats out. Safe to run twice.
   */
  async tick(force = false) {
    const nowMs = this.now().getTime();
    if (!force && nowMs - this.lastTick < 15_000) return;
    this.lastTick = nowMs;
    const now = new Date(nowMs);
    const changed = await this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { ok: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(7150, 2) AS ok`;
      if (!locked[0]?.ok) return [] as string[];
      const rules = await ticketRules(tx);
      const touched = new Set<string>();
      // Clocks for tickets handed over by older code paths.
      const unclocked = await tx.supportConversation.findMany({
        where: {
          state: { in: ['waiting', 'open'] },
          firstRepliedAt: null,
          slaFirstDueAt: null,
        },
        select: { id: true },
        take: 50,
      });
      for (const { id } of unclocked) {
        await onHandoff(tx, id, now);
        touched.add(id);
      }
      // Snoozes that have run out.
      const woken = await tx.supportConversation.findMany({
        where: { state: 'snoozed', snoozedUntil: { lte: now } },
        select: { id: true },
        take: 50,
      });
      for (const { id } of woken) {
        await tx.supportConversation.update({
          where: { id },
          data: {
            state: 'open',
            slaNextDueAt: addSupportMinutes(now, rules.nextReplyMinutes, rules),
            slaBreachedAt: null,
            version: { increment: 1 },
          },
        });
        await ticketEvent(tx, id, 'state', null, { to: 'open', woke: true });
        touched.add(id);
      }
      // Late replies: tell the team leads once per clock.
      const late = await tx.supportConversation.findMany({
        where: {
          slaBreachedAt: null,
          OR: [{ slaFirstDueAt: { lt: now } }, { slaNextDueAt: { lt: now } }],
        },
        select: { id: true, slaFirstDueAt: true, slaNextDueAt: true },
        take: 50,
      });
      for (const t of late) {
        const due = (t.slaFirstDueAt ?? t.slaNextDueAt) as Date;
        await tx.supportConversation.update({
          where: { id: t.id },
          data: { slaBreachedAt: now },
        });
        await ticketEvent(tx, t.id, 'sla_breached', null, {
          due: due.toISOString(),
        });
        await tx.staffActivityEvent.createMany({
          data: [
            {
              sourceKey: `support.sla:${t.id}:${due.toISOString()}`,
              kind: 'support.sla',
              entityId: t.id,
            },
          ],
          skipDuplicates: true,
        });
        touched.add(t.id);
      }
      // Solved tickets nobody reopened close for good.
      const old = await tx.supportConversation.findMany({
        where: {
          state: 'solved',
          solvedAt: { lte: new Date(nowMs - rules.autoCloseHours * 3_600_000) },
        },
        select: { id: true },
        take: 100,
      });
      for (const { id } of old) {
        await tx.supportConversation.update({
          where: { id },
          data: { state: 'closed', version: { increment: 1 } },
        });
        await ticketEvent(tx, id, 'closed', null);
        touched.add(id);
      }
      // Agents whose screen went quiet become away, so chats skip them.
      await tx.supportAgent.updateMany({
        where: {
          presence: 'online',
          OR: [
            { lastActiveAt: null },
            {
              lastActiveAt: {
                lt: new Date(nowMs - rules.awayAfterMinutes * 60_000),
              },
            },
          ],
        },
        data: { presence: 'away', updatedAt: now },
      });
      return [...touched];
    });
    for (const id of changed) await this.support.signal(id, false);
    await this.route();
  }
}

function derivedKey(base: string, index: number) {
  const hex = hashPii(`${base}:${index}`, 'support-request').slice(0, 32);
  // Shape it as a version-4 UUID so it fits the uuid column.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
