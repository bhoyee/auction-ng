import { Prisma } from '../generated/prisma/client';
import type { ImageStore } from '../catalogue/image-store';
import type { LedgerService } from '../ledger/ledger-service';
import { encryptPii } from '../security/pii';

// Support part 4 (owner brief §9, "Numbers only", 2026-12-07): chats are
// cleared 2 years after they close. Message text, files, the subject, the
// rating comment, email payloads and the saved text in the audit log are
// removed and the buyer is unlinked. The ticket number, dates, category,
// priority, state and stars stay, so the support figures stay right.

type Tx = Prisma.TransactionClient;
export const SUPPORT_CLEARED_MESSAGE =
  'This conversation was deleted 2 years after it closed.';
export const SUPPORT_CLEARED_SUBJECT = 'Deleted after 2 years';
const DAY_MS = 86_400_000;
const BATCH = 50;
const EVERY_MS = 3_600_000;
const FILES_EVENT = 'retention_files';
// A ticket still tied to an unfinished bid cancellation or an open refund
// request keeps its chat until that work is done: staff may need it.
const UNFINISHED_MONEY = Prisma.sql`NOT EXISTS (
    SELECT 1 FROM bid_cancellation_approvals a
    WHERE a.conversation_id = c.id AND a.status IN ('pending', 'committed'))
  AND NOT EXISTS (
    SELECT 1 FROM refund_requests r
    WHERE r.ticket_id = c.id AND r.status IN ('requested', 'sent_back'))`;

/** Days to keep a closed chat: at least a year, 2 years by default. */
export function supportRetentionDays(
  value = process.env.SUPPORT_RETENTION_DAYS,
) {
  const days = Number(value ?? 730);
  return Number.isSafeInteger(days) && days >= 365 ? days : 730;
}
export function supportRetentionEnabled(
  value = process.env.SUPPORT_RETENTION_ENABLED,
) {
  return value?.trim().toLowerCase() !== 'false';
}

const KEY = /^[A-Za-z0-9_]{1,40}$/;
const CODE = /^[a-z0-9_:.-]{1,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Keeps only values that can't hold what someone wrote: numbers, true/false,
 * dates, ids and short codes (states, flow names). Notes and other free text
 * go. The assistant figures read `flow` and `outcome`, which are codes.
 */
export function scrubSupportEventData(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!KEY.test(key)) continue;
    if (
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      value === null ||
      (typeof value === 'string' &&
        (CODE.test(value) || ISO.test(value) || UUID.test(value)))
    )
      kept[key] = value;
  }
  return kept;
}

export type SupportRetentionResult = {
  cleared: number;
  files: number;
  filesPending: number;
};

export class SupportRetentionService {
  private lastRun = 0;
  constructor(
    private readonly ledger: LedgerService,
    private readonly files?: ImageStore,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private get db() {
    return this.ledger.db;
  }

  /**
   * Clears up to 50 chats closed more than the retention period ago, oldest
   * first, one transaction each. Runs at most hourly unless forced; safe to
   * run twice or from two servers at once.
   */
  async run(force = false): Promise<SupportRetentionResult | null> {
    if (!supportRetentionEnabled()) return null;
    const nowMs = this.now().getTime();
    if (!force && nowMs - this.lastRun < EVERY_MS) return null;
    this.lastRun = nowMs;
    const cutoff = new Date(nowMs - supportRetentionDays() * DAY_MS);
    const due = await this.db.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM support_conversations c
      WHERE c.anonymised_at IS NULL AND c.closed_at <= ${cutoff}
        AND ${UNFINISHED_MONEY}
      ORDER BY c.closed_at, c.id
      LIMIT ${BATCH}`;
    let cleared = 0;
    for (const { id } of due)
      if (await this.db.$transaction((tx) => this.clear(tx, id, cutoff)))
        cleared++;
    const files = await this.deleteFiles();
    if (cleared || files.deleted)
      await this.db.auditLog.create({
        data: {
          actorId: null,
          action: 'support.retention',
          entityType: 'support_conversation',
          entityId: 'retention',
          afterCiphertext: encryptPii(
            JSON.stringify({
              cleared,
              files: files.deleted,
              days: supportRetentionDays(),
            }),
            'audit',
          ),
        },
      });
    return { cleared, files: files.deleted, filesPending: files.pending };
  }

  private async clear(tx: Tx, id: string, cutoff: Date) {
    // Lock and check again: another server may have just done it.
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM support_conversations c
      WHERE c.id = ${id}::uuid AND c.anonymised_at IS NULL
        AND c.closed_at <= ${cutoff} AND ${UNFINISHED_MONEY}
      FOR UPDATE OF c SKIP LOCKED`;
    if (!row) return false;
    const blank = encryptPii('', 'support-text');
    const messages = await tx.supportMessage.findMany({
      where: { conversationId: id },
      select: { id: true },
    });
    const messageIds = messages.map((m) => m.id);
    const attachments = await tx.supportAttachment.findMany({
      where: { messageId: { in: messageIds } },
      select: { id: true, objectKey: true },
    });
    const keys = attachments.flatMap((a) => (a.objectKey ? [a.objectKey] : []));
    if (attachments.length)
      await tx.supportAttachment.deleteMany({
        where: { id: { in: attachments.map((a) => a.id) } },
      });
    await tx.supportMessage.updateMany({
      where: { conversationId: id },
      data: { bodyCiphertext: blank, cards: [], actions: [] },
    });
    // Saved text of staff edits and deletes; who did what, and when, stays.
    if (messageIds.length)
      await tx.auditLog.updateMany({
        where: { entityType: 'support_message', entityId: { in: messageIds } },
        data: { beforeCiphertext: null, afterCiphertext: null },
      });
    // Reply emails: the stored payload holds the buyer's address and an
    // excerpt of the reply.
    await tx.notification.updateMany({
      where: { reference: { startsWith: `support:${id}:` } },
      data: { payloadCiphertext: encryptPii('{}', 'notification') },
    });
    const events = await tx.supportTicketEvent.findMany({
      where: { conversationId: id },
      select: { id: true, data: true },
    });
    for (const event of events) {
      const data = scrubSupportEventData(event.data);
      if (JSON.stringify(data) !== JSON.stringify(event.data))
        await tx.supportTicketEvent.update({
          where: { id: event.id },
          data: { data: data as Prisma.InputJsonObject },
        });
    }
    // Private files go after the commit; this list lets a failed delete
    // be tried again on the next run.
    if (keys.length)
      await tx.supportTicketEvent.create({
        data: {
          conversationId: id,
          type: FILES_EVENT,
          data: { pending: keys },
        },
      });
    await tx.supportConversation.update({
      where: { id },
      data: {
        anonymisedAt: this.now(),
        buyerId: null,
        createdById: null,
        subjectCiphertext: encryptPii(SUPPORT_CLEARED_SUBJECT, 'support-text'),
        referenceCiphertext: blank,
        ratingCommentCiphertext: null,
        assistantState: {},
        tags: [],
      },
    });
    return true;
  }

  /** Private files of cleared chats; failures stay listed for next time. */
  private async deleteFiles() {
    const lists = await this.db.supportTicketEvent.findMany({
      where: { type: FILES_EVENT },
      select: { id: true, data: true },
      take: 200,
    });
    let deleted = 0,
      pending = 0;
    for (const list of lists) {
      const keys = pendingKeys(list.data);
      const left: string[] = [];
      for (const key of keys) {
        try {
          if (!this.files?.deletePrivate) throw Error('No file store.');
          await this.files.deletePrivate(key);
          deleted++;
        } catch {
          left.push(key);
        }
      }
      pending += left.length;
      if (left.length === keys.length && keys.length) continue;
      await this.db.supportTicketEvent.update({
        where: { id: list.id },
        data: {
          type: left.length ? FILES_EVENT : 'retention_done',
          data: left.length ? { pending: left } : { files: keys.length },
        },
      });
    }
    return { deleted, pending };
  }
}

function pendingKeys(data: unknown) {
  if (!data || typeof data !== 'object' || !('pending' in data)) return [];
  const list = (data as { pending: unknown }).pending;
  return Array.isArray(list)
    ? list.filter(
        (k): k is string =>
          typeof k === 'string' && /^support\/[\w/-]+$/.test(k),
      )
    : [];
}
