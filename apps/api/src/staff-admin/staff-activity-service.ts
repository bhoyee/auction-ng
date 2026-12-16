import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createClient } from 'redis';
import { z } from 'zod';
import {
  BID_STREAM_NAMESPACE,
  formatNaira,
  formatTicketNo,
  formatPayoutRef,
  formatRefundRef,
  RISK_RULE_INFO,
  RISK_RULE_KEYS,
  staffPermissionsFor,
  staffNotificationPermissions,
  staffNotificationHref,
  staffInboxQuerySchema,
  staffInboxPageSchema,
  staffInboxReadSchema,
  type StaffPermission,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import type { LedgerService } from '../ledger/ledger-service';
import type { Prisma } from '../generated/prisma/client';
import { staffAccess } from '../auth/staff-access';
import {
  queueSaleAlert,
  queueSystemAlert,
} from '../alerts/admin-alert-service';
import { encryptPii, decryptPii, hashPii } from '../security/pii';
import {
  diskMessage,
  readServerDisk,
  type ReadDisk,
} from '../alerts/disk-check';
import { backupMessage, backupProblemOf } from '../engineering/backup-check';
type Tx = Prisma.TransactionClient;
export const staffNoticeMessageSchema = z
  .object({
    title: z.string().max(200),
    description: z.string().max(300),
    href: z.string().startsWith('/?section=').max(300),
  })
  .strict();
export const staffEmailMode = () =>
  process.env.AUTH_MODE === 'smtp'
    ? 'smtp'
    : process.env.AUTH_MODE === 'local'
      ? 'preview'
      : 'off';
const noticePayloadSchema = z
  .object({
    emailCiphertext: z.string().nullable(),
    message: staffNoticeMessageSchema,
    deliveryMode: z.enum(['smtp', 'preview', 'off']).optional(),
  })
  .strict();
const cursorSchema = z
  .object({ at: z.iso.datetime(), id: z.uuid(), scope: z.string() })
  .strict();
export class StaffActivityService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly readDisk: ReadDisk = readServerDisk,
  ) {}
  private async access(tx: Tx, who: AuthIdentity) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(715,1)`;
    const a = await staffAccess(tx, who.user.id);
    if (!a.permissions.length) throw new ForbiddenException();
    return { ...a, permissions: staffNotificationPermissions(a.permissions) };
  }
  async inbox(who: AuthIdentity, input: unknown) {
    const v = staffInboxQuerySchema.parse(input);
    return this.ledger.db.$transaction(async (tx) => {
      const a = await this.access(tx, who),
        scope = hashPii(
          who.user.id + ':' + a.permissions.slice().sort().join(','),
          'staff-inbox',
        );
      let anchor: z.infer<typeof cursorSchema> | undefined;
      if (v.cursor) {
        try {
          anchor = cursorSchema.parse(
            JSON.parse(Buffer.from(v.cursor, 'base64url').toString()),
          );
          if (anchor.scope !== scope) throw Error();
        } catch {
          throw new BadRequestException('Reload your notification list.');
        }
      }
      const where: Prisma.NotificationWhereInput = {
        userId: who.user.id,
        template: 'staff-activity-v1',
        staffPermission: { in: a.permissions },
      };
      const [rows, unreadCount] = await Promise.all([
        tx.notification.findMany({
          where: {
            ...where,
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
          take: v.limit + 1,
        }),
        tx.notification.count({ where: { ...where, readAt: null } }),
      ]);
      const items = rows.slice(0, v.limit).map((r) => {
        const payload = noticePayloadSchema.parse(
          JSON.parse(
            decryptPii(Buffer.from(r.payloadCiphertext), 'notification'),
          ),
        );
        return {
          ...payload.message,
          href: staffNotificationHref(
            payload.message.href,
            r.staffPermission,
            a.permissions,
          ),
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          readAt: r.readAt?.toISOString() ?? null,
          emailStatus: r.status,
          emailMode: payload.deliveryMode ?? staffEmailMode(),
          inApp: r.channel === 'in_app',
        };
      });
      const last = rows.slice(0, v.limit).at(-1);
      return staffInboxPageSchema.parse({
        items,
        unreadCount,
        serverTime: new Date().toISOString(),
        emailMode: staffEmailMode(),
        nextCursor:
          rows.length > v.limit && last
            ? Buffer.from(
                JSON.stringify({
                  at: last.createdAt.toISOString(),
                  id: last.id,
                  scope,
                }),
              ).toString('base64url')
            : null,
      });
    });
  }
  async read(who: AuthIdentity, input: unknown) {
    const v = staffInboxReadSchema.parse(input);
    return this.ledger.db.$transaction(async (tx) => {
      const a = await this.access(tx, who);
      const result = await tx.notification.updateMany({
        where: {
          id: { in: v.ids },
          userId: who.user.id,
          template: 'staff-activity-v1',
          staffPermission: { in: a.permissions },
          readAt: null,
        },
        data: { readAt: new Date() },
      });
      if (result.count)
        await tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: 'staff.notifications_read',
            entityType: 'notifications',
            entityId: who.user.id,
            afterCiphertext: encryptPii(
              JSON.stringify({ updated: result.count }),
              'audit',
            ),
          },
        });
      return { updated: result.count };
    });
  }
  private async describe(
    tx: Tx,
    kind: string,
    id: string,
  ): Promise<
    | {
        permission: StaffPermission;
        message: z.infer<typeof staffNoticeMessageSchema>;
      }
    | undefined
  > {
    // Refunds and payouts (2026-12-04): links open the item in the queue.
    const queueHref = (ref: string) =>
      '/?section=finance&tab=withdrawals&ref=' + encodeURIComponent(ref);
    if (kind === 'withdrawal.review') {
      const r = await tx.withdrawal.findUnique({
        where: { id },
        select: {
          number: true,
          status: true,
          amountKobo: true,
          user: { select: { name: true } },
        },
      });
      if (!r || r.status !== 'review') return;
      const ref = formatPayoutRef(Number(r.number));
      return {
        permission: 'withdrawals.manage',
        message: {
          title: 'Withdrawal awaiting approval',
          description: (
            ref +
            ': ' +
            r.user.name +
            ' wants to withdraw ' +
            formatNaira(Number(r.amountKobo)) +
            '. It needs a review before it can be sent.'
          ).slice(0, 300),
          href: queueHref(ref),
        },
      };
    }
    if (kind === 'refund.review') {
      const r = await tx.refundRequest.findUnique({
        where: { id },
        select: {
          number: true,
          status: true,
          amountKobo: true,
          requestedBy: { select: { name: true } },
          invoice: { select: { number: true } },
        },
      });
      if (!r || r.status !== 'requested') return;
      const ref = formatRefundRef(Number(r.number));
      return {
        permission: 'refunds.manage',
        message: {
          title: 'Refund waiting for approval',
          description: (
            ref +
            ': ' +
            r.requestedBy.name +
            ' asked to refund ' +
            formatNaira(Number(r.amountKobo)) +
            ' on ' +
            r.invoice.number +
            '.'
          ).slice(0, 300),
          href: queueHref(ref),
        },
      };
    }
    if (kind === 'withdrawal.failed') {
      const r = await tx.withdrawal.findUnique({
        where: { id },
        select: {
          number: true,
          status: true,
          amountKobo: true,
          failureReason: true,
          user: { select: { name: true } },
        },
      });
      if (!r || (r.status !== 'failed' && r.status !== 'reversed')) return;
      const ref = formatPayoutRef(Number(r.number));
      return {
        permission: 'withdrawals.manage',
        message: {
          title: 'Payout failed',
          description: (
            ref +
            ': ' +
            formatNaira(Number(r.amountKobo)) +
            ' to ' +
            r.user.name +
            ' failed' +
            (r.failureReason ? ' (' + r.failureReason + ')' : '') +
            '. The money is back in their wallet; you can retry it.'
          ).slice(0, 300),
          href: queueHref(ref),
        },
      };
    }
    if (kind === 'payouts.low_balance') {
      const waiting = await tx.withdrawal.aggregate({
        where: { status: 'queued', processingIssue: 'low_balance' },
        _count: true,
        _sum: { amountKobo: true, feeKobo: true },
      });
      if (!waiting._count) return;
      return {
        permission: 'withdrawals.manage',
        message: {
          title: 'Paystack balance too low for payouts',
          description: (
            waiting._count +
            (waiting._count === 1
              ? ' approved payout is'
              : ' approved payouts are') +
            ' waiting (' +
            formatNaira(
              Number(
                (waiting._sum.amountKobo ?? 0n) + (waiting._sum.feeKobo ?? 0n),
              ),
            ) +
            '). Top up the Paystack balance; they send by themselves when it covers them.'
          ).slice(0, 300),
          href: '/?section=finance&tab=withdrawals&view=to_pay',
        },
      };
    }
    // Bid engine health (2026-11-28): every admin is told by email, in the
    // dashboard and on WhatsApp when bidding stays paused or resumes itself.
    if (kind === 'bidding.paused')
      return {
        permission: 'staff.manage',
        message: {
          title: 'Bidding is paused',
          description:
            'The bid engine could not confirm its saved data after a restart, so bidding stays paused to protect buyers’ money. A technical review is needed before bidding can restart.',
          href: '/?section=auctions',
        },
      };
    if (kind === 'bidding.resumed')
      return {
        permission: 'staff.manage',
        message: {
          title: 'Bidding resumed automatically',
          description:
            'The bid engine restarted, checked its saved data against the database and resumed bidding. No action is needed.',
          href: '/?section=auctions',
        },
      };
    // Expenses (2026-12-02): approvers hear when a large expense waits.
    if (kind === 'expense.review') {
      const e = await tx.expense.findUnique({
        where: { id },
        select: {
          status: true,
          amountKobo: true,
          vendor: true,
          category: { select: { name: true } },
          recordedBy: { select: { name: true } },
        },
      });
      if (!e || e.status !== 'pending') return;
      return {
        permission: 'expenses.approve',
        message: {
          title: 'Expense waiting for approval',
          description: (
            e.recordedBy.name +
            ' recorded ' +
            formatNaira(Number(e.amountKobo)) +
            ' for ' +
            e.category.name +
            ' (' +
            e.vendor +
            ').'
          ).slice(0, 300),
          href: '/?section=finance&tab=expenses&expense=' + id,
        },
      };
    }
    // Paystack reconciliation (2026-12-03): once per day that doesn't match,
    // with the count as it is when the notice goes out.
    if (kind === 'reconciliation.exceptions') {
      const d = await tx.reconciliationDay.findUnique({
        where: { id },
        select: {
          day: true,
          status: true,
          openExceptions: true,
          openKobo: true,
        },
      });
      if (!d || d.status !== 'open' || !d.openExceptions) return;
      const day = d.day.toISOString().slice(0, 10);
      return {
        permission: 'reconciliation.manage',
        message: {
          title: 'Paystack payments don’t match',
          description: (
            `${d.openExceptions} ${d.openExceptions === 1 ? 'item' : 'items'} (${formatNaira(Number(d.openKobo))}) on ` +
            new Date(day + 'T12:00:00.000Z').toLocaleDateString('en-NG', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              timeZone: 'Africa/Lagos',
            }) +
            ' need checking in Reconciliation.'
          ).slice(0, 300),
          href: '/?section=finance&tab=reconciliation&day=' + day,
        },
      };
    }
    // Reconciliation redesign (2026-12-05): a day that couldn't be checked
    // after three tries, unless a later check has passed since.
    if (kind === 'reconciliation.failed') {
      const d = await tx.reconciliationDay.findUnique({
        where: { id },
        select: { day: true, status: true, failedAt: true, checkedAt: true },
      });
      if (
        !d?.failedAt ||
        d.status === 'closed' ||
        (d.checkedAt && d.checkedAt > d.failedAt)
      )
        return;
      const day = d.day.toISOString().slice(0, 10);
      return {
        permission: 'finance.read',
        message: {
          title: 'Couldn’t check Paystack payments',
          description: (
            'Paystack couldn’t be reached after three tries for ' +
            new Date(day + 'T12:00:00.000Z').toLocaleDateString('en-NG', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              timeZone: 'Africa/Lagos',
            }) +
            '. It keeps trying; you can also press Run again in Reconciliation.'
          ).slice(0, 300),
          href: '/?section=finance&tab=reconciliation&day=' + day,
        },
      };
    }
    // Monday's summary of the week before (Monday to Sunday, Lagos).
    if (kind === 'reconciliation.weekly') {
      const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
      const from = new Date(
        Date.parse(today + 'T00:00:00.000Z') - 7 * 86_400_000,
      );
      const to = new Date(Date.parse(today + 'T00:00:00.000Z'));
      const [week, open] = await Promise.all([
        tx.reconciliationDay.groupBy({
          by: ['status'],
          where: { day: { gte: from, lt: to } },
          _count: true,
        }),
        tx.reconciliationDay.aggregate({
          where: { status: { not: 'closed' } },
          _sum: { openKobo: true },
        }),
      ]);
      const closed = week.find((w) => w.status === 'closed')?._count ?? 0;
      return {
        permission: 'finance.read',
        message: {
          title: 'Reconciliation: last week',
          description: (
            `${closed} of 7 days closed, ${7 - closed} still open. ` +
            `${formatNaira(Number(open._sum.openKobo ?? 0n))} still to reconcile.`
          ).slice(0, 300),
          href: '/?section=finance&tab=reconciliation',
        },
      };
    }
    // Ledger integrity (2026-12-03): admins and finance hear when an hourly
    // check fails, at most once a Lagos day (the event's source key).
    if (kind === 'ledger.integrity') {
      const run = await tx.ledgerIntegrityRun.findUnique({
        where: { id },
        select: { ok: true, checks: true },
      });
      if (!run || run.ok) return;
      const failed = Array.isArray(run.checks)
        ? run.checks.flatMap((c) =>
            c &&
            typeof c === 'object' &&
            'ok' in c &&
            c.ok === false &&
            'title' in c
              ? [String(c.title)]
              : [],
          )
        : [];
      return {
        permission: 'finance.read',
        message: {
          title: 'Ledger check failed',
          description: (
            (failed.length ? failed.join('; ') + '. ' : '') +
            'Open Wallets and ledger to see which wallets or entries need checking.'
          ).slice(0, 300),
          href: '/?section=finance&tab=ledger#integrity',
        },
      };
    }
    // Server disk (2026-12-02): every admin, with the disk as it is now.
    if (kind === 'system.disk')
      return {
        permission: 'staff.manage',
        message: diskMessage(await this.readDisk()),
      };
    // Database backups (2026-12-15): whoever can open Engineering.
    if (kind === 'system.backup') {
      const problem = backupProblemOf(id);
      return problem
        ? { permission: 'system.view', message: backupMessage(problem) }
        : undefined;
    }
    // Session risk (2026-12-16): a staff sign-in was ended automatically.
    if (kind === 'security.session') {
      const event = await tx.sessionRiskEvent.findUnique({
        where: { id },
        select: { user: { select: { name: true } } },
      });
      if (!event) return;
      return {
        permission: 'staff.manage',
        message: {
          title: 'A staff sign-in was ended to protect the account',
          description: `${event.user.name.slice(0, 80)}: several unusual things happened in one sign-in within an hour. Ask them if it was them. If not, reset their password.`,
          href: '/?section=staff',
        },
      };
    }
    // Fraud and risk (2026-11-30): every admin hears about a high-risk flag
    // straight away, with what the system already did about it.
    if (kind === 'risk.flag') {
      const f = await tx.riskFlag.findUnique({
        where: { id },
        select: {
          ruleKey: true,
          autoAction: true,
          status: true,
          user: { select: { name: true } },
        },
      });
      if (!f || f.status !== 'open') return;
      const rule = RISK_RULE_KEYS.find((k) => k === f.ruleKey);
      return {
        permission: 'staff.manage',
        message: {
          title:
            'High-risk flag: ' +
            (rule ? RISK_RULE_INFO[rule].label : f.ruleKey),
          description:
            f.user.name +
            (f.autoAction === 'held'
              ? '. Their withdrawal is on hold until someone reviews it.'
              : f.autoAction === 'suspended'
                ? '. The account was suspended automatically.'
                : '. No automatic action was taken.') +
            ' Review it in Fraud and risk.',
          href: '/?section=fraud&flag=' + id,
        },
      };
    }
    // Email a group (2026-12-01): admins who can approve hear when a large
    // group email is waiting for them.
    if (kind === 'email-group.review') {
      const c = await tx.emailCampaign.findUnique({
        where: { id },
        select: {
          subject: true,
          status: true,
          recipientCount: true,
          createdBy: { select: { name: true } },
        },
      });
      if (!c || c.status !== 'waiting_approval') return;
      return {
        permission: 'buyers.email_approve',
        message: {
          title: 'Group email waiting for approval',
          description: (
            c.createdBy.name +
            ' wants to email ' +
            (c.recipientCount ?? 0).toLocaleString('en-NG') +
            ' buyers: “' +
            c.subject +
            '”.'
          ).slice(0, 300),
          href: '/?section=buyers&group=' + id,
        },
      };
    }
    if (kind === 'sale.completed') {
      const r = await tx.invoice.findUnique({
        where: { id },
        select: {
          number: true,
          status: true,
          purchase: { select: { id: true } },
        },
      });
      if (!r || r.status !== 'paid') return;
      return {
        permission: 'auctions.manage',
        message: {
          title: r.purchase
            ? 'Buy Now purchase completed'
            : 'Auction won and paid',
          description:
            'Order ' + r.number + ' is ready for the collection workflow.',
          href: '/?section=auctions',
        },
      };
    }
    // A ticket missed its reply time (tickets, 2026-12-05): team leads hear
    // once per clock; admins hold support.lead too.
    if (kind === 'support.sla') {
      const t = await tx.supportConversation.findUnique({
        where: { id },
        select: {
          ticketNo: true,
          state: true,
          priority: true,
          assignee: { select: { name: true } },
        },
      });
      if (
        !t ||
        ['solved', 'closed', 'waiting_buyer', 'snoozed'].includes(t.state)
      )
        return;
      return {
        permission: 'support.lead',
        message: {
          title: `Ticket ${formatTicketNo(t.ticketNo)} is past its reply time`,
          description: (
            (t.assignee
              ? `Assigned to ${t.assignee.name}. `
              : 'Nobody has taken it yet. ') + `Priority: ${t.priority}.`
          ).slice(0, 300),
          href: '/?section=support&conversation=' + id,
        },
      };
    }
    const r = await tx.supportConversation.findUnique({
      where: { id },
      select: {
        number: true,
        status: true,
        mode: true,
        bidCancellationFeeConsentAt: true,
      },
    });
    if (!r || r.status === 'resolved' || r.mode !== 'human') return;
    if (kind === 'support.open' && r.bidCancellationFeeConsentAt) return;
    const review = kind === 'bid-cancellation.review';
    return {
      permission: review ? 'bids.cancel' : 'support.manage',
      message: {
        title: review
          ? 'Bid cancellation awaiting review'
          : kind === 'support.reply'
            ? 'New buyer support message'
            : 'Buyer requested support',
        description: 'Conversation ' + r.number + ' needs your attention.',
        href: '/?section=support&conversation=' + id,
      },
    };
  }
  /** Bounded durable fan-out: source transactions never depend on email or Redis availability. */
  async flush() {
    const signals = await this.ledger.db.$transaction(
      async (tx) => {
        const pending = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM staff_activity_events WHERE processed_at IS NULL ORDER BY CASE WHEN kind='workspace.changed' THEN 1 ELSE 0 END,created_at,id LIMIT 20 FOR UPDATE SKIP LOCKED`;
        const changed = new Set<string>();
        let workspace = false;
        for (const { id } of pending) {
          const event = await tx.staffActivityEvent.findUniqueOrThrow({
            where: { id },
          });
          if (event.kind === 'workspace.changed') {
            workspace = true;
            await tx.staffActivityEvent.update({
              where: { id },
              data: { processedAt: new Date() },
            });
            continue;
          }
          const description = await this.describe(
            tx,
            event.kind,
            event.entityId,
          );
          if (!description) {
            await tx.staffActivityEvent.update({
              where: { id },
              data: { processedAt: new Date() },
            });
            continue;
          }
          // Admin WhatsApp alert for every paid sale (owner, 2026-11-21);
          // queued once per event, sent later by the notification job.
          if (event.kind === 'sale.completed' && !event.recipientCursor)
            await queueSaleAlert(tx, event.id, event.entityId, event.createdAt);
          if (
            (event.kind === 'bidding.paused' ||
              event.kind === 'bidding.resumed') &&
            !event.recipientCursor
          )
            await queueSystemAlert(
              tx,
              event.id,
              event.kind === 'bidding.paused' ? 'paused' : 'resumed',
              event.createdAt,
            );
          const recipients = await tx.user.findMany({
            where: {
              role: {
                in: [
                  'admin',
                  'manager',
                  'intake',
                  'warehouse',
                  'finance',
                  'support',
                ],
              },
              status: 'active',
              archivedAt: null,
              createdAt: { lte: event.createdAt },
              staffCredential: { isNot: null },
              ...(event.recipientCursor
                ? { id: { gt: event.recipientCursor } }
                : {}),
            },
            include: { staffMembership: { include: { role: true } } },
            orderBy: { id: 'asc' },
            take: 50,
          });
          for (const user of recipients) {
            const role = user.staffMembership?.role,
              permissions = staffPermissionsFor(
                user.role,
                role ? (role.archivedAt ? [] : role.permissions) : undefined,
              );
            if (
              !staffNotificationPermissions(permissions).includes(
                description.permission,
              )
            )
              continue;
            await tx.notification.upsert({
              where: { reference: 'staff:' + event.id + ':' + user.id },
              update: {},
              create: {
                reference: 'staff:' + event.id + ':' + user.id,
                userId: user.id,
                channel: 'email',
                template: 'staff-activity-v1',
                staffPermission: description.permission,
                payloadCiphertext: encryptPii(
                  JSON.stringify({
                    emailCiphertext: user.emailCiphertext
                      ? Buffer.from(user.emailCiphertext).toString('base64')
                      : null,
                    message:
                      event.kind === 'sale.completed' &&
                      permissions.includes('pickup.manage')
                        ? { ...description.message, href: '/?section=pickup' }
                        : description.message,
                    deliveryMode: staffEmailMode(),
                  }),
                  'notification',
                ),
              },
            });
            changed.add(user.id);
          }
          await tx.staffActivityEvent.update({
            where: { id },
            data: {
              recipientCursor: recipients.at(-1)?.id ?? event.recipientCursor,
              ...(recipients.length < 50 ? { processedAt: new Date() } : {}),
            },
          });
        }
        return { users: [...changed], workspace };
      },
      { timeout: 30000 },
    );
    if (!process.env.REDIS_URL || (!signals.users.length && !signals.workspace))
      return;
    const redis = createClient({
      url: process.env.REDIS_URL,
      socket: { connectTimeout: 1000, reconnectStrategy: false },
    });
    redis.on('error', () => {});
    try {
      await redis.connect();
      for (const userId of signals.users)
        await redis.publish(
          (process.env.BID_NAMESPACE || BID_STREAM_NAMESPACE) + 'staff-updates',
          JSON.stringify({ userId }),
        );
      if (signals.workspace)
        await redis.publish(
          (process.env.BID_NAMESPACE || BID_STREAM_NAMESPACE) + 'staff-updates',
          JSON.stringify({ userId: null }),
        );
    } catch {
      /* Confirmed inbox rows are reconciled by silent polling. */
    } finally {
      if (redis.isOpen) redis.destroy();
    }
  }
}
