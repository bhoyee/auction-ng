import {
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  fromLedgerKobo,
  lagosDay,
  lagosDayRange,
  RECONCILIATION_MAX_DAYS_BACK,
  RECONCILIATION_RECHECK_DAYS,
  reconciliationApplySchema,
  reconciliationCheckSchema,
  reconciliationCloseSchema,
  reconciliationDayDetailSchema,
  reconciliationDayQuerySchema,
  reconciliationDaySchema,
  reconciliationDaysPageSchema,
  reconciliationDaysQuerySchema,
  reconciliationExplainSchema,
  reconciliationReopenSchema,
  shiftLagosDay,
  type ReconciliationKind,
  type ReconciliationSource,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import type { ReconciliationDay } from '../generated/prisma/client';
import {
  blocked,
  LotSetupBase,
  parseInput,
  type Tx,
} from '../lot-setup/lot-setup-base';
import type { PaymentProvider } from '../payments/payment-provider';
import type { PaymentService } from '../payments/payment-service';
import { encryptPii } from '../security/pii';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import { collectReference, collectWindow } from './collect';
import {
  exceptionKobo,
  matchDay,
  matchReference,
  type MatchException,
} from './match';

// Daily Paystack reconciliation (Finance part 4, owner 2026-12-03).
// Viewing needs finance.read; explaining, applying and closing need
// reconciliation.manage; reopening a closed day is for admins only. Nothing
// here writes the ledger: "Apply" runs the same verified, credit-once path a
// Paystack webhook uses.

const asDate = (day: string) => new Date(day + 'T00:00:00.000Z');
const dayText = (d: Date) => d.toISOString().slice(0, 10);
const json = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );

export class ReconciliationService extends LotSetupBase {
  constructor(
    staff: StaffAdminService,
    private readonly payments: Pick<PaymentService, 'applyProviderPayment'>,
    private readonly provider?: PaymentProvider,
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
      select: { paystackKobo: true, oursKobo: true },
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
      throw new ServiceUnavailableException(
        'Paystack couldn’t be reached. Nothing changed; try again later.',
      );
    }
    const { totals, exceptions } = matchDay(collected);
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'reconciliation:' + day}::text, 0))`;
        const row = await this.lockDay(tx, day);
        if (row.status === 'closed')
          throw blocked('This day is closed. Reopen it before checking again.');
        const opened = await this.store(tx, row, exceptions, startedAt);
        const saved = await this.recount(tx, row, {
          checkedAt: new Date(),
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
        return { row: saved, opened };
      },
      { timeout: 60000 },
    );
  }

  /**
   * Writes the problems found. Open ones are refreshed, ones no longer found
   * are cleared, explained ones stay explained unless the problem changed,
   * and a problem that comes back after being applied or cleared is opened
   * again. Anything dealt with after Paystack was read is left alone.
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
    for (const e of found) {
      const key = e.reference + '|' + e.kind;
      seen.add(key);
      const fields = {
        direction: e.direction,
        source: e.source,
        reason: e.reason.slice(0, 300),
        paystackKobo: e.paystackKobo,
        oursKobo: e.oursKobo,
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
        // Explained stays explained unless the problem itself changed.
        (prior.status !== 'explained' || prior.reason !== fields.reason)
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
    const fixed = rows.filter(
      (r) => r.status === 'open' && !seen.has(r.reference + '|' + r.kind),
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
   * second look. Closed days are skipped. A retry while a run is still going
   * waits for that run instead of starting another.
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
    // The worker retries the whole run with backoff.
    if (failed)
      throw new ServiceUnavailableException(
        'Paystack reconciliation couldn’t finish. It will retry.',
      );
    return { checkedDays: [...days].sort(), mismatchCount };
  }

  private async viewer(tx: Tx, who: AuthIdentity) {
    const access = await this.staff.actor(tx, who, 'finance.read');
    return {
      canManage: access.permissions.includes('reconciliation.manage'),
      canReopen:
        access.user.role === 'admin' &&
        access.permissions.includes('reconciliation.manage'),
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
      closedBy: r.closedById ? (names.get(r.closedById) ?? 'Staff') : null,
      closedAt: r.closedAt?.toISOString() ?? null,
      closeNote: r.closeNote,
    };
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
        page.map((r) => r.closedById),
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
        ...can,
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
      // Open first ('open' > 'explained' > 'credited' > 'cleared').
      const rows = row
        ? await tx.reconciliationException.findMany({
            where: { day: row.day },
            orderBy: [{ status: 'desc' }, { id: 'asc' }],
            take: take + 1,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          })
        : [];
      const page = rows.slice(0, take);
      const names = await this.names(tx, [
        row?.closedById ?? null,
        ...page.map((e) => e.userId),
        ...page.map((e) => e.resolvedById),
      ]);
      const closed = row?.status === 'closed';
      return reconciliationDayDetailSchema.parse({
        summary: row ? this.summary(row, names) : null,
        exceptions: page.map((e) => ({
          id: e.id,
          reference: e.reference,
          direction: e.direction,
          source: e.source as ReconciliationSource,
          kind: e.kind as ReconciliationKind,
          reason: e.reason,
          paystackKobo:
            e.paystackKobo === null ? null : fromLedgerKobo(e.paystackKobo),
          oursKobo: e.oursKobo === null ? null : fromLedgerKobo(e.oursKobo),
          buyer: e.userId
            ? { id: e.userId, name: names.get(e.userId) ?? 'Buyer' }
            : null,
          status: e.status,
          note: e.note,
          resolvedBy: e.resolvedById
            ? (names.get(e.resolvedById) ?? 'Staff')
            : null,
          resolvedAt: e.resolvedAt?.toISOString() ?? null,
          canApply:
            can.canManage &&
            !closed &&
            e.status === 'open' &&
            e.direction === 'in' &&
            e.kind === 'missing_ours',
        })),
        nextCursor: rows.length > take ? (page.at(-1)?.id ?? null) : null,
        ...can,
        dayOver: day < lagosDay(),
      });
    });
  }

  /** Staff "Check again" for one day. */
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

  async explain(who: AuthIdentity, input: unknown) {
    const v = parseInput(reconciliationExplainSchema, input);
    return this.change(
      who,
      v,
      'reconciliation',
      'explained',
      async (tx) => {
        const { day, row } = await this.lockException(tx, v.id);
        if (row.status !== 'open')
          throw blocked('This was already dealt with. Reload the page.');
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
        await this.recount(tx, day);
        return {
          result: { id: row.id, message: 'Marked as explained.' },
          before: { status: row.status },
          after: { status: 'explained', note: v.note },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.explained',
      },
    );
  }

  /**
   * Applies Paystack's verified record for money that never reached us:
   * the same path as the webhook, so it credits at most once however often
   * it is pressed, from however many tabs. The day and the item stay locked
   * while money moves, so nobody can explain the item, close the day or store
   * an older check over it in the meantime.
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
            'Paystack’s record doesn’t match what was expected here, so nothing was applied. Check it, then mark it as explained.',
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
          return {
            result: { id: row.id, message },
            before: { status: row.status },
            after: { status: row.status, message },
          };
        }
        await tx.reconciliationException.update({
          where: { id: row.id },
          data: {
            status: 'credited',
            note: 'Applied from Paystack’s verified record.',
            resolvedById: who.user.id,
            resolvedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        await this.recount(tx, day);
        return {
          result: {
            id: row.id,
            message:
              row.source === 'topup'
                ? 'Applied. The buyer’s wallet now has this payment, less the fee shown when they paid.'
                : 'Applied. The payment now counts as received.',
          },
          before: { status: row.status },
          after: { status: 'credited' },
        };
      },
      {
        permission: 'reconciliation.manage',
        auditAction: 'reconciliation.applied',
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
            `${counted.openExceptions} ${counted.openExceptions === 1 ? 'item still needs' : 'items still need'} to be applied or explained first.`,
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
        if (access.user.role !== 'admin')
          throw new ForbiddenException(
            'Only an admin can reopen a closed day.',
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
            updatedAt: new Date(),
          },
        });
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
