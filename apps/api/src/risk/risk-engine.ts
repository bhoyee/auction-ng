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
    session: { id: string; deviceHash: string };
  },
): Promise<{ hold: boolean; signOut: boolean }> {
  const { row, session } = input;
  const userId = row.userId;
  const rules = await riskRules(tx);
  let hold = false,
    signOut = false;

  const state = await tx.riskAccountState.findUnique({ where: { userId } });
  if (state?.withdrawalsHeldAt) hold = true;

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
        await holdAccountWithdrawals(
          tx,
          userId,
          RISK_RULE_INFO.account_takeover.label,
          flagId,
        );
      }
    }
  }

  // Money in and out without buying.
  const money = rules.money_in_out;
  if (money.enabled) {
    const since = new Date(
      Date.now() - (money.params.windowDays ?? 30) * 86_400_000,
    );
    const [topups, paid, earlier, bids] = await Promise.all([
      tx.payment.aggregate({
        where: { userId, status: 'credited', verifiedAt: { gte: since } },
        _sum: { creditKobo: true },
      }),
      // Only items paid from the wallet use topped-up money; a card-paid Buy
      // Now must not make a top-up look spent. A refunded item still counts
      // as bought, so withdrawing the refund goes through (owner 2026-11-30).
      tx.invoice.aggregate({
        where: {
          userId,
          status: { in: ['paid', 'refunded'] },
          paidAt: { gte: since },
          OR: [{ purchase: null }, { purchase: { method: 'wallet' } }],
        },
        _sum: { totalKobo: true },
      }),
      tx.withdrawal.aggregate({
        where: {
          userId,
          id: { not: row.id },
          confirmedAt: { gte: since },
          status: { in: ACTIVE_WITHDRAWAL },
        },
        _sum: { amountKobo: true },
      }),
      tx.bid.count({ where: { userId, createdAt: { gte: since } } }),
    ]);
    const toppedUp = topups._sum.creditKobo ?? 0n;
    const bought = paid._sum.totalKobo ?? 0n;
    const withdrawn = earlier._sum.amountKobo ?? 0n;
    const unspent = toppedUp - bought - withdrawn;
    const lowSpend =
      toppedUp > 0n &&
      bought * 100n < BigInt(money.params.spendPercent ?? 10) * toppedUp;
    if (lowSpend && unspent > 0n) {
      const evidence: Evidence = [
        {
          label: `Topped up (last ${money.params.windowDays} days)`,
          value: naira(toppedUp),
        },
        { label: 'Items bought', value: naira(bought) },
        { label: 'Earlier withdrawals', value: naira(withdrawn) },
        { label: 'Bids placed', value: String(bids) },
        { label: 'This withdrawal', value: naira(row.amountKobo) },
      ];
      const acts = money.action !== 'flag';
      if (bids > 0) {
        // Bidding without winning: let through the first times, then hold.
        const priorBidOnly = await tx.riskFlag.count({
          where: {
            userId,
            ruleKey: 'money_in_out',
            dedupeKey: { startsWith: 'money_in_out:bid:' },
            createdAt: {
              gte: new Date(
                Date.now() -
                  (money.params.bidOnlyWindowDays ?? 90) * 86_400_000,
              ),
            },
          },
        });
        const allowed = priorBidOnly < (money.params.bidOnlyAllowed ?? 2);
        const holdThis = acts && !allowed;
        await raiseFlag(tx, {
          userId,
          rule: 'money_in_out',
          severity: holdThis ? money.severity : 'low',
          dedupeKey: 'money_in_out:bid:' + row.id,
          autoAction: holdThis ? 'held' : 'none',
          withdrawalId: row.id,
          evidence: [
            ...evidence,
            {
              label: 'Bid-only withdrawals before this',
              value: String(priorBidOnly),
            },
          ],
        });
        if (holdThis) hold = true;
      } else {
        await raiseFlag(tx, {
          userId,
          rule: 'money_in_out',
          severity: money.severity,
          dedupeKey: 'money_in_out:' + row.id,
          autoAction: acts ? 'held' : 'none',
          withdrawalId: row.id,
          evidence,
        });
        if (acts) hold = true;
      }
    }
  }
  return { hold, signOut };
}
