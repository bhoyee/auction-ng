import { GoneException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { awaitingPickupStatuses, formatNaira } from '@auction-ng/shared';
import {
  supportTicketCheckSchema,
  type SupportCheckFinding,
} from '@auction-ng/shared';
import { isUnfinishedWithdrawal } from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { SUPPORT_CLEARED_MESSAGE } from './support-retention';

// Ticket check (owner-approved 2026-12-17): what our records show for the
// buyer on a ticket, in plain words, each linked to a playbook guide. It only
// reads. Staff decide what to do. It never shows why a wallet was frozen or
// why a withdrawal is being checked, so nobody needs risk.read to use it.

const RECENT_MS = 7 * 24 * 60 * 60_000;
const lagos = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const when = (at: Date) => lagos.format(at) + ' WAT';
const naira = (kobo: bigint) => formatNaira(Number(kobo));

/** Everything the check reads, gathered with a fixed number of queries. */
export interface TicketFacts {
  now: Date;
  buyer: {
    status: string;
    suspendedUntil: Date | null;
    emailVerified: boolean;
    emailStatus: string;
  };
  lockedUntil: Date | null;
  walletFrozen: boolean;
  heldKobo: bigint;
  unmatched: { paystackKobo: bigint | null; createdAt: Date }[];
  lastPayment: {
    status: string;
    amountKobo: bigint;
    createdAt: Date;
    checkoutCancelledAt: Date | null;
  } | null;
  withdrawal: {
    status: string;
    amountKobo: bigint;
    createdAt: Date;
    expiresAt: Date;
    attempts: number;
    processingIssue: string | null;
  } | null;
  pickups: number;
  purchase: { expiresAt: Date } | null;
  topUpsOn: boolean;
  withdrawalsOn: boolean;
  /** Last pause-all or resume-all command: operation and whether it finished. */
  pause: { operation: string; status: string } | null;
}

const withdrawalStage: Record<string, string> = {
  draft: 'started but not confirmed with the email code yet',
  review: 'waiting for finance to check it',
  id_requested: 'waiting for the buyer to send ID',
  queued: 'approved and waiting to be sent',
  processing: 'being sent to the bank',
  pending: 'sent; waiting for the bank to confirm',
};

/** Pure: facts in, findings out. Most urgent first. */
export function ticketFindings(f: TicketFacts): SupportCheckFinding[] {
  const out: SupportCheckFinding[] = [];
  const add = (
    id: string,
    tone: SupportCheckFinding['tone'],
    text: string,
    guide: SupportCheckFinding['guide'],
  ) => out.push({ id, tone, text, guide });
  const { buyer, now } = f;

  if (f.pause?.operation === 'pause_all')
    add(
      'bidding-paused',
      'red',
      'Bidding is paused for everyone.',
      'bidding-paused',
    );
  else if (
    f.pause?.operation === 'resume_all' &&
    f.pause.status !== 'completed'
  )
    add(
      'bidding-resuming',
      'yellow',
      'Bidding is being resumed for everyone.',
      'bidding-paused',
    );
  if (!f.topUpsOn)
    add(
      'top-ups-paused',
      'red',
      'New top-ups are paused for everyone.',
      'top-ups-paused',
    );
  if (!f.withdrawalsOn)
    add(
      'withdrawals-paused',
      'red',
      'New withdrawals are paused for everyone.',
      'top-ups-paused',
    );

  for (const [i, u] of f.unmatched.entries())
    add(
      i ? `unmatched-${i}` : 'unmatched',
      'red',
      `Paystack received ${u.paystackKobo === null ? 'a payment' : naira(u.paystackKobo)} on ${when(u.createdAt)} that isn’t in the wallet yet. Finance must check it.`,
      'top-up-missing',
    );
  if (buyer.status === 'suspended')
    add(
      'suspended',
      'red',
      buyer.suspendedUntil && buyer.suspendedUntil > now
        ? `Account suspended until ${when(buyer.suspendedUntil)}.`
        : 'Account suspended.',
      'account-suspended',
    );
  else if (buyer.status !== 'active')
    add('closed', 'grey', 'This account is closed.', null);
  if (f.walletFrozen)
    add(
      'wallet-frozen',
      'red',
      'Wallet frozen by staff. Only an admin can lift it.',
      null,
    );
  if (f.lockedUntil && f.lockedUntil > now)
    add(
      'sign-in-locked',
      'red',
      `Sign-in is locked until ${when(f.lockedUntil)} after wrong passwords.`,
      'sign-in-locked',
    );
  if (buyer.emailStatus === 'bounced')
    add(
      'email-bounced',
      'red',
      'Our emails to this buyer bounce, so codes can’t reach them.',
      'no-email-code',
    );
  else if (buyer.emailStatus === 'complained')
    add(
      'email-spam',
      'red',
      'The buyer marked our email as spam, so we no longer email them.',
      'no-email-code',
    );
  if (!buyer.emailVerified)
    add(
      'email-unverified',
      'yellow',
      'Email not verified, so the buyer can’t bid yet.',
      'no-email-code',
    );

  const w = f.withdrawal;
  if (w && isUnfinishedWithdrawal(w, now)) {
    const stage =
      w.processingIssue && ['queued', 'processing'].includes(w.status)
        ? 'held up at the transfer step; finance is looking at it'
        : (withdrawalStage[w.status] ?? 'in progress');
    add(
      'withdrawal',
      w.status === 'id_requested' || w.processingIssue ? 'yellow' : 'grey',
      `Withdrawal of ${naira(w.amountKobo)} from ${when(w.createdAt)}: ${stage}.`,
      'withdrawal-waiting',
    );
  } else if (
    w &&
    ['failed', 'reversed', 'rejected'].includes(w.status) &&
    now.getTime() - w.createdAt.getTime() < RECENT_MS
  )
    add(
      'withdrawal-returned',
      'yellow',
      `Withdrawal of ${naira(w.amountKobo)} from ${when(w.createdAt)} didn’t go through. Check the wallet balance with the buyer.`,
      'withdrawal-returned',
    );

  const p = f.lastPayment;
  if (p && now.getTime() - p.createdAt.getTime() < RECENT_MS) {
    if (p.status === 'credited')
      add(
        'top-up',
        'green',
        `Last top-up: ${naira(p.amountKobo)} added on ${when(p.createdAt)}.`,
        'top-up-missing',
      );
    else if (p.status === 'failed')
      add(
        'top-up',
        'grey',
        `Last top-up of ${naira(p.amountKobo)} on ${when(p.createdAt)} failed.`,
        'card-problem',
      );
    else if (!p.checkoutCancelledAt)
      add(
        'top-up',
        'yellow',
        `Top-up of ${naira(p.amountKobo)} started on ${when(p.createdAt)} but not confirmed by Paystack.`,
        'top-up-missing',
      );
  }
  if (f.purchase)
    add(
      'buy-now',
      'yellow',
      `A Buy Now payment is in progress. The item is held until ${when(f.purchase.expiresAt)}.`,
      'buy-now',
    );
  if (f.heldKobo > 0n)
    add(
      'held',
      'grey',
      `${naira(f.heldKobo)} is held for bids, Buy Now or a withdrawal.`,
      'held-money',
    );
  if (f.pickups)
    add(
      'pickup',
      'grey',
      `${f.pickups} paid ${f.pickups === 1 ? 'item is' : 'items are'} waiting for pickup.`,
      'pickup',
    );

  if (!out.length)
    add(
      'clear',
      'green',
      'Nothing unusual in our records for this buyer.',
      null,
    );
  return out.slice(0, 16);
}

export class SupportTicketCheck {
  constructor(
    private readonly ledger: LedgerService,
    private readonly pauseNamespace: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async check(who: AuthIdentity, id: string) {
    if (!z.uuid().safeParse(id).success) throw new NotFoundException();
    const now = this.now();
    const facts = await this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, who.user.id, 'support.manage');
      const c = await tx.supportConversation.findUnique({
        where: { id },
        select: {
          anonymisedAt: true,
          buyer: {
            select: {
              id: true,
              status: true,
              suspendedUntil: true,
              emailVerifiedAt: true,
              emailStatus: true,
              emailHash: true,
              wallet: { select: { id: true } },
            },
          },
        },
      });
      if (!c) throw new NotFoundException('Ticket not found.');
      const { buyer } = c;
      if (!buyer || c.anonymisedAt)
        throw new GoneException(SUPPORT_CLEARED_MESSAGE);
      const walletId = buyer.wallet?.id ?? null;
      const [
        lock,
        freeze,
        unmatched,
        lastPayment,
        withdrawal,
        pickups,
        purchase,
        controls,
        pause,
      ] = await Promise.all([
        buyer.emailHash
          ? tx.buyerSignInGuard.findFirst({
              where: { emailHash: buyer.emailHash, lockedUntil: { gt: now } },
              orderBy: { lockedUntil: 'desc' },
              select: { lockedUntil: true },
            })
          : null,
        walletId
          ? tx.walletFreeze.findFirst({
              where: { walletId, unfrozenAt: null },
              select: { id: true },
            })
          : null,
        tx.reconciliationException.findMany({
          where: {
            userId: buyer.id,
            kind: 'missing_ours',
            direction: 'in',
            status: 'open',
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 3,
          select: { paystackKobo: true, createdAt: true },
        }),
        tx.payment.findFirst({
          where: { userId: buyer.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            status: true,
            amountKobo: true,
            createdAt: true,
            checkoutCancelledAt: true,
          },
        }),
        tx.withdrawal.findFirst({
          where: { userId: buyer.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            status: true,
            amountKobo: true,
            createdAt: true,
            expiresAt: true,
            attempts: true,
            processingIssue: true,
          },
        }),
        tx.fulfilment.count({
          where: {
            userId: buyer.id,
            type: 'pickup',
            collectedAt: null,
            status: { in: [...awaitingPickupStatuses] },
            invoice: { status: 'paid' },
          },
        }),
        tx.purchase.findFirst({
          where: {
            userId: buyer.id,
            status: 'pending',
            expiresAt: { gt: now },
          },
          orderBy: { expiresAt: 'desc' },
          select: { expiresAt: true },
        }),
        tx.walletControls.findUnique({ where: { id: 1 } }),
        tx.auctionPauseCommand.findFirst({
          where: { namespace: this.pauseNamespace },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { operation: true, status: true },
        }),
      ]);
      let heldKobo = 0n;
      if (walletId)
        try {
          heldKobo = (await this.ledger.readBalances(tx, walletId)).heldKobo;
        } catch {
          // A wallet that doesn't reconcile shows no held line here; the
          // buyer page says why.
        }
      return {
        now,
        buyer: {
          status: buyer.status,
          suspendedUntil: buyer.suspendedUntil,
          emailVerified: buyer.emailVerifiedAt !== null,
          emailStatus: buyer.emailStatus,
        },
        lockedUntil: lock?.lockedUntil ?? null,
        walletFrozen: freeze !== null,
        heldKobo,
        unmatched,
        lastPayment,
        withdrawal,
        pickups,
        purchase,
        topUpsOn: controls?.depositsEnabled ?? true,
        withdrawalsOn: controls?.withdrawalsEnabled ?? true,
        pause,
      } satisfies TicketFacts;
    });
    return supportTicketCheckSchema.parse({
      checkedAt: now.toISOString(),
      findings: ticketFindings(facts),
    });
  }
}
