import { createHash } from 'node:crypto';
import { RISK_RULE_INFO, type RiskRuleKey } from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import { LedgerService } from '../ledger/ledger-service';
import {
  holdAccountWithdrawals,
  holdQueuedWithdrawals,
  raiseFlag,
  riskRules,
  type ActiveRule,
} from './risk-engine';

type Tx = Prisma.TransactionClient;
type Fence = (tx: Tx, userId: string) => Promise<void>;
type Source = 'sessions' | 'bids' | 'cancellations' | 'refunds' | 'disputes';
const BATCH = 200;
const short = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 32);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
// Rows newer than this are left for the next run: they may still be
// committing. Bids carry their acceptance time but are saved by the stream
// worker afterwards, so they get a wide margin.
const SETTLE_MS: Record<Source, number> = {
  sessions: 120_000,
  bids: 15 * 60_000,
  cancellations: 120_000,
  refunds: 120_000,
  disputes: 120_000,
};

/**
 * Fraud and risk, part 2 (owner decisions 2026-11-30): runs every minute
 * from the worker over new sign-ins, bids, approved bid cancellations,
 * refund requests and disputes. Each item is checked in its own
 * transaction, so one failure never blocks the rest; sign-in, bidding and
 * refunds themselves never wait on these checks.
 */
export class RiskScanService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly fence: Fence,
    /** Tests settle immediately; production waits for late commits. */
    private readonly settleMs: Partial<Record<Source, number>> = {},
  ) {}

  async scan() {
    const report: Record<Source, number> = {
      sessions: 0,
      bids: 0,
      cancellations: 0,
      refunds: 0,
      disputes: 0,
    };
    // One scan at a time across API processes: an idle transaction holds the
    // lock for the scan and releases it if the process dies.
    await this.ledger.db.$transaction(
      async (lock) => {
        const [got] = await lock.$queryRaw<{ ok: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(531, 77) AS ok`;
        if (!got?.ok) return;
        const deadline = Date.now() + 40_000;
        report.sessions = await this.sessions(deadline);
        report.bids = await this.bids(deadline);
        report.cancellations = await this.cancellations(deadline);
        report.refunds = await this.refundSource('refunds', deadline);
        report.disputes = await this.refundSource('disputes', deadline);
      },
      { timeout: 55_000, maxWait: 5_000 },
    );
    return report;
  }

  private async cursor(source: Source) {
    const row = await this.ledger.db.riskScanCursor.findUnique({
      where: { source },
    });
    return {
      lastAt: row?.lastAt ?? new Date(),
      lastId: row?.lastId ?? '00000000-0000-0000-0000-000000000000',
      settled: new Date(
        Date.now() - (this.settleMs[source] ?? SETTLE_MS[source]),
      ),
    };
  }
  /** Moves a source's position forward only, never back. */
  private async advance(source: Source, lastAt: Date, lastId: string) {
    await this.ledger.db.$executeRaw`
      UPDATE risk_scan_cursors SET last_at = ${lastAt}, last_id = ${lastId}::uuid,
        updated_at = CURRENT_TIMESTAMP
      WHERE source = ${source}
        AND (last_at, last_id) < (${lastAt}, ${lastId}::uuid)`;
  }
  /** Checks each new key once per batch, stopping cleanly at the deadline. */
  private async process<R extends { id: string; at: Date }>(
    source: Source,
    rows: R[],
    deadline: number,
    key: (row: R) => string | null,
    work: (row: R) => (tx: Tx) => Promise<void>,
  ) {
    const seen = new Set<string>();
    let last: R | undefined;
    for (const row of rows) {
      if (Date.now() > deadline) break;
      const k = key(row);
      if (k && !seen.has(k)) {
        seen.add(k);
        await this.each(source + ' ' + row.id, work(row));
      }
      last = row;
    }
    if (last) await this.advance(source, last.at, last.id);
    return rows.length;
  }
  private async each(label: string, work: (tx: Tx) => Promise<void>) {
    try {
      await this.ledger.db.$transaction(work, { timeout: 30000 });
    } catch (error) {
      console.error('Risk scan item failed', {
        item: label,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /** Acts on a buyer for a rule: same fence, holds and sign-out as staff. */
  private async act(
    tx: Tx,
    rule: ActiveRule,
    userId: string,
    flagId: string | null,
  ) {
    if (rule.action === 'flag') return;
    if (rule.action === 'hold_withdrawals') {
      await holdAccountWithdrawals(
        tx,
        userId,
        RISK_RULE_INFO[rule.key].label,
        flagId,
      );
      return;
    }
    const active = async () => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { status: true, role: true },
      });
      return user?.role === 'buyer' && user.status === 'active';
    };
    // Already suspended (or not a buyer): leave their view-only session alone.
    if (!(await active())) return;
    await this.fence(tx, userId);
    if (!(await active())) return;
    await tx.user.update({
      where: { id: userId },
      data: { status: 'suspended' },
    });
    await holdQueuedWithdrawals(tx, userId);
    await tx.riskAccountState.upsert({
      where: { userId },
      create: { userId, suspendedByRule: rule.key },
      update: { suspendedByRule: rule.key, updatedAt: new Date() },
    });
    await tx.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  private autoAction(rule: ActiveRule) {
    return rule.action === 'suspend'
      ? 'suspended'
      : rule.action === 'hold_withdrawals'
        ? 'held'
        : 'none';
  }

  private async sessions(deadline: number) {
    const from = await this.cursor('sessions');
    const rows = await this.ledger.db.$queryRaw<
      {
        id: string;
        user_id: string;
        device_hash: string;
        at: Date;
        role: string;
      }[]
    >`SELECT s.id, s.user_id, s.device_hash, s.created_at AS at, u.role
      FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE (s.created_at, s.id) > (${from.lastAt}, ${from.lastId}::uuid)
        AND s.created_at <= ${from.settled}
      ORDER BY s.created_at, s.id LIMIT ${BATCH}`;
    return this.process(
      'sessions',
      rows,
      deadline,
      (r) => (r.role === 'buyer' ? r.user_id + ':' + r.device_hash : null),
      (r) => (tx) => this.checkDevice(tx, r.user_id, r.device_hash),
    );
  }

  async checkDevice(tx: Tx, userId: string, deviceHash: string) {
    const rules = await riskRules(tx);
    const linked = rules.linked_suspended;
    if (linked.enabled) {
      const me = await tx.user.findUnique({
        where: { id: userId },
        select: { status: true },
      });
      if (me?.status === 'active') {
        const others = await tx.$queryRaw<{ user_id: string }[]>`
          SELECT DISTINCT o.user_id FROM auth_sessions o
          JOIN users u ON u.id = o.user_id
          WHERE o.device_hash = ${deviceHash} AND o.user_id <> ${userId}::uuid
            AND u.role = 'buyer' AND u.status = 'suspended'
          ORDER BY o.user_id LIMIT 20`;
        const ids = others.map((o) => o.user_id);
        if (ids.length) {
          const flagId = await raiseFlag(tx, {
            userId,
            rule: 'linked_suspended',
            severity: linked.severity,
            dedupeKey: `linked_suspended:${userId}:${short(ids.join(','))}`,
            autoAction: this.autoAction(linked),
            relatedUserIds: ids,
            evidence: [
              {
                label: 'Signed in on a device used by',
                value: `${ids.length} suspended ${ids.length === 1 ? 'account' : 'accounts'}`,
              },
            ],
          });
          if (flagId) await this.act(tx, linked, userId, flagId);
        }
      } else if (me?.status === 'suspended') {
        // A suspended buyer (signing in view-only) on a shared device links
        // the active buyers already on it.
        const active = await tx.$queryRaw<{ user_id: string }[]>`
          SELECT DISTINCT o.user_id FROM auth_sessions o
          JOIN users u ON u.id = o.user_id
          WHERE o.device_hash = ${deviceHash} AND o.user_id <> ${userId}::uuid
            AND u.role = 'buyer' AND u.status = 'active'
          ORDER BY o.user_id LIMIT 20`;
        for (const { user_id: other } of active) {
          const flagId = await raiseFlag(tx, {
            userId: other,
            rule: 'linked_suspended',
            severity: linked.severity,
            dedupeKey: `linked_suspended:${other}:${short(userId)}`,
            autoAction: this.autoAction(linked),
            relatedUserIds: [userId],
            evidence: [
              {
                label: 'A suspended account signed in on this buyer’s device',
                value: '1 suspended account',
              },
            ],
          });
          if (flagId) await this.act(tx, linked, other, flagId);
        }
      }
    }
    const many = rules.many_accounts_device;
    if (many.enabled) {
      const users = await tx.$queryRaw<{ user_id: string }[]>`
        SELECT DISTINCT s.user_id FROM auth_sessions s
        JOIN users u ON u.id = s.user_id AND u.role = 'buyer'
        WHERE s.device_hash = ${deviceHash}
          AND s.created_at >= ${daysAgo(many.params.windowDays ?? 90)}
        ORDER BY s.user_id LIMIT 50`;
      if (users.length >= (many.params.accounts ?? 3)) {
        const related = users
          .map((u) => u.user_id)
          .filter((id) => id !== userId);
        const flagId = await raiseFlag(tx, {
          userId,
          rule: 'many_accounts_device',
          severity: many.severity,
          dedupeKey: `many_accounts_device:${short(deviceHash)}:${users.length}`,
          autoAction: this.autoAction(many),
          relatedUserIds: related,
          evidence: [
            {
              label: 'Buyer accounts on this phone or browser',
              value: String(users.length),
            },
            {
              label: 'Looked back',
              value: `${many.params.windowDays ?? 90} days`,
            },
          ],
        });
        if (flagId) await this.act(tx, many, userId, flagId);
      }
    }
  }

  private async bids(deadline: number) {
    const from = await this.cursor('bids');
    const rows = await this.ledger.db.$queryRaw<
      { id: string; lot_id: string; at: Date }[]
    >`SELECT id, lot_id, created_at AS at FROM bids
      WHERE (created_at, id) > (${from.lastAt}, ${from.lastId}::uuid)
        AND created_at <= ${from.settled}
      ORDER BY created_at, id LIMIT ${BATCH}`;
    return this.process(
      'bids',
      rows,
      deadline,
      (r) => r.lot_id,
      (r) => (tx) => this.checkLot(tx, r.lot_id),
    );
  }

  async checkLot(tx: Tx, lotId: string) {
    const rule = (await riskRules(tx)).linked_same_lot;
    if (!rule.enabled) return;
    const since = daysAgo(90);
    const pairs = await tx.$queryRaw<{ a: string; b: string }[]>`
      WITH bidders AS (SELECT DISTINCT user_id FROM bids WHERE lot_id = ${lotId}::uuid),
      devices AS (
        SELECT DISTINCT s.user_id, s.device_hash FROM auth_sessions s
        JOIN bidders b ON b.user_id = s.user_id
        WHERE s.created_at >= ${since}
      )
      SELECT DISTINCT x.user_id AS a, y.user_id AS b
      FROM devices x JOIN devices y
        ON y.device_hash = x.device_hash AND x.user_id < y.user_id
      LIMIT 50`;
    if (!pairs.length) return;
    const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))].sort();
    const [first, ...rest] = ids;
    if (!first) return;
    const lot = await tx.lot.findUnique({
      where: { id: lotId },
      select: { lotNumber: true, title: true },
    });
    const flagId = await raiseFlag(tx, {
      userId: first,
      rule: 'linked_same_lot',
      severity: rule.severity,
      dedupeKey: `linked_same_lot:${lotId}:${short(ids.join(','))}`,
      autoAction: this.autoAction(rule),
      relatedUserIds: rest,
      evidence: [
        {
          label: 'Item',
          value: lot ? `${lot.lotNumber} · ${lot.title}` : lotId,
        },
        {
          label: 'Accounts sharing a phone or browser',
          value: String(ids.length),
        },
      ],
    });
    if (flagId) for (const id of ids) await this.act(tx, rule, id, flagId);
  }

  private async cancellations(deadline: number) {
    const from = await this.cursor('cancellations');
    const rows = await this.ledger.db.$queryRaw<
      { id: string; buyer_id: string; at: Date }[]
    >`SELECT id, buyer_id, updated_at AS at FROM bid_cancellation_approvals
      WHERE status = 'completed'
        AND (updated_at, id) > (${from.lastAt}, ${from.lastId}::uuid)
        AND updated_at <= ${from.settled}
      ORDER BY updated_at, id LIMIT ${BATCH}`;
    return this.process(
      'cancellations',
      rows,
      deadline,
      (r) => r.buyer_id,
      (r) => (tx) => this.checkCount(tx, 'bid_cancellations', r.buyer_id),
    );
  }

  private async refundSource(source: 'refunds' | 'disputes', deadline: number) {
    const from = await this.cursor(source);
    const rows =
      source === 'refunds'
        ? await this.ledger.db.$queryRaw<
            { id: string; buyer_id: string; at: Date }[]
          >`SELECT r.id, i.user_id AS buyer_id, r.created_at AS at
            FROM refund_requests r JOIN invoices i ON i.id = r.invoice_id
            WHERE (r.created_at, r.id) > (${from.lastAt}, ${from.lastId}::uuid)
              AND r.created_at <= ${from.settled}
            ORDER BY r.created_at, r.id LIMIT ${BATCH}`
        : await this.ledger.db.$queryRaw<
            { id: string; buyer_id: string; at: Date }[]
          >`SELECT d.conversation_id AS id, i.user_id AS buyer_id, d.created_at AS at
            FROM invoice_disputes d JOIN invoices i ON i.id = d.invoice_id
            WHERE (d.created_at, d.conversation_id) > (${from.lastAt}, ${from.lastId}::uuid)
              AND d.created_at <= ${from.settled}
            ORDER BY d.created_at, d.conversation_id LIMIT ${BATCH}`;
    return this.process(
      source,
      rows,
      deadline,
      (r) => r.buyer_id,
      (r) => (tx) => this.checkCount(tx, 'refunds_disputes', r.buyer_id),
    );
  }

  async checkCount(
    tx: Tx,
    key: Extract<RiskRuleKey, 'bid_cancellations' | 'refunds_disputes'>,
    buyerId: string,
  ) {
    const rule = (await riskRules(tx))[key];
    if (!rule.enabled) return;
    const since = daysAgo(rule.params.windowDays ?? 30);
    let total: number;
    if (key === 'bid_cancellations')
      total = await tx.bidCancellationApproval.count({
        where: { buyerId, status: 'completed', updatedAt: { gte: since } },
      });
    else {
      const [refunds, disputes] = await Promise.all([
        tx.refundRequest.count({
          where: { invoice: { userId: buyerId }, createdAt: { gte: since } },
        }),
        tx.invoiceDispute.count({
          where: { invoice: { userId: buyerId }, createdAt: { gte: since } },
        }),
      ]);
      total = refunds + disputes;
    }
    if (total <= (rule.params.count ?? 3)) return;
    await raiseFlag(tx, {
      userId: buyerId,
      rule: key,
      severity: rule.severity,
      dedupeKey: `${key}:${buyerId}:${total}`,
      autoAction: 'none',
      evidence: [
        {
          label:
            key === 'bid_cancellations'
              ? 'Approved bid cancellations'
              : 'Refund requests and disputes',
          value: String(total),
        },
        { label: 'Looked back', value: `${rule.params.windowDays ?? 30} days` },
      ],
    });
  }
}
