import { randomUUID } from 'node:crypto';
import {
  formatNaira,
  fromLedgerKobo,
  RISK_RULE_INFO,
  RISK_RULE_KEYS,
  riskRuleParams,
  type RiskAction,
  type RiskRuleKey,
  type RiskSeverity,
} from '@auction-ng/shared';
import type { Prisma, Withdrawal } from '../generated/prisma/client';
import { encryptPii } from '../security/pii';
import { riskyWithdrawal } from '../session-risk/session-risk';

type Tx = Prisma.TransactionClient;
export type ActiveRule = {
  key: RiskRuleKey;
  enabled: boolean;
  severity: RiskSeverity;
  action: RiskAction;
  params: Record<string, number>;
};
export type Evidence = { label: string; value: string }[];

const DEFAULT_SEVERITY: Record<RiskRuleKey, RiskSeverity> = {
  account_takeover: 'high',
  money_in_out: 'high',
  linked_suspended: 'high',
  linked_same_lot: 'high',
  many_accounts_device: 'medium',
  bid_cancellations: 'low',
  refunds_disputes: 'low',
};
const DEFAULT_ACTION: Record<RiskRuleKey, RiskAction> = {
  account_takeover: 'hold_withdrawals',
  money_in_out: 'hold_withdrawals',
  linked_suspended: 'suspend',
  linked_same_lot: 'flag',
  many_accounts_device: 'flag',
  bid_cancellations: 'flag',
  refunds_disputes: 'flag',
};

/** Rules as stored, falling back to the owner-approved defaults per rule. */
export async function riskRules(
  tx: Tx,
): Promise<Record<RiskRuleKey, ActiveRule>> {
  const rows = await tx.riskRule.findMany();
  const out = {} as Record<RiskRuleKey, ActiveRule>;
  for (const key of RISK_RULE_KEYS) {
    const row = rows.find((r) => r.key === key);
    out[key] = {
      key,
      enabled: row?.enabled ?? true,
      severity:
        (row?.severity as RiskSeverity | undefined) ?? DEFAULT_SEVERITY[key],
      action: (row?.action as RiskAction | undefined) ?? DEFAULT_ACTION[key],
      params: riskRuleParams(key, row?.params),
    };
  }
  return out;
}

/**
 * Records one flag per problem (the dedupe key makes retries harmless).
 * High flags also queue an admin notice: in the dashboard bell and by email.
 */
export async function raiseFlag(
  tx: Tx,
  flag: {
    userId: string;
    rule: RiskRuleKey;
    severity: RiskSeverity;
    dedupeKey: string;
    autoAction: 'none' | 'held' | 'suspended';
    evidence: Evidence;
    relatedUserIds?: string[];
    withdrawalId?: string;
  },
) {
  const id = randomUUID();
  const created = await tx.riskFlag.createMany({
    skipDuplicates: true,
    data: [
      {
        id,
        userId: flag.userId,
        ruleKey: flag.rule,
        severity: flag.severity,
        autoAction: flag.autoAction,
        dedupeKey: flag.dedupeKey,
        relatedUserIds: flag.relatedUserIds ?? [],
        withdrawalId: flag.withdrawalId ?? null,
        evidenceCiphertext: encryptPii(JSON.stringify(flag.evidence), 'risk'),
      },
    ],
  });
  if (!created.count) return null;
  if (flag.severity === 'high')
    await tx.staffActivityEvent.createMany({
      skipDuplicates: true,
      data: [{ sourceKey: 'risk.flag:' + id, kind: 'risk.flag', entityId: id }],
    });
  return id;
}

/**
 * Moves a buyer's not-yet-sent withdrawals back to review, so a suspended or
 * held account never pays out automatically. The conditional update is the
 * same compare-and-set the transfer worker uses to claim a withdrawal, so a
 * withdrawal is either claimed for sending or held, never both.
 */
export async function holdQueuedWithdrawals(tx: Tx, userId: string) {
  return tx.withdrawal.updateMany({
    where: { userId, status: 'queued', attemptedAt: null },
    data: { status: 'review' },
  });
}

/** Holds every future withdrawal until staff release the account. */
export async function holdAccountWithdrawals(
  tx: Tx,
  userId: string,
  reason: string,
  flagId: string | null,
) {
  await tx.riskAccountState.upsert({
    where: { userId },
    create: {
      userId,
      withdrawalsHeldAt: new Date(),
      withdrawalsHeldReason: reason,
      withdrawalsHeldFlagId: flagId,
    },
    update: {
      withdrawalsHeldAt: new Date(),
      withdrawalsHeldReason: reason,
      withdrawalsHeldFlagId: flagId,
      updatedAt: new Date(),
    },
  });
  await holdQueuedWithdrawals(tx, userId);
}

const naira = (kobo: bigint) => formatNaira(fromLedgerKobo(kobo));
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const ACTIVE_WITHDRAWAL = [
  'review',
  'id_requested',
  'queued',
  'processing',
  'pending',
  'success',
];

/**
 * Checks a withdrawal at the moment the buyer confirms it (owner decision
 * 2026-11-30: no waiting; the window is only how far back the check looks).
 * Runs inside the confirmation transaction, after the buyer, session and
 * wallet are locked. Returns whether this withdrawal must wait for review.
 */
export async function checkWithdrawal(
  tx: Tx,
  input: {
    row: Withdrawal;
    session: {
      id: string;
      deviceHash: string;
      familyId: string;
      userId: string;
      client: string;
    };
  },
): Promise<{
  hold: boolean;
  signOut: boolean;
  /** Why it waits, for Refunds and payouts (2026-12-04). */
  reasons: ('account_held' | 'risk_check' | 'unspent_topup')[];
}> {
  const { row, session } = input;
  const userId = row.userId;
  const rules = await riskRules(tx);
  let hold = false,
    signOut = false;
  const reasons: ('account_held' | 'risk_check' | 'unspent_topup')[] = [];

  const state = await tx.riskAccountState.findUnique({ where: { userId } });
  if (state?.withdrawalsHeldAt) {
    hold = true;
    reasons.push('account_held');
  }

  // Account takeover: a device new to this account, soon after a bank change.
  const takeover = rules.account_takeover;
  if (takeover.enabled) {
    const [first, change] = await Promise.all([
      tx.authSession.findFirst({
        where: { userId, deviceHash: session.deviceHash },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      tx.withdrawalBankChange.findFirst({
        where: {
          userId,
          status: 'complete',
          createdAt: { gte: ago(takeover.params.bankChangeHours ?? 24) },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);
    const newDevice =
      !first || first.createdAt >= ago(takeover.params.newDeviceHours ?? 24);
    if (newDevice && change) {
      const acts = takeover.action !== 'flag';
      const flagId = await raiseFlag(tx, {
        userId,
        rule: 'account_takeover',
        severity: takeover.severity,
        dedupeKey: 'account_takeover:' + row.id,
        autoAction: acts ? 'held' : 'none',
        withdrawalId: row.id,
        evidence: [
          {
            label: 'Device',
            value: first
              ? 'First used on this account ' + first.createdAt.toISOString()
              : 'Never used on this account before',
          },
          {
            label: 'Payout bank changed',
            value: change.createdAt.toISOString(),
          },
          { label: 'Withdrawal requested', value: naira(row.amountKobo) },
        ],
      });
      if (acts) {
        hold = true;
        signOut = true;
        reasons.push('risk_check');
        await holdAccountWithdrawals(
          tx,
          userId,
          RISK_RULE_INFO.account_takeover.label,
          flagId,
        );
      }
    }
  }

  // Money in and out without buying (owner 2026-12-03): follow each top-up;
  // shopping from before it arrived never makes it look spent.
  const money = rules.money_in_out;
  if (money.enabled) {
    const days = money.params.windowDays ?? 30;
    const since = new Date(Date.now() - days * 86_400_000);
    // Money that came into the wallet, at the time it arrived:
    // - credited top-ups;
    // - top-ups the ledger has credited but not yet marked credited (the
    //   ledger credit and the payment status are separate writes);
    // - Buy Now payments that arrived after the reservation ended, which
    //   stay in the wallet because the purchase never completed.
    const topups = await tx.$queryRaw<{ kobo: bigint; at: Date }[]>`
      SELECT p.credit_kobo AS kobo, p.verified_at AS at
        FROM payments p
       WHERE p.user_id = ${userId}::uuid AND p.status = 'credited'
         AND p.credit_kobo IS NOT NULL AND p.verified_at >= ${since}
      UNION ALL
      SELECT lt.amount_kobo, lt.created_at
        FROM payments p
        JOIN ledger_transactions lt ON lt.idempotency_key =
             'paystack:' || encode(sha256(convert_to(p.provider_ref, 'UTF8')), 'hex')
       WHERE p.user_id = ${userId}::uuid AND p.status <> 'credited'
         AND lt.operation = 'topup' AND lt.amount_kobo IS NOT NULL
         AND lt.created_at >= ${since}
      UNION ALL
      SELECT lt.amount_kobo, lt.created_at
        FROM purchases pu
        JOIN ledger_transactions lt
          ON lt.idempotency_key = 'purchase:credit:' || pu.id::text
       WHERE pu.user_id = ${userId}::uuid AND pu.invoice_id IS NULL
         AND lt.operation = 'topup' AND lt.amount_kobo IS NOT NULL
         AND lt.created_at >= ${since}`;
    const firstIn = topups.reduce<Date | null>(
      (min, t) => (!min || t.at < min ? t.at : min),
      null,
    );
    if (firstIn) {
      const [paid, earlier] = await Promise.all([
        // Only items paid from the wallet use topped-up money; a card-paid
        // Buy Now must not make a top-up look spent. A refunded item still
        // counts as bought, so withdrawing the refund goes through
        // (owner 2026-11-30).
        tx.invoice.findMany({
          where: {
            userId,
            status: { in: ['paid', 'refunded'] },
            paidAt: { gte: firstIn },
            OR: [{ purchase: null }, { purchase: { method: 'wallet' } }],
          },
          select: { totalKobo: true, paidAt: true },
        }),
        // Money already paid out (or released by staff) is not counted twice.
        tx.withdrawal.findMany({
          where: {
            userId,
            id: { not: row.id },
            confirmedAt: { gte: firstIn },
            status: { in: ACTIVE_WITHDRAWAL },
          },
          select: { amountKobo: true, confirmedAt: true },
        }),
      ]);
      const events: TopupEvent[] = [];
      let toppedUp = 0n,
        bought = 0n;
      for (const t of topups) {
        toppedUp += t.kobo;
        events.push({ kind: 'in', at: t.at, kobo: t.kobo });
      }
      for (const i of paid)
        if (i.paidAt) {
          bought += i.totalKobo;
          events.push({ kind: 'out', at: i.paidAt, kobo: i.totalKobo });
        }
      for (const w of earlier)
        if (w.confirmedAt)
          events.push({ kind: 'out', at: w.confirmedAt, kobo: w.amountKobo });
      const unspent = unspentTopupKobo(events);
      if (unspent > 0n) {
        const acts = money.action !== 'flag';
        await raiseFlag(tx, {
          userId,
          rule: 'money_in_out',
          severity: money.severity,
          dedupeKey: 'money_in_out:' + row.id,
          autoAction: acts ? 'held' : 'none',
          withdrawalId: row.id,
          evidence: [
            { label: 'Unspent top-up money', value: naira(unspent) },
            { label: `Topped up (last ${days} days)`, value: naira(toppedUp) },
            { label: 'Items bought since the top-up', value: naira(bought) },
            { label: 'This withdrawal', value: naira(row.amountKobo) },
          ],
        });
        if (acts) {
          hold = true;
          reasons.push('unspent_topup');
        }
      }
    }
  }

  // Session risk (2026-12-16): the sign-in itself behaved oddly today.
  if (takeover.enabled) {
    const evidence = await riskyWithdrawal(tx, session, Date.now());
    if (evidence) {
      hold = true;
      if (!reasons.includes('risk_check')) reasons.push('risk_check');
    }
    if (evidence && evidence !== 'failed')
      await raiseFlag(tx, {
        userId,
        rule: 'account_takeover',
        severity: takeover.severity,
        dedupeKey: 'session_risk:' + row.id,
        autoAction: 'held',
        withdrawalId: row.id,
        evidence: [
          ...evidence,
          { label: 'Withdrawal requested', value: naira(row.amountKobo) },
        ],
      });
  }
  return { hold, signOut, reasons };
}

export type TopupEvent = { kind: 'in' | 'out'; at: Date; kobo: bigint };
/**
 * Topped-up money not yet used, following events in time order: a top-up
 * adds, an item bought or a withdrawal takes away, never below zero. On the
 * same moment the top-up comes first, so it counts as spent.
 */
export function unspentTopupKobo(events: readonly TopupEvent[]): bigint {
  let fresh = 0n;
  for (const e of [...events].sort(
    (a, b) =>
      a.at.getTime() - b.at.getTime() ||
      (a.kind === b.kind ? 0 : a.kind === 'in' ? -1 : 1),
  ))
    fresh =
      e.kind === 'in' ? fresh + e.kobo : fresh > e.kobo ? fresh - e.kobo : 0n;
  return fresh;
}
