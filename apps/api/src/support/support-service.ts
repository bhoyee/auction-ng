import { requireStaffPermission } from '../auth/staff-access';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHash,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { createClient } from 'redis';
import sharp from 'sharp';
import { z } from 'zod';
import {
  requestsSupportHuman,
  supportRules,
  supportFaqs,
  supportCreateSchema,
  supportStaffCreateSchema,
  supportMessageInputSchema,
  supportActionSchema,
  supportConversationSchema,
  supportMessageSchema,
  supportListInputSchema,
  bidCancellationRequestSchema,
  bidCancellationStateSchema,
  LIVE_BID_COMMITMENT_NOTICE,
  effectiveAuctionFeeRules,
  fromLedgerKobo,
  type SupportListInput,
  type SupportAction,
  type SupportChangeType,
  SUPPORT_PDF_MAX_BYTES,
  detectSupportLinks,
  supportCardRefSchema,
  supportEditableUntil,
  supportMessageEditSchema,
  supportQuickReplySchema,
  supportRatingInputSchema,
  supportChatStatusSchema,
  supportHomeSchema,
  supportUnreadSchema,
  supportAssistantGreetingSchema,
  supportClosedNote,
  formatTicketNo,
  formatNaira,
  formatRefundRef,
  type SupportCardRef,
  type AssistantAction,
  type AssistantOutcome,
} from '@auction-ng/shared';
import {
  BID_STREAM_NAMESPACE,
  LIVE_BIDDER_HASH_DOMAIN,
  liveMonitorPrefix,
} from '@auction-ng/shared';
import { SUPPORT_CLEARED_MESSAGE } from './support-retention';
import type { Prisma } from '../generated/prisma/client';
import { AuthService, type AuthIdentity } from '../auth/auth-service';
import type { ImageStore } from '../catalogue/image-store';
import { encryptPii, decryptPii, hashPii } from '../security/pii';
import { bidRequestKey } from './bid-request-key';
import type { SupportAssistantService } from './support-assistant-service';
import {
  categoryForTopic,
  defaultTeamId,
  onBuyerMessage,
  onHandoff,
  onStaffReply,
  ticketEvent,
  ticketRules,
} from './support-ticket-flow';
type Tx = Prisma.TransactionClient;
type Dispute = { id: string; invoiceId: string; buyerId: string };
const staff = (identity: AuthIdentity) =>
  identity.permissions
    ? identity.permissions.includes('support.manage')
    : ['admin', 'support'].includes(identity.user.role);
// Releasing or resolving someone else's conversation is for team leads.
const lead = (identity: AuthIdentity) =>
  identity.permissions?.includes('support.lead') ?? false;
const text = (bytes: Uint8Array) =>
  decryptPii(Buffer.from(bytes), 'support-text');
const envelope = (value: string) => encryptPii(value, 'support-text');
const selected = {
  buyer: { select: { name: true } },
  assignee: { select: { name: true } },
} as const;
const anchorSchema = z
  .object({
    at: z.iso.datetime(),
    id: z.uuid(),
    n: z.number().int().nonnegative().optional(),
  })
  .strict();
function cursor(value: string | undefined, scope: string) {
  if (!value) return undefined;
  if (value.split('.').length !== 2) throw new BadRequestException();
  const [body, signature] = value.split('.');
  if (
    !body ||
    !signature ||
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
    throw new BadRequestException();
  }
}
function next(at: Date, id: string, scope: string, n?: number) {
  const body = Buffer.from(
    JSON.stringify({
      at: at.toISOString(),
      id,
      ...(n === undefined ? {} : { n }),
    }),
  ).toString('base64url');
  return body + '.' + hashPii(scope + ':' + body, 'support-cursor');
}
const storedCards = z.array(supportCardRefSchema).max(5).catch([]);
const storedActions = z.array(supportQuickReplySchema).max(8).catch([]);
/**
 * A PDF we keep: the right signature, an end marker, and none of the parts
 * that run things (scripts, launch actions, embedded files). There is no
 * virus scanner (owner decision 2026-12-06), so anything doubtful is refused.
 */
export function acceptablePdf(bytes: Buffer) {
  if (bytes.length < 64 || bytes.length > SUPPORT_PDF_MAX_BYTES) return false;
  if (!/^%PDF-[12]\.\d/.test(bytes.subarray(0, 8).toString('latin1')))
    return false;
  if (!bytes.subarray(-1024).toString('latin1').includes('%%EOF')) return false;
  const body = bytes.toString('latin1');
  return !/\/(?:JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA)\b/.test(body);
}
type MessageRow = Prisma.SupportMessageGetPayload<{
  include: {
    author: { select: { name: true } };
    attachments: {
      select: { id: true; bytes: true; kind: true; nameCiphertext: true };
    };
  };
}>;
const messageInclude = {
  author: { select: { name: true } },
  attachments: {
    select: { id: true, bytes: true, kind: true, nameCiphertext: true },
    orderBy: { id: 'asc' },
  },
} as const;
/** Replies to one ticket are emailed at most once in this time. */
export const SUPPORT_EMAIL_BUNDLE_MS = 10 * 60_000;
// Chats can queue on the buyer lock (exact retries) and the assistant does a
// few reads, so allow more than the 5 s default.
const SUPPORT_CHAT_TX = { maxWait: 15_000, timeout: 15_000 };
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
export class SupportService {
  private redis: ReturnType<typeof createClient> | undefined;
  /** Give waiting tickets out straight after a hand-over (set by the app). */
  afterHandoff?: () => Promise<unknown>;
  /** The guided assistant (part 3a, set by the app). */
  assistant?: SupportAssistantService;
  /** Whether the buyer has the site or app open (part 3a, set by the app). */
  buyerOnline?: (buyerId: string) => Promise<boolean>;
  private async routed(handoff: boolean) {
    if (!handoff || !this.afterHandoff) return;
    try {
      await this.afterHandoff();
    } catch {
      // The support tick retries routing.
    }
  }
  constructor(
    private readonly auth: AuthService,
    private readonly fileStore?: ImageStore,
  ) {}
  private get db() {
    return this.auth.db;
  }
  private databaseFiles() {
    if (this.auth.local || process.env.NODE_ENV === 'test') return true;
    try {
      return /^\/auction_ng_demo_[a-f0-9]{16}$/.test(
        new URL(process.env.DATABASE_URL ?? '').pathname,
      );
    } catch {
      return false;
    }
  }
  private role(identity: AuthIdentity) {
    if (identity.user.role !== 'buyer' && !staff(identity))
      throw new ForbiddenException();
  }
  private async identity(tx: Tx, identity: AuthIdentity) {
    this.role(identity);
    if (identity.user.role !== 'buyer')
      await requireStaffPermission(tx, identity.user.id, 'support.manage');
    await tx.$queryRaw`SELECT id FROM users WHERE id=${identity.user.id}::uuid FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({
      where: { id: identity.user.id },
    });
    const session = await tx.authSession.findFirst({
      where: {
        id: identity.sessionId,
        userId: user.id,
        revokedAt: null,
        accessExpiresAt: { gt: new Date() },
        expiresAt: { gt: new Date() },
        authenticatorVersion: user.authenticatorVersion,
      },
    });
    if (
      !session ||
      // A suspended buyer can still message support (2026-11-30).
      !(
        user.status === 'active' ||
        (user.role === 'buyer' && user.status === 'suspended')
      ) ||
      user.role !== identity.user.role ||
      (user.role === 'buyer'
        ? !session.buyerMfa
        : !(session.staffAuthenticated || session.staffMfa) ||
          (user.authenticatorEnabled && !session.staffMfa))
    )
      throw new UnauthorizedException();
  }
  private async conversation(
    tx: Tx,
    identity: AuthIdentity,
    id: string,
    lock = false,
  ) {
    this.role(identity);
    if (lock)
      await tx.$queryRaw`SELECT id FROM support_conversations WHERE id=${id}::uuid FOR UPDATE`;
    const row = await tx.supportConversation.findFirst({
      where: { id, ...(staff(identity) ? {} : { buyerId: identity.user.id }) },
      include: selected,
    });
    if (!row) throw new NotFoundException();
    // Cleared 2 years after closing (support part 4): nothing left to open.
    const { buyer, buyerId, createdById } = row;
    if (!buyer || !buyerId || !createdById || row.anonymisedAt)
      throw new GoneException(SUPPORT_CLEARED_MESSAGE);
    return { ...row, buyer, buyerId, createdById };
  }
  private present(
    row: Prisma.SupportConversationGetPayload<{ include: typeof selected }>,
    identity: AuthIdentity,
  ) {
    return supportConversationSchema.parse({
      id: row.id,
      number: row.number,
      subject: text(row.subjectCiphertext),
      reference: text(row.referenceCiphertext),
      topic: row.topic,
      status: row.status,
      mode: row.mode,
      version: row.version,
      buyerName: row.buyer?.name ?? '',
      assigneeName: row.assignee?.name ?? null,
      assignedToMe: row.assigneeId === identity.user.id,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  async get(identity: AuthIdentity, id: string) {
    return this.present(
      await this.conversation(this.db, identity, id),
      identity,
    );
  }
  /** The conversation, if this person may see it (404 otherwise). */
  async access(identity: AuthIdentity, id: string) {
    const row = await this.conversation(this.db, identity, id);
    return { id: row.id, buyerId: row.buyerId, categoryKey: row.categoryKey };
  }
  private presentMessage(row: MessageRow, identity: AuthIdentity) {
    const deleted = !!row.deletedAt;
    const until = supportEditableUntil(row.createdAt);
    const editable =
      !deleted &&
      row.kind === 'staff' &&
      row.authorId === identity.user.id &&
      staff(identity) &&
      until.getTime() > Date.now();
    return supportMessageSchema.parse({
      id: row.id,
      author: row.kind,
      authorName:
        row.author?.name ??
        (row.kind === 'assistant' ? 'Support assistant' : 'GiddyDeal'),
      text: deleted ? '' : text(row.bodyCiphertext),
      internal: row.internal,
      createdAt: row.createdAt.toISOString(),
      attachments: deleted
        ? []
        : row.attachments.map((file) => ({
            id: file.id,
            bytes: file.bytes,
            mime: file.kind === 'pdf' ? 'application/pdf' : 'image/webp',
            name: file.nameCiphertext
              ? decryptPii(
                  Buffer.from(file.nameCiphertext),
                  'support-file-name',
                )
              : null,
            thumb: file.kind === 'image',
          })),
      sequence: row.sequence,
      editedAt: row.editedAt?.toISOString() ?? null,
      deleted,
      cards: deleted ? [] : storedCards.parse(row.cards),
      editableUntil: editable ? until.toISOString() : null,
      actions: row.kind === 'assistant' ? storedActions.parse(row.actions) : [],
    });
  }
  private bidRequestKey(lotId: string) {
    return bidRequestKey(lotId);
  }
  async bidCancellation(identity: AuthIdentity, lotId: string) {
    if (identity.user.role !== 'buyer') throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const bid = await tx.bid.findFirst({
        where: { userId: identity.user.id, lotId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          maxKobo: true,
          acceptance: { select: { intent: { select: { bidRound: true } } } },
          isProxy: true,
          createdAt: true,
          lot: {
            select: {
              status: true,
              endAt: true,
              bidRound: true,
              auctionFeeVersion: true,
            },
          },
        },
      });
      const conversation = await tx.supportConversation.findUnique({
        where: {
          createdById_createKey: {
            createdById: identity.user.id,
            createKey: this.bidRequestKey(lotId),
          },
        },
        include: selected,
      });
      const blocked = await tx.bidCancellationApproval.findFirst({
        where: {
          lotId,
          buyerId: identity.user.id,
          status: { in: ['committed', 'completed'] },
        },
      });
      const current =
        bid &&
        (bid.acceptance?.intent.bidRound ?? 0) === bid.lot.bidRound &&
        !blocked;
      const policy = await tx.auctionFeePolicy.findUnique({
        where: { version: bid?.lot.auctionFeeVersion ?? 'auction-fees-v1' },
      });
      const feeBps = policy
        ? effectiveAuctionFeeRules({
            ...policy,
            lotFeeKobo: fromLedgerKobo(policy.lotFeeKobo),
          }).premiumBps
        : 0;
      const max = bid ? Number(bid.maxKobo) : 0;
      if (!Number.isSafeInteger(max)) throw new BadRequestException();
      return bidCancellationStateSchema.parse({
        commitment:
          current && bid
            ? {
                maxKobo: max,
                automatic: bid.isProxy,
                createdAt: bid.createdAt.toISOString(),
              }
            : null,
        canRequest:
          !!current &&
          !!bid &&
          bid.lot.status === 'open' &&
          bid.lot.endAt.getTime() > Date.now(),
        conversation: conversation
          ? this.present(conversation, identity)
          : null,
        feeBps,
        feeConsent: !!conversation?.bidCancellationFeeConsentAt,
        blocked: !!blocked,
      });
    });
  }
  async requestBidCancellation(
    identity: AuthIdentity,
    lotId: string,
    input: unknown,
  ) {
    const value = bidCancellationRequestSchema.parse(input);
    const state = await this.bidCancellation(identity, lotId);
    // One durable conversation per buyer/lot, including across refreshes and different devices.
    if (state.conversation) {
      await this.confirmCancellationFee(
        identity,
        state.conversation.id,
        state.feeBps,
      );
      return this.bidCancellation(identity, lotId);
    }
    if (!state.canRequest)
      throw new ConflictException(
        'Only an owned live bid can be sent for review.',
      );
    const lot = await this.db.lot.findUniqueOrThrow({
      where: { id: lotId },
      select: { lotNumber: true, title: true },
    });
    try {
      await this.create(identity, {
        subject: `Bid cancellation request · ${lot.lotNumber}`,
        topic: 'bidding',
        human: true,
        reference: lot.lotNumber,
        text: `Please review my bid cancellation request.\nItem: ${lot.title}\nAuction: /lots/${lotId}\nReason: ${value.reason}\n\n${LIVE_BID_COMMITMENT_NOTICE}\nI understand this request does not cancel my bid, release funds or pause the deal.`,
        idempotencyKey: this.bidRequestKey(lotId),
      });
    } catch (failure) {
      // Concurrent submissions with different reasons reuse the first committed conversation.
      if (
        !(failure instanceof ConflictException) ||
        !(await this.bidCancellation(identity, lotId)).conversation
      )
        throw failure;
    }
    const saved = await this.bidCancellation(identity, lotId);
    if (saved.conversation)
      await this.confirmCancellationFee(
        identity,
        saved.conversation.id,
        saved.feeBps,
      );
    return this.bidCancellation(identity, lotId);
  }
  private async confirmCancellationFee(
    identity: AuthIdentity,
    id: string,
    bps: number,
  ) {
    await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const row = await this.conversation(tx, identity, id, true);
      if (row.bidCancellationFeeConsentAt) return;
      await tx.supportConversation.update({
        where: { id },
        data: {
          bidCancellationFeeConsentAt: new Date(),
          version: { increment: 1 },
        },
      });
      await this.record(
        tx,
        id,
        'system',
        `Buyer confirmed the fee terms: staff-completed live bid cancellation costs ${bps / 100}% of the public bid price at approval. Requesting review is free; pre-bid cancellation before launch is free. The bid and funds remain active until cancellation is completed.`,
      );
    });
  }
  async list(identity: AuthIdentity, input: SupportListInput) {
    this.role(identity);
    const parsed = supportListInputSchema.parse(input);
    const status = parsed.status,
      limit = parsed.limit,
      scope = `${identity.user.id}:${status}:support`;
    const at = cursor(input.cursor, scope);
    const rows = await this.db.supportConversation.findMany({
      where: {
        ...(staff(identity) ? {} : { buyerId: identity.user.id }),
        anonymisedAt: null,
        ...(status === 'all' ? {} : { status }),
        ...(at
          ? {
              OR: [
                { updatedAt: { lt: new Date(at.at) } },
                { updatedAt: new Date(at.at), id: { lt: at.id } },
              ],
            }
          : {}),
      },
      include: selected,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const last = rows.slice(0, limit).at(-1);
    return {
      items: rows.slice(0, limit).map((row) => this.present(row, identity)),
      nextCursor:
        rows.length > limit && last
          ? next(last.updatedAt, last.id, scope)
          : null,
    };
  }
  async messages(
    identity: AuthIdentity,
    id: string,
    limit: number,
    page?: string,
    after?: number,
  ) {
    const conversation = await this.conversation(this.db, identity, id);
    const scope = `${identity.user.id}:${id}:messages`,
      at = cursor(page, scope);
    if (at && at.n === undefined) throw new BadRequestException();
    const catchUp = after !== undefined;
    const rows = await this.db.supportMessage.findMany({
      where: {
        conversationId: id,
        ...(staff(identity) ? {} : { internal: false }),
        ...(catchUp
          ? { sequence: { gt: after } }
          : at
            ? { sequence: { lt: at.n } }
            : {}),
      },
      include: messageInclude,
      // Catch-up reads oldest first; the client asks again if it got a full
      // page.
      orderBy: { sequence: catchUp ? 'asc' : 'desc' },
      take: limit + 1,
    });
    const shown = catchUp
      ? rows.slice(0, limit)
      : rows.slice(0, limit).reverse();
    const last = rows.slice(0, limit).at(-1);
    const mark = (sequence: number | null, seenAt: Date | null) =>
      sequence === null || !seenAt
        ? null
        : { sequence, at: seenAt.toISOString() };
    return {
      items: shown.map((row) => this.presentMessage(row, identity)),
      nextCursor:
        !catchUp && rows.length > limit && last
          ? next(last.createdAt, last.id, scope, last.sequence)
          : null,
      buyerSeen: mark(conversation.buyerSeenSequence, conversation.buyerSeenAt),
      staffSeen: mark(conversation.staffSeenSequence, conversation.staffSeenAt),
    };
  }
  /**
   * Move this side's "seen" marker forward. It never goes back, and never
   * past the newest message this side can read.
   */
  async seen(identity: AuthIdentity, id: string, sequence: number) {
    const conversation = await this.conversation(this.db, identity, id);
    const side = staff(identity) ? 'staff' : 'buyer';
    const newest = await this.db.supportMessage.aggregate({
      where: {
        conversationId: id,
        ...(side === 'buyer' ? { internal: false } : {}),
      },
      _max: { sequence: true },
    });
    const top = newest._max.sequence;
    if (top === null)
      return { sequence: 0, at: new Date().toISOString(), moved: false };
    const target = Math.min(sequence, top);
    const now = new Date();
    const moved =
      side === 'buyer'
        ? await this.db.$executeRaw`UPDATE support_conversations
            SET buyer_seen_sequence = ${target}, buyer_seen_at = ${now}
            WHERE id = ${id}::uuid AND COALESCE(buyer_seen_sequence, -1) < ${target}`
        : await this.db.$executeRaw`UPDATE support_conversations
            SET staff_seen_sequence = ${target}, staff_seen_at = ${now}
            WHERE id = ${id}::uuid AND COALESCE(staff_seen_sequence, -1) < ${target}`;
    const fresh = await this.db.supportConversation.findUniqueOrThrow({
      where: { id },
      select: {
        buyerSeenSequence: true,
        buyerSeenAt: true,
        staffSeenSequence: true,
        staffSeenAt: true,
      },
    });
    const value =
      side === 'buyer'
        ? { sequence: fresh.buyerSeenSequence, at: fresh.buyerSeenAt }
        : { sequence: fresh.staffSeenSequence, at: fresh.staffSeenAt };
    const mark = {
      sequence: value.sequence ?? 0,
      at: (value.at ?? now).toISOString(),
    };
    // Reading the whole chat clears its bell notices (and their pushes).
    if (side === 'buyer' && target >= top && conversation.buyerId)
      await this.db.notification.updateMany({
        where: {
          userId: conversation.buyerId,
          template: 'support-v1',
          readAt: null,
          reference: { startsWith: `support:${id}:` },
        },
        data: { readAt: now },
      });
    if (moved > 0)
      await this.publish('support-seen', {
        conversationId: id,
        buyerId: conversation.buyerId,
        by: side,
        ...mark,
      });
    return { ...mark, moved: moved > 0 };
  }
  /**
   * The realtime server checks, with the caller's own session, that they may
   * type in this conversation before it relays typing dots.
   */
  async liveAccess(identity: AuthIdentity, id: string) {
    const conversation = await this.conversation(this.db, identity, id);
    const name =
      identity.user.name.trim().split(/\s+/)[0]?.slice(0, 60) ||
      (staff(identity) ? 'Support' : 'Buyer');
    return {
      conversationId: id,
      buyerId: conversation.buyerId,
      by: staff(identity) ? ('staff' as const) : ('buyer' as const),
      name,
    };
  }
  /** The quick reply, if the assistant's latest message offered it. */
  private async offeredChoice(tx: Tx, id: string, choice: string) {
    const last = await tx.supportMessage.findFirst({
      where: { conversationId: id, kind: 'assistant' },
      orderBy: { sequence: 'desc' },
      select: { actions: true },
    });
    const found = storedActions
      .parse(last?.actions ?? [])
      .find((a) => a.id === choice);
    if (found) return found;
    return choice === 'human' || choice === 'menu'
      ? {
          id: choice,
          label: choice === 'human' ? 'Talk to a person' : 'Show topics',
        }
      : null;
  }
  /** Save what the assistant said and do what it decided. */
  private async applyAssistant(
    tx: Tx,
    id: string,
    outcome: AssistantOutcome,
    disputes?: Dispute[],
  ) {
    for (const m of outcome.messages)
      await this.record(tx, id, 'assistant', m.text, {
        cards: m.cards,
        actions: m.actions,
      });
    const row = await tx.supportConversation.findUniqueOrThrow({
      where: { id },
      select: {
        tags: true,
        priority: true,
        assistantState: true,
        buyerId: true,
      },
    });
    const extra = { ...outcome.flags, ...outcome.handoff };
    const category =
      extra.category &&
      (await tx.supportCategory.findUnique({ where: { key: extra.category } }))
        ? extra.category
        : undefined;
    const tags = [...new Set([...row.tags, ...(extra.tags ?? [])])].slice(
      0,
      10,
    );
    await tx.supportConversation.update({
      where: { id },
      data: {
        assistantState: outcome.state as Prisma.InputJsonValue,
        tags,
        ...(category ? { categoryKey: category } : {}),
        // Never lower an urgent ticket.
        ...(extra.priority && row.priority !== 'urgent'
          ? { priority: extra.priority }
          : {}),
        ...(outcome.handoff ? { state: 'waiting' } : {}),
        ...(outcome.solved ? { state: 'solved' } : {}),
        version: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    if (outcome.handoff) await onHandoff(tx, id);
    // A refund or item problem about one of the buyer's orders is a dispute
    // on that order (2026-12-07): the invoice shows Disputed and the ticket
    // shows the order. The assistant only offered the buyer's own invoices.
    const prior = z
      .object({ invoiceId: z.uuid().optional() })
      .loose()
      .safeParse(row.assistantState);
    const invoiceId = prior.success ? prior.data.invoiceId : undefined;
    if (
      outcome.handoff &&
      outcome.event?.flow === 'refund' &&
      invoiceId &&
      row.buyerId
    )
      disputes?.push({ id, invoiceId, buyerId: row.buyerId });
    if (outcome.event)
      await ticketEvent(tx, id, 'assistant', null, {
        flow: outcome.event.flow,
        outcome: outcome.event.outcome,
      });
    return !!outcome.handoff;
  }
  /**
   * After the chat's own transaction: the invoice is locked first, as staff
   * disputes and refund requests do, so the two can't deadlock, and the
   * "one open dispute per order" check runs under that lock.
   */
  private async openDisputes(disputes: Dispute[]) {
    for (const { id, invoiceId, buyerId } of disputes)
      try {
        await this.db.$transaction(async (tx) => {
          const [invoice] = await tx.$queryRaw<
            { id: string; number: string }[]
          >`
            SELECT id, number FROM invoices
            WHERE id = ${invoiceId}::uuid AND user_id = ${buyerId}::uuid
            FOR UPDATE`;
          if (!invoice) return;
          const open = await tx.invoiceDispute.count({
            where: {
              invoiceId: invoice.id,
              conversation: { status: { not: 'resolved' } },
            },
          });
          if (open) return;
          const created = await tx.invoiceDispute.createMany({
            data: [
              {
                conversationId: id,
                invoiceId: invoice.id,
                openedById: buyerId,
              },
            ],
            skipDuplicates: true,
          });
          if (created.count)
            await ticketEvent(tx, id, 'dispute', buyerId, {
              invoice: invoice.number,
            });
        });
      } catch {
        // The chat already went through; staff can still open it by hand.
        console.warn('A support dispute could not be recorded.');
      }
  }
  private async record(
    tx: Tx,
    id: string,
    kind: 'assistant' | 'system',
    body: string,
    extra: { cards?: SupportCardRef[]; actions?: AssistantAction[] } = {},
  ) {
    return tx.supportMessage.create({
      data: {
        sequence: await this.sequence(tx, id),
        conversationId: id,
        kind,
        bodyCiphertext: envelope(body),
        ...(extra.cards?.length
          ? { cards: extra.cards.map((c) => ({ ...c })) }
          : {}),
        ...(kind === 'assistant' && extra.actions?.length
          ? { actions: extra.actions.map((a) => ({ ...a })) }
          : {}),
        requestKey: randomUUID(),
        requestHash: hashPii(body, 'support-request'),
      },
    });
  }
  private async sequence(tx: Tx, id: string) {
    return (
      ((
        await tx.supportMessage.aggregate({
          where: { conversationId: id },
          _max: { sequence: true },
        })
      )._max.sequence ?? -1) + 1
    );
  }
  private async audit(
    tx: Tx,
    identity: AuthIdentity,
    id: string,
    action: string,
  ) {
    await tx.auditLog.create({
      data: {
        actorId: identity.user.id,
        action: `support.${action}`,
        entityType: 'support_conversation',
        entityId: id,
      },
    });
  }
  private hash(identity: AuthIdentity, value: unknown) {
    return hashPii(
      identity.user.id + ':' + JSON.stringify(value),
      'support-request',
    );
  }
  async create(identity: AuthIdentity, input: unknown) {
    const staffInput = staff(identity)
      ? supportStaffCreateSchema.parse(input)
      : null;
    const value = staffInput ?? supportCreateSchema.parse(input);
    const hash = this.hash(identity, value);
    await this.assistant?.warm();
    const created = await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const existing = await tx.supportConversation.findUnique({
        where: {
          createdById_createKey: {
            createdById: identity.user.id,
            createKey: value.idempotencyKey,
          },
        },
      });
      if (existing) {
        if (existing.requestHash !== hash)
          throw new ConflictException(
            'This request key was used for different content.',
          );
        return { id: existing.id, human: false };
      }
      const buyer = staffInput
        ? await tx.user.findUnique({
            where: { emailHash: hashPii(staffInput.buyerEmail, 'email') },
          })
        : await tx.user.findUnique({ where: { id: identity.user.id } });
      if (
        !buyer ||
        buyer.role !== 'buyer' ||
        !['active', 'suspended'].includes(buyer.status)
      )
        throw new BadRequestException('Use an active buyer account.');
      if (
        (await tx.supportConversation.count({
          where: {
            createdById: identity.user.id,
            createdAt: { gt: new Date(Date.now() - 86400000) },
          },
        })) >=
        (staff(identity)
          ? supportRules.dailyStaffConversations
          : supportRules.dailyBuyerConversations)
      )
        throw new BadRequestException(
          'Reply to an existing conversation or try again tomorrow.',
        );
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const number =
        'SUP-' +
        Array.from(
          { length: 8 },
          () => alphabet[randomInt(alphabet.length)],
        ).join('');
      const human =
        value.human || staff(identity) || requestsSupportHuman(value.text);
      const row = await tx.supportConversation.create({
        data: {
          number,
          buyerId: buyer.id,
          createdById: identity.user.id,
          createKey: value.idempotencyKey,
          requestHash: hash,
          subjectCiphertext: envelope(value.subject),
          referenceCiphertext: envelope(value.reference),
          topic: value.topic,
          mode: human ? 'human' : 'assistant',
          // A ticket a person opens is theirs, and their message is the
          // first reply.
          state: staffInput ? 'open' : human ? 'waiting' : 'assistant',
          ...(staffInput
            ? {
                assigneeId: identity.user.id,
                firstRepliedAt: new Date(),
                handedOverAt: new Date(),
              }
            : {}),
          channel: staffInput ? 'ticket' : 'live_chat',
          categoryKey: categoryForTopic(value.topic),
          teamId: await defaultTeamId(tx),
        },
      });
      await ticketEvent(tx, row.id, 'created', identity.user.id);
      const first = await tx.supportMessage.create({
        data: {
          sequence: 0,
          conversationId: row.id,
          authorId: identity.user.id,
          kind: staff(identity) ? 'staff' : 'buyer',
          bodyCiphertext: envelope(value.text),
          cards: detectSupportLinks(value.text),
          requestKey: value.idempotencyKey,
          requestHash: hash,
        },
      });
      let handedOver = false;
      if (!human && this.assistant) {
        // The assistant greets, then answers the buyer's first message.
        const name = firstName(buyer.name);
        const greeting = await this.assistant.greeting(tx, name);
        await this.record(tx, row.id, 'assistant', greeting.message.text, {
          actions: greeting.message.actions,
        });
        handedOver = await this.applyAssistant(
          tx,
          row.id,
          await this.assistant.respond(
            tx,
            { buyerId: buyer.id, assistantState: {} },
            name,
            {
              choice: value.choice,
              text: value.choice ? '' : value.text,
              files: 0,
              wantsPerson: false,
            },
          ),
        );
      } else
        await this.record(
          tx,
          row.id,
          'assistant',
          human
            ? 'Your conversation has been sent to our team. You can leave this page and return to the same conversation; we will notify you when someone replies.'
            : 'I am GiddyDeal’s guided support assistant. Choose a help topic below, or select Talk to a person at any time. Never share passwords, verification codes, BVN, full card details or pickup passes.',
        );
      if (human && !staffInput) await onHandoff(tx, row.id);
      if (staff(identity))
        await this.notify(
          tx,
          row.id,
          first.id,
          'A support conversation was opened for you',
        );
      await this.audit(tx, identity, row.id, 'created');
      return { id: row.id, human: human || handedOver };
    }, SUPPORT_CHAT_TX);
    await this.signal(created.id, false, 'message');
    await this.routed(created.human && !staffInput);
    return this.get(identity, created.id);
  }
  private async encodeImages(
    images: z.infer<typeof supportMessageInputSchema>['images'],
  ) {
    const outputs: { output: Buffer; thumb: Buffer }[] = [];
    for (const image of images) {
      const bytes = Buffer.from(image.data, 'base64');
      if (
        bytes.length > supportRules.maxImageBytes ||
        bytes.toString('base64') !== image.data
      )
        throw new BadRequestException('Use a smaller JPEG, PNG or WebP image.');
      try {
        const source = sharp(bytes, {
          limitInputPixels: 16000000,
          animated: false,
        });
        const metadata = await source.metadata();
        if (
          !['jpeg', 'png', 'webp'].includes(metadata.format ?? '') ||
          image.mime !== 'image/' + metadata.format ||
          (metadata.pages ?? 1) > 1
        )
          throw Error('Unsupported image');
        const output = await source
          .rotate()
          .resize({
            width: 1600,
            height: 1600,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: 75 })
          .toBuffer();
        if (output.length > supportRules.maxStoredImageBytes)
          throw Error('Image too large');
        // A small preview for the chat; the full image opens on request.
        const thumb = await sharp(output)
          .resize({ width: 320, height: 320, fit: 'inside' })
          .webp({ quality: 60 })
          .toBuffer();
        outputs.push({ output, thumb });
      } catch {
        throw new BadRequestException(
          'This image could not be attached. Use a smaller, still JPEG, PNG or WebP.',
        );
      }
    }
    return outputs;
  }
  private checkPdfs(files: z.infer<typeof supportMessageInputSchema>['files']) {
    return files.map((file) => {
      const bytes = Buffer.from(file.data, 'base64');
      if (bytes.toString('base64') !== file.data || !acceptablePdf(bytes))
        throw new BadRequestException(
          'This PDF could not be attached. Use a PDF under 5 MB without forms or scripts, or send a photo instead.',
        );
      return { bytes, name: file.name };
    });
  }
  async send(identity: AuthIdentity, id: string, input: unknown) {
    const value = supportMessageInputSchema.parse(input);
    if (value.internal && !staff(identity)) throw new ForbiddenException();
    const initial = await this.conversation(this.db, identity, id);
    const images = await this.encodeImages(value.images),
      pdfs = this.checkPdfs(value.files),
      hash = this.hash(identity, value);
    const files: {
      bytes: number;
      kind: 'image' | 'pdf';
      contentCiphertext: Buffer<ArrayBuffer>;
      nameCiphertext?: Buffer<ArrayBuffer>;
      thumbCiphertext?: Buffer<ArrayBuffer>;
    }[] = [];
    if (
      (images.length || pdfs.length) &&
      !this.fileStore?.writePrivate &&
      !this.databaseFiles()
    )
      throw new BadRequestException(
        'Private attachments are unavailable. Send your message without files or contact support.',
      );
    const alreadySaved = await this.db.supportMessage.findUnique({
      where: {
        conversationId_requestKey: {
          conversationId: id,
          requestKey: value.idempotencyKey,
        },
      },
    });
    if (alreadySaved) {
      if (
        alreadySaved.requestHash !== hash ||
        alreadySaved.authorId !== identity.user.id
      )
        throw new ConflictException();
      return this.get(identity, id);
    }
    if (
      initial.status === 'resolved' ||
      (staff(identity) &&
        !value.internal &&
        initial.assigneeId !== identity.user.id)
    )
      throw new ConflictException();
    for (const { output, thumb } of images)
      files.push({
        bytes: output.length,
        kind: 'image',
        contentCiphertext: encryptPii(
          output.toString('base64'),
          'support-file',
        ),
        thumbCiphertext: encryptPii(thumb.toString('base64'), 'support-file'),
      });
    for (const { bytes, name } of pdfs)
      files.push({
        bytes: bytes.length,
        kind: 'pdf',
        contentCiphertext: encryptPii(bytes.toString('base64'), 'support-file'),
        nameCiphertext: encryptPii(name, 'support-file-name'),
      });
    let handoff = false;
    const disputes: Dispute[] = [];
    if (!staff(identity)) await this.assistant?.warm();
    await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const row = await this.conversation(tx, identity, id, true);
      const existing = await tx.supportMessage.findUnique({
        where: {
          conversationId_requestKey: {
            conversationId: id,
            requestKey: value.idempotencyKey,
          },
        },
      });
      if (existing) {
        if (
          existing.requestHash !== hash ||
          existing.authorId !== identity.user.id
        )
          throw new ConflictException();
        return;
      }
      if (row.status === 'resolved')
        throw new ConflictException(
          'Reopen this conversation before replying.',
        );
      if (
        staff(identity) &&
        !value.internal &&
        row.assigneeId !== identity.user.id
      )
        throw new ConflictException(
          'Take over this conversation before replying.',
        );
      if (
        (await tx.supportMessage.count({ where: { conversationId: id } })) >=
        supportRules.maxMessages
      )
        throw new ConflictException(
          'Start another conversation and include this reference.',
        );
      if (
        files.length &&
        (await tx.supportAttachment.count({
          where: { message: { conversationId: id } },
        })) +
          files.length >
          supportRules.maxConversationImages
      )
        throw new BadRequestException(
          'This conversation has reached its limit of 30 files. Start a new conversation for more.',
        );
      // A quick reply counts only if the assistant just offered it.
      const offered =
        value.choice && !staff(identity)
          ? await this.offeredChoice(tx, id, value.choice)
          : null;
      if (value.choice && !offered && !value.text && !files.length)
        throw new ConflictException(
          'That option is no longer available. Choose again.',
        );
      const message = await tx.supportMessage.create({
        data: {
          sequence: await this.sequence(tx, id),
          conversationId: id,
          authorId: identity.user.id,
          kind: staff(identity) ? 'staff' : 'buyer',
          internal: value.internal,
          bodyCiphertext: envelope(
            value.text ||
              offered?.label ||
              supportFaqs.find((faq) => faq.id === value.faqId)?.title ||
              (pdfs.length && !images.length
                ? 'File attachment'
                : 'Image attachment'),
          ),
          cards: detectSupportLinks(value.text),
          requestKey: value.idempotencyKey,
          requestHash: hash,
        },
      });
      if (files.length)
        await tx.supportAttachment.createMany({
          data: files.map((file) => ({
            messageId: message.id,
            ...file,
          })),
        });
      if (!value.internal) {
        await tx.supportConversation.update({
          where: { id },
          data: { version: { increment: 1 }, updatedAt: new Date() },
        });
        if (
          !staff(identity) &&
          row.mode === 'assistant' &&
          this.assistant &&
          !value.faqId
        )
          handoff = await this.applyAssistant(
            tx,
            id,
            await this.assistant.respond(tx, row, firstName(row.buyer.name), {
              choice: offered?.id,
              text: offered ? '' : value.text,
              files: files.length,
              wantsPerson: requestsSupportHuman(value.text),
            }),
            disputes,
          );
        else if (
          !staff(identity) &&
          row.mode === 'assistant' &&
          requestsSupportHuman(value.text)
        ) {
          await tx.supportConversation.update({
            where: { id },
            data: { mode: 'human' },
          });
          await onHandoff(tx, id);
          handoff = true;
          await this.record(
            tx,
            id,
            'system',
            'Human support requested. Your messages are saved for the team. You can leave a message and return later; we will notify you when someone replies.',
          );
        } else if (!staff(identity) && row.mode === 'assistant')
          await this.record(
            tx,
            id,
            'assistant',
            supportFaqs.find((faq) => faq.id === value.faqId)?.answer ??
              'I can help with the approved topics below. For a specific payment, account or purchase problem, select Talk to a person so our team can investigate. Your messages will stay in this conversation.',
          );
        if (staff(identity)) {
          await onStaffReply(tx, id, identity.user.id);
          await this.notify(
            tx,
            id,
            message.id,
            `${firstName(identity.user.name)} replied to your support chat`,
            {
              reply: {
                agent: identity.user.name,
                text: value.text || 'Sent you a file.',
              },
            },
          );
        } else if (!handoff) await onBuyerMessage(tx, id);
      }
      if (staff(identity))
        await this.audit(
          tx,
          identity,
          id,
          value.internal ? 'internal_note' : 'replied',
        );
    }, SUPPORT_CHAT_TX);
    await this.signal(id, value.internal, 'message');
    await this.openDisputes(disputes);
    await this.routed(handoff);
    return this.get(identity, id);
  }
  async action(identity: AuthIdentity, id: string, input: SupportAction) {
    const value = supportActionSchema.parse(input),
      hash = this.hash(identity, value);
    let handoff = false;
    await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const row = await this.conversation(tx, identity, id, true);
      const previous = await tx.supportMessage.findUnique({
        where: {
          conversationId_requestKey: {
            conversationId: id,
            requestKey: value.idempotencyKey,
          },
        },
      });
      if (previous) {
        if (previous.requestHash !== hash) throw new ConflictException();
        return;
      }
      if (row.version !== value.expectedVersion)
        throw new ConflictException(
          'This conversation changed. Refresh and try again.',
        );
      if (row.status === 'resolved' && value.action !== 'reopen')
        throw new ConflictException('Reopen this conversation first.');
      if (
        value.action !== 'resolve' &&
        (await tx.supportMessage.count({ where: { conversationId: id } })) >=
          supportRules.maxMessages
      )
        throw new ConflictException(
          'Start another conversation and include this reference.',
        );
      let data: Prisma.SupportConversationUpdateInput = {},
        body = '';
      switch (value.action) {
        case 'handoff':
          if (row.status === 'resolved') throw new ConflictException();
          data = { mode: 'human' };
          body =
            'Human support requested. Your messages are saved for the team; if nobody is available, leave a message and return later.';
          break;
        case 'claim':
          if (!staff(identity)) throw new ForbiddenException();
          if (row.assigneeId && row.assigneeId !== identity.user.id)
            throw new ConflictException(
              'Another agent is handling this conversation.',
            );
          if (row.status === 'resolved') throw new ConflictException();
          data = {
            mode: 'human',
            status: 'in_progress',
            assignee: { connect: { id: identity.user.id } },
          };
          body = `${identity.user.name} has joined the conversation.`;
          break;
        case 'release':
          if (
            !staff(identity) ||
            (row.assigneeId !== identity.user.id && !lead(identity))
          )
            throw new ForbiddenException();
          data = {
            status: 'open',
            mode: 'human',
            assignee: { disconnect: true },
          };
          body = 'This conversation is waiting for the support team.';
          break;
        case 'resolve':
          if (
            staff(identity) &&
            row.assigneeId !== identity.user.id &&
            !lead(identity)
          )
            throw new ForbiddenException();
          data = { status: 'resolved' };
          body =
            'This conversation has been marked resolved. You can reopen it if you still need help.';
          break;
        case 'reopen':
          if (row.status !== 'resolved') throw new ConflictException();
          data = {
            status: 'open',
            mode: 'human',
            assignee: { disconnect: true },
          };
          body = 'This conversation has been reopened for our support team.';
          break;
      }
      await tx.supportConversation.update({
        where: { id },
        data: { ...data, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (['handoff', 'release', 'reopen'].includes(value.action)) {
        await onHandoff(tx, id);
        handoff = true;
      } else
        await ticketEvent(
          tx,
          id,
          value.action === 'claim' ? 'assigned' : 'state',
          identity.user.id,
          value.action === 'claim'
            ? { to: identity.user.id }
            : { to: 'solved' },
        );
      await tx.supportMessage.create({
        data: {
          sequence: await this.sequence(tx, id),
          conversationId: id,
          kind: 'system',
          bodyCiphertext: envelope(body),
          requestKey: value.idempotencyKey,
          requestHash: hash,
        },
      });
      await this.audit(tx, identity, id, value.action);
      if (staff(identity) && value.action === 'resolve')
        await this.notifyBuyer(
          tx,
          id,
          'Your support conversation was resolved',
        );
    });
    await this.signal(id, false);
    await this.routed(handoff);
    return this.get(identity, id);
  }
  /**
   * Change or remove your own staff message, for five minutes after sending.
   * Repeating the same change is harmless; every change is audited.
   */
  async edit(identity: AuthIdentity, messageId: string, input: unknown) {
    if (!staff(identity)) throw new ForbiddenException();
    const value = supportMessageEditSchema.parse(input);
    const result = await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      await tx.$queryRaw`SELECT id FROM support_messages WHERE id=${messageId}::uuid FOR UPDATE`;
      const row = await tx.supportMessage.findUnique({
        where: { id: messageId },
        include: messageInclude,
      });
      if (!row || row.kind !== 'staff' || row.authorId !== identity.user.id)
        throw new NotFoundException();
      const removing = 'delete' in value;
      if (row.deletedAt) {
        if (removing) return { row, changed: false };
        throw new ConflictException('This message was deleted.');
      }
      const before = text(row.bodyCiphertext);
      if (!removing && before === value.text) return { row, changed: false };
      if (supportEditableUntil(row.createdAt).getTime() <= Date.now())
        throw new ConflictException(
          'Messages can only be changed for 5 minutes after sending. Send a new message instead.',
        );
      const now = new Date();
      const updated = await tx.supportMessage.update({
        where: { id: messageId },
        data: removing
          ? { deletedAt: now, bodyCiphertext: envelope(''), cards: [] }
          : {
              editedAt: now,
              bodyCiphertext: envelope(value.text),
              cards: detectSupportLinks(value.text),
            },
        include: messageInclude,
      });
      await tx.auditLog.create({
        data: {
          actorId: identity.user.id,
          action: removing
            ? 'support.message_deleted'
            : 'support.message_edited',
          entityType: 'support_message',
          entityId: messageId,
          beforeCiphertext: encryptPii(
            JSON.stringify({ text: before }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify(removing ? { deleted: true } : { text: value.text }),
            'audit',
          ),
        },
      });
      return { row: updated, changed: true };
    });
    if (result.changed)
      await this.signal(
        result.row.conversationId,
        result.row.internal,
        'message',
      );
    return this.presentMessage(result.row, identity);
  }
  async attachment(
    identity: AuthIdentity,
    id: string,
    size: 'full' | 'thumb' = 'full',
  ) {
    this.role(identity);
    const file = await this.db.supportAttachment.findFirst({
      where: {
        id,
        message: {
          deletedAt: null,
          ...(staff(identity)
            ? {}
            : { internal: false, conversation: { buyerId: identity.user.id } }),
        },
      },
    });
    if (!file) throw new NotFoundException();
    const pdf = file.kind === 'pdf';
    const name = file.nameCiphertext
      ? decryptPii(Buffer.from(file.nameCiphertext), 'support-file-name')
      : null;
    // Older images have no preview: the full image stands in.
    const encrypted =
      size === 'thumb' && file.thumbCiphertext
        ? Buffer.from(file.thumbCiphertext)
        : file.objectKey
          ? await this.fileStore?.read(file.objectKey)
          : file.contentCiphertext
            ? Buffer.from(file.contentCiphertext)
            : undefined;
    if (!encrypted) throw new NotFoundException();
    return {
      bytes: Buffer.from(decryptPii(encrypted, 'support-file'), 'base64'),
      mime: pdf ? ('application/pdf' as const) : ('image/webp' as const),
      name,
    };
  }
  async availability() {
    return {
      attachmentsEnabled:
        !!this.fileStore?.writePrivate || this.databaseFiles(),
      available:
        (await this.db.supportPresence.count({
          where: {
            accepting: true,
            expiresAt: { gt: new Date() },
            user: {
              status: 'active',
              archivedAt: null,
              OR: [
                { role: 'admin' },
                {
                  staffMembership: {
                    is: {
                      role: {
                        archivedAt: null,
                        permissions: { has: 'support.manage' },
                      },
                    },
                  },
                },
                { role: 'support', staffMembership: { is: null } },
              ],
            },
          },
        })) > 0,
    };
  }
  async flushAttachments(onlyId?: string) {
    const store = this.fileStore;
    if (!store?.writePrivate) return 0;
    const rows = await this.db.supportAttachment.findMany({
      where: { objectKey: null, ...(onlyId ? { id: onlyId } : {}) },
      orderBy: { id: 'asc' },
      take: supportRules.imageOffloadBatch,
      include: { message: { select: { conversationId: true } } },
    });
    for (const row of rows) {
      if (!row.contentCiphertext) continue;
      const objectKey = `support/${row.message.conversationId}/${row.id}`;
      await store.writePrivate(objectKey, Buffer.from(row.contentCiphertext));
      await this.db.supportAttachment.updateMany({
        where: { id: row.id, objectKey: null },
        data: { objectKey, contentCiphertext: null },
      });
    }
    return rows.length;
  }
  async presence(identity: AuthIdentity, accepting: boolean) {
    if (!staff(identity)) throw new ForbiddenException();
    await this.db.$transaction(async (tx) => {
      await this.identity(tx, identity);
      const previous = await tx.supportPresence.findUnique({
        where: { userId: identity.user.id },
      });
      await tx.supportPresence.upsert({
        where: { userId: identity.user.id },
        create: {
          userId: identity.user.id,
          accepting,
          expiresAt: new Date(Date.now() + supportRules.presenceMs),
        },
        update: {
          accepting,
          expiresAt: new Date(Date.now() + supportRules.presenceMs),
        },
      });
      if (!previous || previous.accepting !== accepting)
        await tx.auditLog.create({
          data: {
            actorId: identity.user.id,
            action: 'support.availability',
            entityType: 'user',
            entityId: identity.user.id,
            afterCiphertext: encryptPii(JSON.stringify({ accepting }), 'audit'),
          },
        });
    });
    return this.availability();
  }
  /** A system line in the conversation, for ticket actions. */
  recordSystem(tx: Tx, id: string, body: string) {
    return this.record(tx, id, 'system', body);
  }
  /** Email the buyer about the latest message (bundled by the outbox). */
  // ── Buyer chat extras (part 3a) ─────────────────────────────────────────
  /** The assistant's greeting, before the buyer starts a chat. */
  async assistantGreeting(identity: AuthIdentity) {
    if (staff(identity)) throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      const buyer = await tx.user.findUniqueOrThrow({
        where: { id: identity.user.id },
        select: { name: true },
      });
      if (!this.assistant)
        return supportAssistantGreetingSchema.parse({
          text: 'Hi, how can we help today?',
          actions: [{ id: 'human', label: 'Talk to a person' }],
          closedNote: supportClosedNote(new Date(), await ticketRules(tx)),
        });
      const { message, closedNote } = await this.assistant.greeting(
        tx,
        firstName(buyer.name),
      );
      return supportAssistantGreetingSchema.parse({
        text: message.text,
        actions: message.actions,
        closedNote,
      });
    });
  }
  /** Place in line, support hours and rating, beside the messages. */
  /** How long the last 20 hand-overs (7 days) waited for a first reply. */
  private async replyMinutes() {
    const rows = await this.db.$queryRaw<{ minutes: number | null }[]>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_replied_at - handed_over_at) / 60)::float AS minutes
      FROM (
        SELECT first_replied_at, handed_over_at FROM support_conversations
        WHERE handed_over_at IS NOT NULL AND first_replied_at > handed_over_at
          AND handed_over_at > now() - interval '7 days'
        ORDER BY handed_over_at DESC LIMIT 20
      ) recent`;
    const median = rows[0]?.minutes;
    return median === null || median === undefined
      ? null
      : Math.max(1, Math.round(median));
  }
  /**
   * The buyer's Help home: their latest conversations with a preview and
   * unread count, the typical reply time and the closed-hours note. A fixed
   * number of queries.
   */
  async home(identity: AuthIdentity) {
    if (staff(identity)) throw new ForbiddenException();
    const buyerId = identity.user.id;
    const [rows, replyMinutes, rules] = await Promise.all([
      this.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM support_conversations
        WHERE buyer_id = ${buyerId}::uuid
        ORDER BY (state IN ('solved', 'closed')), updated_at DESC, id DESC
        LIMIT 5`,
      this.replyMinutes(),
      ticketRules(this.db),
    ]);
    const ids = rows.map((r) => r.id);
    const [conversations, latest, unread] = ids.length
      ? await Promise.all([
          this.db.supportConversation.findMany({
            where: { id: { in: ids } },
            select: {
              id: true,
              ticketNo: true,
              subjectCiphertext: true,
              state: true,
              updatedAt: true,
              assignee: { select: { name: true } },
            },
          }),
          this.db.$queryRaw<
            {
              conversation_id: string;
              kind: string;
              body: Uint8Array;
              deleted: boolean;
            }[]
          >`
            SELECT DISTINCT ON (conversation_id) conversation_id, kind, body_ciphertext AS body, deleted_at IS NOT NULL AS deleted
            FROM support_messages
            WHERE conversation_id = ANY(${ids}::uuid[]) AND NOT internal
            ORDER BY conversation_id, sequence DESC`,
          this.db.$queryRaw<{ conversation_id: string; n: number }[]>`
            SELECT m.conversation_id, count(*)::int AS n
            FROM support_messages m
            JOIN support_conversations c ON c.id = m.conversation_id
            WHERE m.conversation_id = ANY(${ids}::uuid[]) AND NOT m.internal
              AND m.kind <> 'buyer'
              AND m.sequence > COALESCE(c.buyer_seen_sequence, -1)
            GROUP BY m.conversation_id`,
        ])
      : [[], [], []];
    const short = (value: string) =>
      value.length > 90 ? value.slice(0, 89).trimEnd() + '…' : value;
    return supportHomeSchema.parse({
      conversations: ids.flatMap((id) => {
        const row = conversations.find((c) => c.id === id);
        if (!row) return [];
        const last = latest.find((m) => m.conversation_id === id);
        return [
          {
            id,
            ticketNo: formatTicketNo(row.ticketNo),
            subject: text(row.subjectCiphertext),
            state: row.state,
            agentName: row.assignee ? firstName(row.assignee.name) : null,
            preview: !last
              ? ''
              : last.deleted
                ? 'Message deleted'
                : short(text(last.body).replace(/\s+/g, ' ')),
            previewFrom: !last
              ? 'system'
              : last.kind === 'buyer'
                ? 'you'
                : last.kind,
            unread: unread.find((u) => u.conversation_id === id)?.n ?? 0,
            updatedAt: row.updatedAt.toISOString(),
          },
        ];
      }),
      replyMinutes,
      closedNote: supportClosedNote(new Date(), rules),
    });
  }
  /**
   * A refund request raised from a ticket was decided (2026-12-07): staff
   * see a note and a history line, the buyer sees approved refunds in the
   * chat, and a ticket waiting on the buyer comes back to the agent. Runs
   * after the refund's own transaction, so it can never block or undo the
   * money; running it twice adds nothing (one event per request and
   * outcome).
   */
  async noteRefundDecision(requestId: string) {
    const r = await this.db.refundRequest.findUnique({
      where: { id: requestId },
      select: {
        ticketId: true,
        number: true,
        amountKobo: true,
        status: true,
        decidedById: true,
        decidedBy: { select: { name: true } },
      },
    });
    const ticketId = r?.ticketId;
    if (!r || !ticketId || r.status === 'requested') return false;
    const outcome = r.status as 'approved' | 'rejected' | 'sent_back';
    const ref = formatRefundRef(r.number);
    const amount = formatNaira(fromLedgerKobo(r.amountKobo));
    const who = r.decidedBy?.name ?? 'Finance';
    // One stable key per request and outcome, as a UUID.
    const hex = createHash('sha256')
      .update(`refund-decision:${requestId}:${outcome}`)
      .digest('hex');
    const key = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const changed = await this.db.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        { state: string; cleared: boolean }[]
      >`SELECT state, anonymised_at IS NOT NULL AS cleared
        FROM support_conversations WHERE id = ${ticketId}::uuid FOR UPDATE`;
      if (!row || row.cleared) return false;
      const event = await tx.supportTicketEvent.createMany({
        data: [
          {
            conversationId: ticketId,
            type: 'refund',
            actorId: r.decidedById,
            requestKey: key,
            data: { ref, outcome, amountKobo: fromLedgerKobo(r.amountKobo) },
          },
        ],
        skipDuplicates: true,
      });
      if (!event.count) return false;
      const note =
        outcome === 'approved'
          ? `Refund ${ref} of ${amount} was approved by ${who} and paid to the buyer’s wallet.`
          : outcome === 'rejected'
            ? `Refund ${ref} of ${amount} was rejected by ${who}. Tell the buyer what happens next.`
            : `Refund ${ref} of ${amount} was sent back by ${who} for changes.`;
      await tx.supportMessage.create({
        data: {
          conversationId: ticketId,
          sequence: await this.sequence(tx, ticketId),
          kind: 'system',
          internal: true,
          bodyCiphertext: envelope(note),
          requestKey: randomUUID(),
          requestHash: hashPii(note, 'support-request'),
        },
      });
      if (outcome === 'approved')
        await this.record(
          tx,
          ticketId,
          'system',
          `Your refund of ${amount} was approved and is in your GiddyDeal wallet.`,
        );
      if (row.state === 'waiting_buyer' || row.state === 'snoozed') {
        await tx.supportConversation.update({
          where: { id: ticketId },
          data: {
            state: 'open',
            snoozedUntil: null,
            version: { increment: 1 },
          },
        });
        await ticketEvent(tx, ticketId, 'state', null, { to: 'open' });
      }
      await tx.supportConversation.update({
        where: { id: ticketId },
        data: { lastMessageAt: new Date() },
      });
      return true;
    });
    if (changed) await this.signal(ticketId, outcome !== 'approved', 'message');
    return changed;
  }
  /** The red count on Help: unread replies across the buyer's chats. */
  async unread(identity: AuthIdentity) {
    if (staff(identity)) throw new ForbiddenException();
    const [row] = await this.db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM support_conversations c
      JOIN support_messages m ON m.conversation_id = c.id
      WHERE c.buyer_id = ${identity.user.id}::uuid AND c.state <> 'closed'
        AND NOT m.internal
        AND m.kind <> 'buyer'
        AND m.sequence > COALESCE(c.buyer_seen_sequence, -1)`;
    return supportUnreadSchema.parse({ total: row?.n ?? 0 });
  }
  async chatStatus(identity: AuthIdentity, id: string) {
    const row = await this.conversation(this.db, identity, id);
    let queue: { position: number; waitMinutes: number | null } | null = null;
    if (row.state === 'waiting' && row.waitingSince) {
      const [ahead, waits] = await Promise.all([
        this.db.supportConversation.count({
          where: {
            state: 'waiting',
            OR: [
              { waitingSince: { lt: row.waitingSince } },
              { waitingSince: row.waitingSince, id: { lt: row.id } },
            ],
          },
        }),
        this.replyMinutes(),
      ]);
      queue = { position: ahead + 1, waitMinutes: waits };
    }
    const done = row.state === 'solved' || row.state === 'closed';
    return supportChatStatusSchema.parse({
      ticketNo: formatTicketNo(row.ticketNo),
      state: row.state,
      queue,
      closedNote: ['waiting', 'open'].includes(row.state)
        ? supportClosedNote(new Date(), await ticketRules(this.db))
        : null,
      rating: {
        canRate: !staff(identity) && done && row.rating === null,
        stars: row.rating,
      },
    });
  }
  /** The buyer rates a solved conversation, once. */
  async rate(identity: AuthIdentity, id: string, input: unknown) {
    if (staff(identity)) throw new ForbiddenException();
    const parsed = supportRatingInputSchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Choose 1 to 5 stars.',
      );
    const value = parsed.data;
    await this.db.$transaction(async (tx) => {
      const row = await this.conversation(tx, identity, id, true);
      if (row.rating !== null) {
        if (row.rating === value.stars) return;
        throw new ConflictException('You’ve already rated this conversation.');
      }
      if (row.state !== 'solved' && row.state !== 'closed')
        throw new ConflictException(
          'You can rate this conversation once it’s solved.',
        );
      await tx.supportConversation.update({
        where: { id },
        data: {
          rating: value.stars,
          ratingCommentCiphertext: value.comment
            ? envelope(value.comment)
            : null,
          ratedAt: new Date(),
          version: { increment: 1 },
        },
      });
      await ticketEvent(
        tx,
        id,
        'rated',
        identity.user.id,
        { stars: value.stars, comment: !!value.comment },
        value.idempotencyKey,
      );
    });
    await this.signal(id, false, 'ticket');
    return this.chatStatus(identity, id);
  }
  async notifyBuyer(tx: Tx, id: string, heading: string) {
    const solved = heading === 'Your support conversation was resolved';
    // Part 3a: a solved chat asks "How did we do?" in the chat as well.
    if (solved)
      await this.record(
        tx,
        id,
        'assistant',
        'This conversation is solved. How did we do? Choose 1 to 5 stars below; you can add a comment.',
      );
    const last = await tx.supportMessage.findFirst({
      where: { conversationId: id },
      orderBy: { sequence: 'desc' },
      select: { id: true },
    });
    if (last) await this.notify(tx, id, last.id, heading, { rate: solved });
  }
  /**
   * Tell the buyer. A staff reply is emailed only while the buyer is away
   * (no site or app open) and at most once per ticket in ten minutes
   * (part 3a). When the email is skipped, an in-app notice goes to the bell
   * and the phone instead, one unread notice per ticket (2026-12-07), so a
   * buyer on another page still learns that support answered.
   */
  private async notify(
    tx: Tx,
    id: string,
    eventId: string,
    heading: string,
    options: {
      reply?: { agent: string; text: string };
      rate?: boolean;
    } = {},
  ) {
    const row = await tx.supportConversation.findUniqueOrThrow({
      where: { id },
      include: { buyer: { select: { emailCiphertext: true } } },
    });
    // A cleared ticket has nobody left to tell.
    const { buyer, buyerId } = row;
    if (!buyer || !buyerId) return;
    const now = new Date();
    const reference = `support:${id}:${eventId}`;
    const message = {
      heading,
      number: row.number,
      conversationId: id,
      ...(options.reply
        ? {
            agent: options.reply.agent.slice(0, 80),
            excerpt:
              options.reply.text.length > 300
                ? options.reply.text.slice(0, 299) + '…'
                : options.reply.text,
          }
        : {}),
      ...(options.rate ? { rate: true } : {}),
    };
    let email = true;
    if (options.reply) {
      if (
        row.notifiedAt &&
        now.getTime() - row.notifiedAt.getTime() < SUPPORT_EMAIL_BUNDLE_MS
      )
        email = false;
      else
        try {
          email = !(await this.isBuyerOnline(buyerId));
        } catch {
          email = true;
        }
    }
    if (!email) {
      const waiting = await tx.notification.count({
        where: {
          userId: buyerId,
          template: 'support-v1',
          readAt: null,
          reference: { startsWith: `support:${id}:` },
        },
      });
      if (waiting) return;
      await tx.notification.createMany({
        skipDuplicates: true,
        data: [
          {
            userId: buyerId,
            reference,
            channel: 'in_app',
            template: 'support-v1',
            status: 'sent',
            sentAt: now,
            payloadCiphertext: encryptPii(
              JSON.stringify({ message }),
              'notification',
            ),
          },
        ],
      });
      return;
    }
    await tx.supportConversation.update({
      where: { id },
      data: { notifiedAt: now },
    });
    await tx.notification.createMany({
      skipDuplicates: true,
      data: [
        {
          userId: buyerId,
          reference,
          channel: 'email',
          template: 'support-v1',
          payloadCiphertext: encryptPii(
            JSON.stringify({
              emailCiphertext: buyer.emailCiphertext
                ? Buffer.from(buyer.emailCiphertext).toString('base64')
                : null,
              message,
            }),
            'notification',
          ),
        },
      ],
    });
  }
  private async client() {
    if (!this.redis) {
      this.redis = createClient({
        url: process.env.REDIS_URL,
        socket: { connectTimeout: 1000, reconnectStrategy: false },
      });
      this.redis.on('error', () => {});
    }
    if (!this.redis.isOpen) await this.redis.connect();
    return this.redis;
  }
  /**
   * Whether the buyer has the site or app open: a live socket lease in the
   * realtime server's presence (buyer ids are stored hashed there).
   */
  private async isBuyerOnline(buyerId: string) {
    if (this.buyerOnline) return this.buyerOnline(buyerId);
    if (!process.env.REDIS_URL) return false;
    const redis = await this.client();
    const p =
      liveMonitorPrefix(process.env.BID_NAMESPACE || BID_STREAM_NAMESPACE) +
      'presence:';
    const ids = await redis.zRangeByScore(p + 'leases', Date.now() + 1, '+inf');
    if (!ids.length) return false;
    const mine = createHash('sha256')
      .update(LIVE_BIDDER_HASH_DOMAIN + buyerId)
      .digest('hex');
    return (await redis.hmGet(p + 'buyers', ids.slice(0, 5000))).includes(mine);
  }
  private async publish(channel: string, payload: unknown) {
    if (!process.env.REDIS_URL) return;
    try {
      const redis = await this.client();
      await redis.publish(
        `${process.env.BID_NAMESPACE || BID_STREAM_NAMESPACE}${channel}`,
        JSON.stringify(payload),
      );
    } catch {
      /* Durable reads reconcile missed signals; never fail a committed change. */
    }
  }
  /** Tell sockets a conversation changed. `message`: new messages to fetch. */
  async signal(
    id: string,
    staffOnly: boolean,
    type: SupportChangeType = 'ticket',
  ) {
    if (!process.env.REDIS_URL) return;
    try {
      const row = await this.db.supportConversation.findUniqueOrThrow({
        where: { id },
        select: { buyerId: true },
      });
      await this.publish('support-updates', {
        conversationId: id,
        buyerId: row.buyerId,
        staffOnly,
        type,
      });
    } catch {
      /* As above. */
    }
  }
  async onModuleDestroy() {
    if (this.redis?.isOpen) this.redis.destroy();
  }
}
