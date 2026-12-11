import { createHash } from 'node:crypto';
import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EXPENSE_RECEIPT_MAX_BYTES,
  formatNaira,
  fromLedgerKobo,
  lagosDay,
  lagosDayRange,
  ledgerNumber,
  RECONCILIATION_FAILURE_ALERT,
  RECONCILIATION_MAX_DAYS_BACK,
  RECONCILIATION_RECHECK_DAYS,
  reconciliationApplySchema,
  reconciliationCheckSchema,
  reconciliationCloseSchema,
  reconciliationCorrectSchema,
  reconciliationDayDetailSchema,
  reconciliationDayQuerySchema,
  reconciliationDaySchema,
  reconciliationDaysPageSchema,
  reconciliationDaysQuerySchema,
  reconciliationExplainSchema,
  reconciliationItemSchema,
  reconciliationMonthParamSchema,
  reconciliationMonthSchema,
  reconciliationRefundSchema,
  reconciliationReopenSchema,
  shiftLagosDay,
  sniffExpenseReceipt,
  type ReconciliationKind,
  type ReconciliationRefundStatus,
  type ReconciliationSource,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import type {
  ReconciliationDay,
  ReconciliationException,
} from '../generated/prisma/client';
import { InsufficientFundsError } from '../ledger/ledger-errors';
import type { LedgerService } from '../ledger/ledger-service';
import {
  blocked,
  LotSetupBase,
  parseInput,
  type Tx,
} from '../lot-setup/lot-setup-base';
import type {
  PaymentProvider,
  ProviderRefund,
} from '../payments/payment-provider';
import type { PaymentService } from '../payments/payment-service';
import { decryptPii, encryptPii } from '../security/pii';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import type { SupportService } from '../support/support-service';
import type { WithdrawalService } from '../withdrawals/withdrawal-service';
import { exceptionAdvice, paystackUrl } from './advice';
import { collectReference, collectWindow, topupKey } from './collect';
import {
  exceptionFix,
  exceptionKobo,
  matchDay,
  matchReference,
  type MatchException,
  type PaystackSide,
} from './match';

// Daily Paystack reconciliation (Finance part 4, owner 2026-12-03; redesign
// to the owner's mockup admin-recon.png, 2026-12-05).
// Viewing needs finance.read; fixing and closing need reconciliation.manage;
// a correction to a wallet is posted by an admin alone (owner, 2026-12-05);
// reopening a closed day is for admins only. Money only ever moves through
// the ledger service, the webhook's credit-once path, the withdrawal flow or
// a Paystack refund: nothing here writes ledger rows itself.

const asDate = (day: string) => new Date(day + 'T00:00:00.000Z');
const dayText = (d: Date) => d.toISOString().slice(0, 10);
/** "Fri 4 Dec 2026", for messages. */
const onLongDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(day + 'T00:00:00Z'));
const json = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
const naira = (kobo: bigint) => formatNaira(fromLedgerKobo(kobo));
const shortDay = (day: string) =>
  new Date(day + 'T12:00:00.000Z').toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Africa/Lagos',
  });
/** A stable UUID for something that must happen once per exception. */
const onceKey = (purpose: string, id: string) => {
  const h = createHash('sha256')
    .update(purpose + ':' + id)
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const REFUND_OPEN = ['requesting', 'pending', 'processing', 'needs_attention'];
const refundState = (status: string): ReconciliationRefundStatus =>
  (
    ['pending', 'processing', 'needs_attention', 'processed', 'failed'] as const
  ).find((s) => s === status) ?? 'pending';

export type ReconciliationDeps = {
  ledger?: Pick<LedgerService, 'correctionInTransaction'>;
  withdrawals?: Pick<WithdrawalService, 'process'>;
  support?: Pick<SupportService, 'create'>;
};

export class ReconciliationService extends LotSetupBase {
  constructor(
    staff: StaffAdminService,
    private readonly payments: Pick<PaymentService, 'applyProviderPayment'>,
    private readonly provider?: PaymentProvider,
    private readonly deps: ReconciliationDeps = {},
  ) {
    super(staff);
  }

  private enabled() {
    if (!this.provider)
      throw new ServiceUnavailableException(
        'Paystack isn’t set up, so payments can’t be checked.',
      );
    return this.provider;
  }

  /** Locks a day's row, creating it the first time the day is checked. */
  private async lockDay(tx: Tx, day: string) {
    await tx.reconciliationDay.createMany({
      data: [{ day: asDate(day) }],
      skipDuplicates: true,
    });
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM reconciliation_days WHERE day = ${day}::date FOR UPDATE`;
    if (!row) throw new NotFoundException();
    return tx.reconciliationDay.findUniqueOrThrow({ where: { id: row.id } });
  }

  /** Recounts what is still open and stores it on the day. */
  private async recount(tx: Tx, day: ReconciliationDay, extra = {}) {
    const open = await tx.reconciliationException.findMany({
      where: { day: day.day, status: 'open' },
      select: { paystackKobo: true, oursKobo: true, kind: true },
    });
    const openKobo = open.reduce((sum, e) => sum + exceptionKobo(e), 0n);
    return tx.reconciliationDay.update({
      where: { id: day.id },
      data: {
        openExceptions: open.length,
        openKobo,
        ...(day.status === 'closed'
          ? {}
          : { status: open.length ? 'open' : 'matched' }),
        updatedAt: new Date(),
        ...extra,
      },
    });
  }

  /** Tells open staff screens to refresh quietly (live updates). */
  private async signal(tx: Tx, entityId: string) {
    await tx.staffActivityEvent.create({
      data: {
        sourceKey: `workspace.changed:reconciliation:${entityId}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
        kind: 'workspace.changed',
        entityId,
      },
    });
  }

  /**
   * A check that couldn't finish. After three in a row finance and admins
   * hear about it once, and the page says the day couldn't be checked.
   */
  private async failed(day: string) {
    try {
      await this.db.reconciliationDay.createMany({
        data: [{ day: asDate(day) }],
        skipDuplicates: true,
      });
      const [row] = await this.db.$queryRaw<
        { id: string; failures: number }[]
      >`UPDATE reconciliation_days SET failures = failures + 1, failed_at = now(), updated_at = now()
        WHERE day = ${day}::date AND status <> 'closed' RETURNING id, failures`;
      if (row && row.failures >= RECONCILIATION_FAILURE_ALERT)
        await this.db.staffActivityEvent.createMany({
          skipDuplicates: true,
          data: [
            {
              sourceKey: 'reconciliation.failed:' + day,
              kind: 'reconciliation.failed',
              entityId: row.id,
            },
          ],
        });
    } catch {
      // Recording the failure must never hide the failure itself.
    }
  }

  /** Keeps what Paystack said, as this check read it (never edited). */
  private async keepPaystack(tx: Tx, day: string, items: PaystackSide[]) {
    for (let i = 0; i < items.length; i += 500) {
      const data = items.slice(i, i + 500).map((p) => {
        const payload = json(p);
        return {
          day: asDate(day),
          kind: p.direction === 'in' ? 'transaction' : 'transfer',
          reference: p.reference.slice(0, 160),
          found: p.found,
          amountKobo: p.found ? p.amountKobo : null,
          feeKobo: p.found ? p.feeKobo : null,
          status: p.found ? p.status.slice(0, 40) : null,
          payloadHash: createHash('sha256').update(payload).digest('hex'),
          payloadCiphertext: encryptPii(payload, 'reconciliation-item'),
        };
      });
      await tx.reconciliationPaystackItem.createMany({
        data,
        skipDuplicates: true,
      });
    }
  }

  /**
   * Checks one Lagos day against Paystack and stores what doesn't match.
   * Paystack is read before the transaction; the write waits for any other
   * check of the same day, so two checks never leave duplicate rows.
   */
  async runDay(day: string, actorId: string | null = null) {
    const provider = this.enabled();
    const existing = await this.db.reconciliationDay.findUnique({
      where: { day: asDate(day) },
    });
    if (existing?.status === 'closed')
      throw blocked('This day is closed. Reopen it before checking again.');
    const { from, to } = lagosDayRange(day);
    const startedAt = new Date();
    let collected: Awaited<ReturnType<typeof collectWindow>>;
    try {
      collected = await collectWindow(this.db, provider, from, to);
    } catch {
      await this.failed(day);
      throw new ServiceUnavailableException(
        'Paystack couldn’t be reached. Nothing changed; try again later.',
      );
    }
    const { totals, exceptions } = matchDay(collected);
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'reconciliation:' + day}::text, 0))`;
          const row = await this.lockDay(tx, day);
          if (row.status === 'closed')
            throw blocked(
              'This day is closed. Reopen it before checking again.',
            );
          await this.keepPaystack(tx, day, collected.paystack);
          const opened = await this.store(tx, row, exceptions, startedAt);
          const saved = await this.recount(tx, row, {
            checkedAt: new Date(),
            failures: 0,
            failedAt: null,
            paystackInCount: totals.paystackInCount,
            paystackInKobo: totals.paystackInKobo,
            oursInKobo: totals.oursInKobo,
            paystackOutCount: totals.paystackOutCount,
            paystackOutKobo: totals.paystackOutKobo,
            oursOutKobo: totals.oursOutKobo,
          });
          if (saved.openExceptions > 0)
            await tx.staffActivityEvent.createMany({
              skipDuplicates: true,
              data: [
                {
                  sourceKey: 'reconciliation:' + day,
                  kind: 'reconciliation.exceptions',
                  entityId: saved.id,
                },
              ],
            });
          await tx.auditLog.create({
            data: {
              actorId,
              action: 'payments.reconciliation',
              entityType: 'reconciliation',
              entityId: day,
              afterCiphertext: encryptPii(
                json({
                  day,
                  checked: collected.listed.size,
                  totals,
                  open: saved.openExceptions,
                  found: exceptions.map((e) => ({
                    reference: e.reference,
                    kind: e.kind,
                  })),
                }),
                'reconciliation',
              ),
            },
          });
          await this.signal(tx, saved.id);
          return { row: saved, opened };
        },
        { timeout: 60000 },
      );
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500)
        await this.failed(day);
      throw error;
    }
  }

  /**
   * Writes the problems found. Open ones are refreshed, ones no longer found
   * are cleared, and a fixed or explained one stays fixed unless the problem
   * itself changed (a correction doesn't change what Paystack and the payment
   * record say, so the same words come back on every check). A problem that
   * returns after being credited, synced or cleared is opened again. Anything
   * dealt with after Paystack was read is left alone.
   */
  private async store(
    tx: Tx,
    day: ReconciliationDay,
    found: readonly MatchException[],
    startedAt: Date,
  ) {
    const rows = await tx.reconciliationException.findMany({
      where: { day: day.day },
    });
    const byKey = new Map(rows.map((r) => [r.reference + '|' + r.kind, r]));
    const seen = new Set<string>();
    let opened = 0;
    const now = new Date();
    const sticky = new Set(['explained', 'corrected', 'refunded']);
    for (const e of found) {
      const key = e.reference + '|' + e.kind;
      if (seen.has(key)) continue;
      seen.add(key);
      const fields = {
        direction: e.direction,
        source: e.source,
        reason: e.reason.slice(0, 300),
        paystackKobo: e.paystackKobo,
        paystackFeeKobo: e.paystackFeeKobo,
        oursKobo: e.oursKobo,
        ledgerKobo: e.ledgerKobo,
        userId: e.userId,
        updatedAt: now,
      };
      const prior = byKey.get(key);
      if (!prior) {
        await tx.reconciliationException.create({
          data: {
            day: day.day,
            reference: e.reference,
            kind: e.kind,
            ...fields,
          },
        });
        opened++;
      } else if (prior.status === 'open')
        await tx.reconciliationException.update({
          where: { id: prior.id },
          data: fields,
        });
      else if (
        // Dealt with after Paystack was read: this check is older than that.
        !(prior.resolvedAt && prior.resolvedAt >= startedAt) &&
        // Fixed or explained stays so unless the problem itself changed.
        (!sticky.has(prior.status) || prior.reason !== fields.reason) &&
        // A refund in flight or a posted correction is never reopened.
        !prior.ledgerTransactionId &&
        !(prior.refundStatus && prior.refundStatus !== 'failed')
      ) {
        await tx.reconciliationException.update({
          where: { id: prior.id },
          data: {
            ...fields,
            status: 'open',
            note: null,
            resolvedAt: null,
            resolvedById: null,
          },
        });
        opened++;
      }
    }
    // A credit we took back that Paystack now shows as received: someone
    // must decide whether the buyer gets it back; it never happens silently.
    const reversedRefs = new Set(
      rows
        .filter(
          (r) =>
            r.status === 'corrected' &&
            r.kind !== 'amount' &&
            !found.some((e) => e.reference === r.reference),
        )
        .map((r) => r.reference),
    );
    const reversed = rows.filter(
      (r) =>
        r.status === 'corrected' &&
        reversedRefs.has(r.reference) &&
        !byKey.has(r.reference + '|other'),
    );
    for (const r of reversed) {
      await tx.reconciliationException.create({
        data: {
          day: day.day,
          reference: r.reference,
          kind: 'other',
          direction: r.direction,
          source: r.source,
          reason:
            'This credit was taken back, but Paystack now shows the payment as received. Check whether the buyer should be credited again.',
          paystackKobo: r.paystackKobo,
          paystackFeeKobo: r.paystackFeeKobo,
          oursKobo: r.oursKobo,
          ledgerKobo: r.ledgerKobo,
          userId: r.userId,
          updatedAt: now,
        },
      });
      opened++;
    }
    const fixed = rows.filter(
      (r) =>
        r.status === 'open' &&
        !seen.has(r.reference + '|' + r.kind) &&
        // A refund already asked for is tracked to the end, not cleared.
        !r.refundStatus &&
        // Nor is a taken-back credit Paystack now shows as received.
        !(r.kind === 'other' && reversedRefs.has(r.reference)),
    );
    if (fixed.length)
      await tx.reconciliationException.updateMany({
        where: { id: { in: fixed.map((r) => r.id) }, status: 'open' },
        data: { status: 'cleared', resolvedAt: now, updatedAt: now },
      });
    return opened;
  }

  private running: Promise<{
    checkedDays: string[];
    mismatchCount: number;
  }> | null = null;

  /**
   * Nightly (01:00 Lagos): yesterday and the day before, then every day of
   * the last week still open. Paystack lists a payment under the day it was
   * started, so one started late and paid after midnight shows up on the
   * second look. Closed days are skipped. Refunds still on their way are
   * asked about too. A retry while a run is still going waits for that run.
   */
  nightly(day?: string) {
    if (day) return this.nightlyRun(day);
    this.running ??= this.nightlyRun().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async nightlyRun(day?: string) {
    const yesterday = shiftLagosDay(lagosDay(), -1);
    const days = new Set<string>(
      day ? [day] : [yesterday, shiftLagosDay(yesterday, -1)],
    );
    if (!day) {
      const open = await this.db.reconciliationDay.findMany({
        where: {
          status: 'open',
          day: {
            gte: asDate(shiftLagosDay(yesterday, -RECONCILIATION_RECHECK_DAYS)),
          },
        },
        select: { day: true },
      });
      for (const r of open) days.add(dayText(r.day));
    }
    const closed = await this.db.reconciliationDay.findMany({
      where: {
        status: 'closed',
        day: { in: [...days].map((d) => asDate(d)) },
      },
      select: { day: true },
    });
    for (const r of closed) days.delete(dayText(r.day));
    let mismatchCount = 0,
      failed = 0;
    for (const d of [...days].sort()) {
      try {
        mismatchCount += (await this.runDay(d)).row.openExceptions;
      } catch {
        failed++;
      }
    }
    if (!day) await this.refreshRefunds().catch(() => undefined);
    // The worker retries the whole run with backoff.
    if (failed)
      throw new ServiceUnavailableException(
        'Paystack reconciliation couldn’t finish. It will retry.',
      );
    return { checkedDays: [...days].sort(), mismatchCount };
  }

  /** Monday's summary for finance and admins (bell and email). */
  async weekly(now = new Date()) {
    const monday = lagosDay(now);
    const { count } = await this.db.staffActivityEvent.createMany({
      skipDuplicates: true,
      data: [
        {
          sourceKey: 'reconciliation.weekly:' + monday,
          kind: 'reconciliation.weekly',
          entityId: onceKey('reconciliation.weekly', monday),
        },
      ],
    });
    return { queued: count };
  }

  private async viewer(tx: Tx, who: AuthIdentity) {
    const access = await this.staff.actor(tx, who, 'finance.read');
    const canManage = access.permissions.includes('reconciliation.manage');
    const correct = access.permissions.includes('reconciliation.correct');
    return {
      canManage,
      canReopen: correct && canManage,
      canCorrect: correct && canManage,
      canTicket: access.permissions.includes('support.manage'),
    };
  }

  private async names(tx: Tx, ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((v): v is string => !!v))];
    if (!wanted.length) return new Map<string, string>();
    const users = await tx.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private summary(r: ReconciliationDay, names: Map<string, string>) {
    const who = (id: string | null) => (id ? (names.get(id) ?? 'Staff') : null);
    return {
      day: dayText(r.day),
      status: r.status as 'open' | 'matched' | 'closed',
      checkedAt: r.checkedAt?.toISOString() ?? null,
      paystackInCount: r.paystackInCount,
      paystackInKobo: fromLedgerKobo(r.paystackInKobo),
      oursInKobo: fromLedgerKobo(r.oursInKobo),
      paystackOutCount: r.paystackOutCount,
      paystackOutKobo: fromLedgerKobo(r.paystackOutKobo),
      oursOutKobo: fromLedgerKobo(r.oursOutKobo),
      openExceptions: r.openExceptions,
      openKobo: fromLedgerKobo(r.openKobo),
      closedBy: who(r.closedById),
      closedAt: r.closedAt?.toISOString() ?? null,
      closeNote: r.closeNote,
      failedAt:
        r.failedAt && (!r.checkedAt || r.failedAt > r.checkedAt)
          ? r.failedAt.toISOString()
          : null,
      failures: r.failures,
      reopenedBy: who(r.reopenedById),
      reopenedAt: r.reopenedAt?.toISOString() ?? null,
      reopenReason: r.reopenReason,
      adjustedAt: r.adjustedAt?.toISOString() ?? null,
      adjustedBy: who(r.adjustedById),
      adjustedNote: r.adjustedNote,
    };
  }
  private dayPeople(r: ReconciliationDay) {
    return [r.closedById, r.reopenedById, r.adjustedById];
  }

  async days(who: AuthIdentity, query: unknown) {
    const v = parseInput(reconciliationDaysQuerySchema, query);
    const before = v.cursor
      ? parseInput(reconciliationDaySchema, v.cursor)
      : undefined;
    return this.db.$transaction(async (tx) => {
      const can = await this.viewer(tx, who);
      const [rows, open] = await Promise.all([
        tx.reconciliationDay.findMany({
          where: before ? { day: { lt: asDate(before) } } : {},
          orderBy: { day: 'desc' },
          take: v.limit + 1,
        }),
        tx.reconciliationDay.aggregate({
          where: { status: { not: 'closed' } },
          _sum: { openExceptions: true, openKobo: true },
        }),
      ]);
      const page = rows.slice(0, v.limit);
      const names = await this.names(
        tx,
        page.flatMap((r) => this.dayPeople(r)),
      );
      return reconciliationDaysPageSchema.parse({
        items: page.map((r) => this.summary(r, names)),
        nextCursor:
          rows.length > v.limit
            ? dayText(page.at(-1)?.day ?? new Date())
            : null,
        open: {
          count: open._sum.openExceptions ?? 0,
          kobo: fromLedgerKobo(open._sum.openKobo ?? 0n),
        },
        canManage: can.canManage,
        canReopen: can.canReopen,
      });
    });
  }

  /** One calendar month for the page's calendar, and the month before. */
  async month(who: AuthIdentity, monthInput: string) {
    const month = parseInput(reconciliationMonthParamSchema, monthInput);
    const first = month + '-01';
    const next = new Date(asDate(first));
    next.setUTCMonth(next.getUTCMonth() + 1);
    const prev = new Date(asDate(first));
    prev.setUTCMonth(prev.getUTCMonth() - 1);
    const daysIn = (d: Date) =>
      new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
      ).getUTCDate();
    return this.db.$transaction(async (tx) => {
      await this.viewer(tx, who);
      const [rows, before] = await Promise.all([
        tx.reconciliationDay.findMany({
          where: { day: { gte: asDate(first), lt: next } },
          orderBy: { day: 'asc' },
        }),
        tx.reconciliationDay.groupBy({
          by: ['status'],
          where: { day: { gte: prev, lt: asDate(first) } },
          _count: true,
        }),
      ]);
      const names = await this.names(
        tx,
        rows.flatMap((r) => this.dayPeople(r)),
      );
      const counted = (s: string) =>
        before.find((b) => b.status === s)?._count ?? 0;
      return reconciliationMonthSchema.parse({
        month,
        days: rows.map((r) => this.summary(r, names)),
        previous: {
          month: dayText(prev).slice(0, 7),
          daysInMonth: daysIn(prev),
          closed: counted('closed'),
          open: counted('open') + counted('matched'),
        },
        today: lagosDay(),
      });
    });
  }

  async day(who: AuthIdentity, dayInput: string, query: unknown) {
    const day = parseInput(reconciliationDaySchema, dayInput);
    const v = parseInput(reconciliationDayQuerySchema, query);
    const cursor = v.cursor
      ? parseInput(reconciliationApplySchema.shape.id, v.cursor)
      : undefined;
    const take = 50;
    return this.db.$transaction(async (tx) => {
      const can = await this.viewer(tx, who);
      const row = await tx.reconciliationDay.findUnique({
        where: { day: asDate(day) },
      });
      const open = v.tab === 'open';
      const [rows, groups] = row
        ? await Promise.all([
            tx.reconciliationException.findMany({
              where: {
                day: row.day,
                status: open ? 'open' : { not: 'open' },
              },
              orderBy: open
                ? [{ createdAt: 'asc' }, { id: 'asc' }]
                : [{ resolvedAt: 'desc' }, { id: 'asc' }],
              take: take + 1,
              ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
              include: {
                attachment: { select: { name: true, bytes: true } },
              },
            }),
            tx.reconciliationException.groupBy({
              by: ['direction', 'status'],
              where: { day: row.day },
              _count: true,
            }),
          ])
        : [[], []];
      const page = rows.slice(0, take);
      const count = (filter: (g: (typeof groups)[number]) => boolean) =>
        groups.filter(filter).reduce((n, g) => n + g._count, 0);
      const [journals, tickets] = await Promise.all([
        tx.ledgerJournal.findMany({
          where: {
            transactionId: {
              in: page.flatMap((e) =>
                e.ledgerTransactionId ? [e.ledgerTransactionId] : [],
              ),
            },
          },
          select: { transactionId: true, seq: true },
        }),
        tx.supportConversation.findMany({
          where: {
            id: {
              in: page.flatMap((e) =>
                e.supportConversationId ? [e.supportConversationId] : [],
              ),
            },
          },
          select: { id: true, number: true },
        }),
      ]);
      const names = await this.names(tx, [
        ...(row ? this.dayPeople(row) : []),
        ...page.map((e) => e.userId),
        ...page.map((e) => e.resolvedById),
        ...page.map((e) => e.refundRequestedById),
      ]);
      const closed = row?.status === 'closed';
      const inOpen = count((g) => g.direction === 'in' && g.status === 'open');
      const outOpen = count(
        (g) => g.direction === 'out' && g.status === 'open',
      );
      return reconciliationDayDetailSchema.parse({
        summary: row ? this.summary(row, names) : null,
        exceptions: page.map((e) => {
          const buyer = e.userId ? (names.get(e.userId) ?? 'Buyer') : null;
          const kind = e.kind as ReconciliationKind;
          const input = {
            kind,
            direction: e.direction as 'in' | 'out',
            source: e.source as ReconciliationSource,
            paystackKobo: e.paystackKobo,
            oursKobo: e.oursKobo,
            ledgerKobo: e.ledgerKobo,
            userId: e.userId,
          };
          const fix = exceptionFix(input);
          const advice = exceptionAdvice({ ...input, buyer });
          const live = can.canManage && !closed && e.status === 'open';
          const refundBusy =
            !!e.refundStatus && REFUND_OPEN.includes(e.refundStatus);
          // Only people who could act are told why a fix is unavailable.
          const actionNote = !live
            ? null
            : fix.action === 'correct' && !can.canCorrect
              ? 'Only an admin can post corrections.'
              : fix.action === 'refund' && !this.provider?.refundPayment
                ? 'Refunds aren’t set up with Paystack here.'
                : fix.action === 'sync' && !this.deps.withdrawals
                  ? 'Withdrawals aren’t set up here.'
                  : refundBusy
                    ? 'Refund asked for. Check it to see if Paystack has sent it.'
                    : null;
          const journal = journals.find(
            (j) => j.transactionId === e.ledgerTransactionId,
          );
          const ticket = tickets.find((t) => t.id === e.supportConversationId);
          return {
            id: e.id,
            reference: e.reference,
            direction: e.direction,
            source: e.source as ReconciliationSource,
            kind,
            reason: e.reason,
            paystackKobo:
              e.paystackKobo === null ? null : fromLedgerKobo(e.paystackKobo),
            oursKobo: e.oursKobo === null ? null : fromLedgerKobo(e.oursKobo),
            buyer: e.userId ? { id: e.userId, name: buyer ?? 'Buyer' } : null,
            status: e.status,
            note: e.note,
            resolvedBy: e.resolvedById
              ? (names.get(e.resolvedById) ?? 'Staff')
              : null,
            resolvedAt: e.resolvedAt?.toISOString() ?? null,
            canApply: live && fix.action === 'credit',
            description: advice.description,
            cause: e.reason,
            suggestedFix: advice.suggestedFix,
            action: fix.action,
            fixKobo:
              fix.fixKobo === null
                ? null
                : fix.fixKobo < 0n
                  ? -fromLedgerKobo(-fix.fixKobo)
                  : fromLedgerKobo(fix.fixKobo),
            canAct:
              live &&
              fix.action !== 'none' &&
              (fix.action !== 'correct' || can.canCorrect) &&
              (fix.action !== 'refund' || !!this.provider?.refundPayment) &&
              (fix.action !== 'sync' || !!this.deps.withdrawals),
            actionNote,
            canExplain: live && !refundBusy,
            ledgerEntry: journal
              ? { id: journal.transactionId, number: ledgerNumber(journal.seq) }
              : null,
            ticket: ticket ? { id: ticket.id, number: ticket.number } : null,
            refund:
              e.refundStatus && e.refundRequestedAt
                ? {
                    status: e.refundStatus as ReconciliationRefundStatus,
                    requestedBy: e.refundRequestedById
                      ? (names.get(e.refundRequestedById) ?? 'Staff')
                      : 'Staff',
                    requestedAt: e.refundRequestedAt.toISOString(),
                  }
                : null,
            attachment: e.attachment
              ? { name: e.attachment.name, bytes: e.attachment.bytes }
              : null,
            originDay: e.originDay ? dayText(e.originDay) : null,
            paystackUrl: paystackUrl(e.direction as 'in' | 'out', e.reference),
          };
        }),
        nextCursor: rows.length > take ? (page.at(-1)?.id ?? null) : null,
        tab: v.tab,
        openCount: count((g) => g.status === 'open'),
        resolvedCount: count((g) => g.status !== 'open'),
        moneyIn: {
          count: row?.paystackInCount ?? 0,
          matched: Math.max(0, (row?.paystackInCount ?? 0) - inOpen),
          open: inOpen,
        },
        moneyOut: {
          count: row?.paystackOutCount ?? 0,
          matched: Math.max(0, (row?.paystackOutCount ?? 0) - outOpen),
          open: outOpen,
        },
        canManage: can.canManage,
        canReopen: can.canReopen,
        canCorrect: can.canCorrect,
        dayOver: day < lagosDay(),
        today: lagosDay(),
      });
    });
  }

  /** The file attached to an explanation. */
  async attachment(who: AuthIdentity, id: string) {
    const exceptionId = parseInput(reconciliationApplySchema.shape.id, id);
    return this.db.$transaction(async (tx) => {
      await this.viewer(tx, who);
      const a = await tx.reconciliationAttachment.findUnique({
        where: { exceptionId },
      });
      if (!a) throw new NotFoundException('No file was attached.');
      return {
        name: a.name,
        type: a.contentType,
        content: Buffer.from(
          decryptPii(Buffer.from(a.contentCiphertext), 'reconciliation-file'),
          'base64',
        ),
      };
    });
  }

  /** Staff "Run again" for one day. */
  async check(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationCheckSchema, input);
    const today = lagosDay();
    if (v.day > today)
      throw blocked('You can’t check a day that hasn’t started.');
    if (v.day < shiftLagosDay(today, -RECONCILIATION_MAX_DAYS_BACK))
      throw blocked(
        `You can check up to ${RECONCILIATION_MAX_DAYS_BACK} days back.`,
      );
    await this.db.$transaction((tx) =>
      this.staff.actor(tx, who, 'reconciliation.manage'),
    );
    const { row } = await this.runDay(v.day, who.user.id);
    return {
      id: row.id,
      message: row.openExceptions
        ? `${row.openExceptions} ${row.openExceptions === 1 ? 'item doesn’t' : 'items don’t'} match yet.`
        : 'Everything on this day matches Paystack.',
    };
  }

  private async lockException(tx: Tx, id: string) {
    const [hit] = await tx.$queryRaw<{ day: Date }[]>`
      SELECT day FROM reconciliation_exceptions WHERE id = ${id}::uuid`;
    if (!hit) throw new NotFoundException('This item no longer exists.');
    const day = await this.lockDay(tx, dayText(hit.day));
    await tx.$queryRaw`SELECT id FROM reconciliation_exceptions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.reconciliationException.findUniqueOrThrow({
      where: { id },
    });
    if (day.status === 'closed')
      throw blocked('This day is closed. Reopen it to change anything.');
    return { day, row };
  }

  /**
   * One Paystack payment can have an exception on two days (started before
   * midnight, paid after). Every fix for it waits for the others here, then
   * sees what was already done for it on any day.
   */
  private async paymentFixes(tx: Tx, reference: string, selfId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'reconciliation-ref:' + reference},0))`;
    const [others, correction, credit] = await Promise.all([
      tx.reconciliationException.findMany({
        where: { reference, id: { not: selfId } },
        select: { day: true, status: true, refundStatus: true },
      }),
      tx.ledgerCorrection.findUnique({
        where: { reference },
        select: { id: true },
      }),
      tx.ledgerTransaction.findUnique({
        where: { idempotencyKey: topupKey(reference) },
        select: { id: true },
      }),
    ]);
    const refunding = others.find(
      (o) =>
        o.status === 'refunded' ||
        (!!o.refundStatus && o.refundStatus !== 'failed'),
    );
    const fixed = others.find((o) =>
      ['credited', 'corrected', 'refunded'].includes(o.status),
    );
    return {
      corrected: !!correction,
      credited: !!credit,
      refunding: refunding ? dayText(refunding.day) : null,
      fixedOn: fixed ? dayText(fixed.day) : null,
    };
  }

  /**
   * A fix for a payment that belongs to a closed day: the fix stays on the
   * day it was made, and the closed day says it was adjusted later.
   */
  private async noteOnClosedDay(
    tx: Tx,
    row: ReconciliationException,
    actorId: string,
    what: string,
  ) {
    const prior = await tx.reconciliationException.findFirst({
      where: {
        reference: row.reference,
        day: { lt: row.day },
        dayRow: { status: 'closed' },
      },
      orderBy: { day: 'desc' },
      select: { day: true },
    });
    if (!prior) return null;
    await tx.reconciliationDay.update({
      where: { day: prior.day },
      data: {
        adjustedAt: new Date(),
        adjustedById: actorId,
        adjustedNote: `${what} on ${shortDay(dayText(row.day))}`.slice(0, 300),
        updatedAt: new Date(),
      },
    });
    return prior.day;
  }

  async explain(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationExplainSchema, input);
    let file: { bytes: Buffer; type: string; sha: string } | null = null;
    if (v.attachment) {
      const bytes = Buffer.from(v.attachment.content, 'base64');
      if (!bytes.length || bytes.length > EXPENSE_RECEIPT_MAX_BYTES)
        throw blocked('Keep the file under 5 MB.');
      const type = sniffExpenseReceipt(bytes);
      if (!type) throw blocked('Attach a photo or a PDF.');
      file = {
        bytes,
        type,
        sha: createHash('sha256').update(bytes).digest('hex'),
      };
    }
    // The audit row and request key keep the file's fingerprint, never the file.
    const keyed = {
      ...v,
      attachment: v.attachment
        ? { name: v.attachment.name, sha: file?.sha }
        : undefined,
    };
    return this.change(
      who,
      keyed,
      'reconciliation',
      'explained',
      async (tx) => {
        const { day, row } = await this.lockException(tx, v.id);
        if (row.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
        if (row.refundStatus && REFUND_OPEN.includes(row.refundStatus))
          throw blocked(
            'A refund is on its way for this. Check the refund instead.',
          );
        await tx.reconciliationException.update({
          where: { id: row.id },
          data: {
            status: 'explained',
            note: v.note,
            resolvedById: who.user.id,
            resolvedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        if (file && v.attachment)
          await tx.reconciliationAttachment.create({
            data: {
              exceptionId: row.id,
              name: v.attachment.name,
              contentType: file.type,
              bytes: file.bytes.length,
              contentCiphertext: encryptPii(
                file.bytes.toString('base64'),
                'reconciliation-file',
              ),
              createdById: who.user.id,
            },
          });
        await this.recount(tx, day);
        await this.signal(tx, day.id);
        return {
          result: { id: row.id, message: 'Explained and closed.' },
          before: { status: row.status },
          after: {
            status: 'explained',
            note: v.note,
            file: file ? { type: file.type, sha: file.sha } : null,
          },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.explained',
      },
    );
  }

  /**
   * "Credit ₦X": applies Paystack's verified record for money that never
   * reached us. The same path as the webhook, so it credits at most once
   * however often it is pressed, from however many tabs. The day and the
   * item stay locked while money moves, so nobody can explain the item,
   * close the day or store an older check over it in the meantime.
   */
  async apply(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationApplySchema, input);
    const provider = this.enabled();
    return this.change(
      who,
      v,
      'reconciliation',
      'applied',
      async (tx) => {
        const { day, row } = await this.lockException(tx, v.id);
        if (row.status === 'credited')
          return {
            result: {
              id: row.id,
              message: 'This payment was already applied.',
            },
            before: { status: row.status },
            after: { status: row.status },
          };
        if (row.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
        if (row.direction !== 'in' || row.kind !== 'missing_ours')
          throw blocked(
            'Only a payment Paystack received that isn’t recorded here can be applied.',
          );
        const earlier = await this.paymentFixes(tx, row.reference, row.id);
        // Money sent back to the sender can't also go to a wallet.
        if (earlier.refunding)
          throw blocked(
            `This payment is being refunded to the sender (from ${onLongDay(earlier.refunding)}), so it can’t be credited too. Explain and close this one.`,
          );
        let failure: unknown = null;
        try {
          await this.payments.applyProviderPayment(row.reference);
        } catch (error) {
          if (error instanceof ServiceUnavailableException) throw error;
          failure = error;
        }
        // Match it again with what both sides now say.
        let sides: Awaited<ReturnType<typeof collectReference>>;
        try {
          sides = await collectReference(
            this.db,
            provider,
            row.reference,
            'in',
          );
        } catch {
          throw new ServiceUnavailableException(
            'Paystack couldn’t be reached to confirm this. Try again; it won’t be applied twice.',
          );
        }
        const ours = sides.ours;
        // A ledger entry means money reached the buyer, even if a later step
        // failed: say so, so nobody pays them again by hand.
        const moneyMoved =
          !!ours &&
          (ours.status === 'done' ||
            ours.ledger === 'ok' ||
            ours.ledger === 'mismatch');
        if (failure && !moneyMoved)
          throw blocked(
            'Paystack’s record doesn’t match what was expected here, so nothing was applied. Check it, then explain and close it.',
          );
        const after = matchReference(sides.paystack, ours);
        if (failure || after) {
          const why =
            failure instanceof HttpException
              ? failure.message
              : (after?.reason ?? 'The rest of the payment didn’t finish.');
          const message = failure
            ? `The money reached the buyer’s wallet, but the rest didn’t finish: ${why} Don’t pay it again.`
            : `Applied, but it still doesn’t match: ${why}`;
          // The reason stays the matcher's own words, so a later check can
          // tell whether the problem itself changed; the warning is a note.
          await tx.reconciliationException.update({
            where: { id: row.id },
            data: {
              reason: (after?.reason ?? row.reason).slice(0, 300),
              note: failure ? message.slice(0, 500) : row.note,
              updatedAt: new Date(),
            },
          });
          await this.signal(tx, day.id);
          return {
            result: { id: row.id, message },
            before: { status: row.status },
            after: { status: row.status, message },
          };
        }
        const journal =
          row.source === 'topup'
            ? await tx.ledgerTransaction.findUnique({
                where: { idempotencyKey: topupKey(row.reference) },
                select: { id: true },
              })
            : null;
        await tx.reconciliationException.update({
          where: { id: row.id },
          data: {
            status: 'credited',
            note: 'Credited from Paystack’s verified record.',
            ledgerTransactionId: journal?.id ?? null,
            resolvedById: who.user.id,
            resolvedAt: new Date(),
            updatedAt: new Date(),
            originDay: await this.noteOnClosedDay(
              tx,
              row,
              who.user.id,
              'Credited later',
            ),
          },
        });
        await this.recount(tx, day);
        await this.signal(tx, day.id);
        return {
          result: {
            id: row.id,
            message:
              row.source === 'topup'
                ? 'Credited. The buyer’s wallet now has this payment, less the fee shown when they paid.'
                : 'Applied. The payment now counts as received.',
          },
          before: { status: row.status },
          after: { status: 'credited', ledgerTransactionId: journal?.id },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.applied',
      },
    );
  }

  /**
   * "Post correction" / "Reverse credit" / "Reverse duplicate": one admin
   * approves and posts the correction (owner, 2026-12-05). The amount is the
   * one the check worked out, never typed. Posted once per exception: the
   * correction's ID and ledger key are the exception's, and the item stays
   * locked while it posts. A debit needs the buyer's available balance.
   */
  async correct(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationCorrectSchema, input);
    const ledger = this.deps.ledger;
    if (!ledger)
      throw new ServiceUnavailableException(
        'Corrections aren’t available right now.',
      );
    const result = await this.change(
      who,
      v,
      'reconciliation',
      'corrected',
      async (tx) => {
        const access = await staffAccess(tx, who.user.id);
        if (!access.permissions.includes('reconciliation.correct'))
          throw new ForbiddenException(
            'Your account does not have permission to post corrections.',
          );
        const { day, row } = await this.lockException(tx, v.id);
        if (row.status === 'corrected')
          return {
            result: {
              id: row.id,
              message: 'This correction was already posted.',
            },
            before: { status: row.status },
            after: { status: row.status },
          };
        if (row.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
        const earlier = await this.paymentFixes(tx, row.reference, row.id);
        // One correction per payment, whichever day it shows on.
        if (earlier.corrected || earlier.fixedOn || earlier.refunding)
          throw blocked(
            `This payment was already fixed${earlier.fixedOn || earlier.refunding ? ` on ${onLongDay(earlier.fixedOn ?? earlier.refunding ?? '')}` : ''}. Check it there, then explain and close this one.`,
          );
        const fix = exceptionFix({
          kind: row.kind,
          direction: row.direction,
          source: row.source,
          paystackKobo: row.paystackKobo,
          oursKobo: row.oursKobo,
          ledgerKobo: row.ledgerKobo,
          userId: row.userId,
        });
        if (fix.action !== 'correct' || fix.fixKobo === null || !row.userId)
          throw blocked(
            'This item can’t be corrected. Explain and close it instead.',
          );
        const wallet = await tx.wallet.findUnique({
          where: { userId: row.userId },
          select: { id: true },
        });
        if (!wallet) throw blocked('This buyer has no wallet to correct.');
        let receipt: Awaited<
          ReturnType<LedgerService['correctionInTransaction']>
        >;
        try {
          receipt = await ledger.correctionInTransaction(tx, {
            idempotencyKey: 'correction:exception:' + row.id,
            correctionId: row.id,
            walletId: wallet.id,
            amountKobo: fix.fixKobo,
          });
        } catch (error) {
          if (error instanceof InsufficientFundsError)
            throw blocked(
              `The buyer’s available balance is less than ${naira(-fix.fixKobo)}, so it can’t be taken back now. Freeze the wallet, contact them, then try again.`,
            );
          throw error;
        }
        await tx.ledgerCorrection.create({
          data: {
            id: row.id,
            exceptionId: row.id,
            reference: row.reference,
            walletId: wallet.id,
            amountKobo: fix.fixKobo,
            reason: v.note,
            requestedById: who.user.id,
            approvedById: who.user.id,
            ledgerTransactionId: receipt.id,
          },
        });
        await tx.reconciliationException.update({
          where: { id: row.id },
          data: {
            status: 'corrected',
            note: v.note,
            ledgerTransactionId: receipt.id,
            resolvedById: who.user.id,
            resolvedAt: new Date(),
            updatedAt: new Date(),
            originDay: await this.noteOnClosedDay(
              tx,
              row,
              who.user.id,
              'Corrected later',
            ),
          },
        });
        await this.recount(tx, day);
        await this.signal(tx, day.id);
        const amount =
          (fix.fixKobo < 0n ? '−' : '+') +
          naira(fix.fixKobo < 0n ? -fix.fixKobo : fix.fixKobo);
        return {
          result: {
            id: row.id,
            message: `Correction of ${amount} posted to the buyer’s wallet.`,
          },
          before: { status: row.status },
          after: {
            status: 'corrected',
            amountKobo: fix.fixKobo,
            ledgerTransactionId: receipt.id,
          },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.corrected',
      },
    );
    if (!v.openTicket) return result;
    return { ...result, message: await this.openTicket(who, v.id, result) };
  }

  /** A support conversation with the buyer, once per exception. */
  private async openTicket(
    who: AuthIdentity,
    id: string,
    result: { message: string },
  ) {
    const support = this.deps.support;
    const row = await this.db.reconciliationException.findUnique({
      where: { id },
      include: { dayRow: { select: { status: true } } },
    });
    if (!support || !row?.userId) return result.message;
    if (row.supportConversationId)
      return result.message + ' The ticket is already open.';
    try {
      const allowed = await this.db.$transaction(
        async (tx) => (await this.viewer(tx, who)).canTicket,
      );
      if (!allowed)
        return (
          result.message +
          ' You can’t open support tickets, so ask the support team to contact the buyer.'
        );
      const buyer = await this.db.user.findUniqueOrThrow({
        where: { id: row.userId },
        select: { emailCiphertext: true },
      });
      if (!buyer.emailCiphertext) return result.message;
      const opened = await support.create(who, {
        idempotencyKey: onceKey('reconciliation-ticket', row.id),
        buyerEmail: decryptPii(Buffer.from(buyer.emailCiphertext), 'email'),
        subject: 'A correction to your wallet',
        topic: 'wallet',
        reference: row.reference.slice(0, 80),
        text: 'Hello, we found a difference between a payment and your GiddyDeal wallet and corrected your wallet. We’re checking what caused it and will reply here. You don’t need to do anything.',
      });
      const ticketId =
        opened && typeof opened === 'object' && 'id' in opened
          ? String(opened.id)
          : null;
      if (ticketId && row.dayRow.status !== 'closed')
        await this.db.reconciliationException.updateMany({
          where: { id: row.id, supportConversationId: null },
          data: { supportConversationId: ticketId },
        });
      return result.message + ' A support ticket was opened with the buyer.';
    } catch {
      return (
        result.message +
        ' The support ticket couldn’t be opened; open one from Support.'
      );
    }
  }

  /**
   * "Refund to sender" for money paid into a top-up account no wallet owns.
   * The request is claimed first, so it is asked for once; Paystack caps a
   * refund at the payment, so even a lost answer can't send it back twice.
   * It stays open until Paystack says the refund was processed.
   */
  async refund(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationRefundSchema, input);
    const provider = this.enabled();
    if (!provider.refundPayment)
      throw new ServiceUnavailableException(
        'Refunds aren’t set up with Paystack here.',
      );
    const claimed = await this.change(
      who,
      v,
      'reconciliation',
      'refund',
      async (tx) => {
        const { day, row } = await this.lockException(tx, v.id);
        if (row.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
        if (row.kind !== 'no_wallet')
          throw blocked('Only money with no wallet to go to is refunded.');
        if (row.refundStatus && row.refundStatus !== 'failed')
          throw blocked('A refund was already asked for. Check it instead.');
        const earlier = await this.paymentFixes(tx, row.reference, row.id);
        // Money already in a wallet can't also go back to the sender.
        if (earlier.credited || earlier.corrected || earlier.fixedOn)
          throw blocked(
            'This payment already reached a wallet or was fixed on another day, so it can’t be refunded too. Check it, then explain and close this one.',
          );
        if (earlier.refunding)
          throw blocked(
            `A refund for this payment was already asked for on ${onLongDay(earlier.refunding)}.`,
          );
        await tx.reconciliationException.update({
          where: { id: row.id },
          data: {
            refundStatus: 'requesting',
            refundId: null,
            refundRequestedById: who.user.id,
            refundRequestedAt: new Date(),
            note: v.note,
            updatedAt: new Date(),
          },
        });
        await this.signal(tx, day.id);
        return {
          result: { id: row.id, message: 'Refund asked for.' },
          before: { refundStatus: row.refundStatus },
          after: { refundStatus: 'requesting', note: v.note },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.refund_requested',
      },
    );
    const row = await this.db.reconciliationException.findUniqueOrThrow({
      where: { id: v.id },
    });
    if (row.refundStatus !== 'requesting') return claimed;
    let sent: ProviderRefund;
    try {
      sent = await provider.refundPayment({
        reference: row.reference,
        note: v.note,
      });
    } catch {
      return {
        id: row.id,
        message:
          'Paystack didn’t answer. Press “Check refund” in a minute; it won’t be refunded twice.',
      };
    }
    await this.saveRefund(row.id, sent, who.user.id);
    return {
      id: row.id,
      message:
        'Refund asked for. Paystack sends it to the sender’s bank, usually within a few working days.',
    };
  }

  /** "Check refund": asks Paystack how the refund is going. */
  async checkRefund(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationItemSchema, input);
    await this.db.$transaction((tx) =>
      this.staff.actor(tx, who, 'reconciliation.manage'),
    );
    const row = await this.db.reconciliationException.findUnique({
      where: { id: v.id },
    });
    if (!row?.refundStatus) throw blocked('No refund was asked for.');
    const status = await this.refreshRefund(row, who.user.id);
    return {
      id: row.id,
      message:
        status === 'processed'
          ? 'Refunded. Paystack has sent the money back.'
          : status === 'needs_attention'
            ? 'Paystack needs the sender’s bank details. Add them in Paystack, then check again.'
            : status === 'failed'
              ? 'The refund failed. Check it in Paystack, then try again or explain and close it.'
              : 'Still on its way. Check again later.',
    };
  }

  /** Asks Paystack about one refund and stores the answer. */
  private async refreshRefund(
    row: ReconciliationException,
    actorId: string | null,
  ): Promise<ReconciliationRefundStatus> {
    const provider = this.enabled();
    let found: ProviderRefund | null = null;
    try {
      if (row.refundId && provider.getRefund)
        found = await provider.getRefund(row.refundId);
      else if (provider.findRefunds)
        found = (await provider.findRefunds(row.reference))[0] ?? null;
      // The first request may still be on its way: ask again only once it
      // is two minutes old, and only whoever claims the retry first.
      if (
        !found &&
        row.refundStatus === 'requesting' &&
        provider.refundPayment &&
        (
          await this.db.reconciliationException.updateMany({
            where: {
              id: row.id,
              status: 'open',
              refundStatus: 'requesting',
              refundRequestedAt: { lt: new Date(Date.now() - 120_000) },
            },
            data: { refundRequestedAt: new Date(), updatedAt: new Date() },
          })
        ).count === 1
      )
        found = await provider.refundPayment({
          reference: row.reference,
          note: row.note ?? 'Refund to sender',
        });
    } catch {
      throw new ServiceUnavailableException(
        'Paystack couldn’t be reached. Try again later.',
      );
    }
    if (!found) return refundState(row.refundStatus ?? 'pending');
    return this.saveRefund(row.id, found, actorId);
  }

  private async saveRefund(
    id: string,
    refund: ProviderRefund,
    actorId: string | null,
  ) {
    const status = refundState(refund.status);
    await this.db.$transaction(async (tx) => {
      const { day, row } = await this.lockException(tx, id);
      if (row.status !== 'open') return;
      const done = status === 'processed';
      await tx.reconciliationException.update({
        where: { id },
        data: {
          refundId: refund.id.slice(0, 64),
          refundStatus: status,
          updatedAt: new Date(),
          ...(done
            ? {
                status: 'refunded',
                resolvedAt: new Date(),
                resolvedById: actorId ?? row.refundRequestedById,
              }
            : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'reconciliation.refund_status',
          entityType: 'reconciliation',
          entityId: id,
          afterCiphertext: encryptPii(
            json({ refundId: refund.id, status }),
            'audit',
          ),
        },
      });
      if (done) await this.recount(tx, day);
      await this.signal(tx, day.id);
    });
    return status;
  }

  /** Nightly: every refund still on its way is asked about. */
  private async refreshRefunds() {
    const rows = await this.db.reconciliationException.findMany({
      where: { status: 'open', refundStatus: { in: REFUND_OPEN } },
      take: 100,
    });
    for (const row of rows)
      await this.refreshRefund(row, null).catch(() => undefined);
  }

  /**
   * "Sync payout status": runs the withdrawal's own Paystack check, which
   * posts the matching ledger entry (money back to the wallet if the
   * transfer failed), then matches the payout again.
   */
  async sync(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationItemSchema, input);
    const provider = this.enabled();
    const withdrawals = this.deps.withdrawals;
    if (!withdrawals)
      throw new ServiceUnavailableException('Withdrawals aren’t set up here.');
    await this.db.$transaction((tx) =>
      this.staff.actor(tx, who, 'reconciliation.manage'),
    );
    const row = await this.db.reconciliationException.findUnique({
      where: { id: v.id },
    });
    if (!row) throw new NotFoundException('This item no longer exists.');
    if (row.kind !== 'payout' || row.source !== 'withdrawal')
      throw blocked('Only a payout can be synced.');
    const withdrawal = await this.db.withdrawal.findUnique({
      where: { reference: row.reference },
      select: { id: true },
    });
    if (!withdrawal) throw blocked('There’s no withdrawal for this transfer.');
    if (row.status === 'open') await withdrawals.process(withdrawal.id);
    let sides: Awaited<ReturnType<typeof collectReference>>;
    try {
      sides = await collectReference(this.db, provider, row.reference, 'out');
    } catch {
      throw new ServiceUnavailableException(
        'Paystack couldn’t be reached to confirm this. Try again.',
      );
    }
    const still = matchReference(sides.paystack, sides.ours);
    return this.change(
      who,
      v,
      'reconciliation',
      'synced',
      async (tx) => {
        const { day, row: locked } = await this.lockException(tx, v.id);
        if (locked.status === 'synced')
          return {
            result: { id: locked.id, message: 'Already synced.' },
            before: { status: locked.status },
            after: { status: locked.status },
          };
        if (locked.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
        if (still) {
          await tx.reconciliationException.update({
            where: { id: locked.id },
            data: { reason: still.reason.slice(0, 300), updatedAt: new Date() },
          });
          await this.signal(tx, day.id);
          return {
            result: {
              id: locked.id,
              message: `Synced, but it still doesn’t match: ${still.reason}`,
            },
            before: { status: locked.status },
            after: { status: locked.status, reason: still.reason },
          };
        }
        await tx.reconciliationException.update({
          where: { id: locked.id },
          data: {
            status: 'synced',
            note: 'Payout status synced from Paystack.',
            resolvedById: who.user.id,
            resolvedAt: new Date(),
            updatedAt: new Date(),
            originDay: await this.noteOnClosedDay(
              tx,
              locked,
              who.user.id,
              'Payout synced later',
            ),
          },
        });
        await this.recount(tx, day);
        await this.signal(tx, day.id);
        return {
          result: {
            id: locked.id,
            message: 'Synced. Our records now match Paystack.',
          },
          before: { status: locked.status },
          after: { status: 'synced' },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.synced',
      },
    );
  }

  async close(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationCloseSchema, input);
    return this.change(
      who,
      v,
      'reconciliation',
      'closed',
      async (tx) => {
        const exists = await tx.reconciliationDay.findUnique({
          where: { day: asDate(v.day) },
        });
        if (!exists?.checkedAt)
          throw blocked('Check this day against Paystack before closing it.');
        const day = await this.lockDay(tx, v.day);
        if (day.status === 'closed')
          throw blocked('This day is already closed.');
        if (v.day >= lagosDay())
          throw blocked('You can close a day once it’s over.');
        const counted = await this.recount(tx, day);
        if (counted.openExceptions)
          throw blocked(
            `Resolve the ${counted.openExceptions} open ${counted.openExceptions === 1 ? 'exception' : 'exceptions'} first.`,
          );
        await tx.reconciliationDay.update({
          where: { id: day.id },
          data: {
            status: 'closed',
            closedById: who.user.id,
            closedAt: new Date(),
            closeNote: v.note || null,
            updatedAt: new Date(),
          },
        });
        await this.signal(tx, day.id);
        return {
          result: { id: day.id, message: 'Day closed.' },
          before: { status: counted.status },
          after: { status: 'closed', note: v.note || null },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.closed',
      },
    );
  }

  async reopen(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationReopenSchema, input);
    return this.change(
      who,
      v,
      'reconciliation',
      'reopened',
      async (tx) => {
        const access = await staffAccess(tx, who.user.id);
        if (!access.permissions.includes('reconciliation.correct'))
          throw new ForbiddenException(
            'Your account does not have permission to reopen a closed day.',
          );
        const exists = await tx.reconciliationDay.findUnique({
          where: { day: asDate(v.day) },
        });
        if (!exists)
          throw new NotFoundException('This day hasn’t been checked.');
        const day = await this.lockDay(tx, v.day);
        if (day.status !== 'closed') throw blocked('This day isn’t closed.');
        await tx.reconciliationDay.update({
          where: { id: day.id },
          data: {
            status: day.openExceptions ? 'open' : 'matched',
            closedById: null,
            closedAt: null,
            closeNote: null,
            reopenedById: who.user.id,
            reopenedAt: new Date(),
            reopenReason: v.reason,
            updatedAt: new Date(),
          },
        });
        await this.signal(tx, day.id);
        return {
          result: { id: day.id, message: 'Day reopened.' },
          before: { status: 'closed', closedById: day.closedById },
          after: { status: 'reopened', reason: v.reason },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.reopened',
      },
    );
  }
}
