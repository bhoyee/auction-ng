import {
  formatNaira,
  fromLedgerKobo,
  type ReconciliationKind,
  type ReconciliationSource,
} from '@auction-ng/shared';

// Paystack reconciliation (Finance part 4, 2026-12-03): compares one
// reference as Paystack reports it with our own record of it. Pure, so every
// rule is table-tested; money is integer kobo throughout.

export type Direction = 'in' | 'out';

/** What Paystack says about one reference, after verifying it. */
export type PaystackSide =
  | {
      reference: string;
      direction: Direction;
      found: true;
      amountKobo: bigint;
      feeKobo: bigint | null;
      status: string;
      currency: string;
      domain: string;
      channel?: string;
      /** Money in to a virtual account: the buyer that account belongs to. */
      accountUserId?: string | null;
      /** That buyer's account was closed, or has no wallet to credit. */
      accountClosed?: boolean;
      recipientCode?: string;
    }
  | {
      reference: string;
      direction: Direction;
      found: false;
      /** Paystack couldn't be asked, as opposed to having no such record. */
      unavailable: boolean;
    };

/** Our record of one reference and whether the ledger agrees with it. */
export type OurSide = {
  reference: string;
  direction: Direction;
  source: ReconciliationSource;
  userId: string;
  /** done: credited or paid out; pending: not yet; failed: not paid. */
  status: 'done' | 'pending' | 'failed';
  amountKobo: bigint;
  feeKobo: bigint | null;
  /** Withdrawal fees are a ceiling: Paystack may charge less, never more. */
  feeIsMax?: boolean;
  channel?: string;
  recipientCode?: string | null;
  /** n/a when nothing should be in the ledger yet. */
  ledger: 'ok' | 'missing' | 'mismatch' | 'n/a';
  /** What the ledger actually credited the wallet, when it did. */
  ledgerKobo?: bigint | null;
};

export type MatchException = {
  reference: string;
  direction: Direction;
  source: ReconciliationSource;
  kind: ReconciliationKind;
  reason: string;
  paystackKobo: bigint | null;
  paystackFeeKobo: bigint | null;
  oursKobo: bigint | null;
  ledgerKobo: bigint | null;
  userId: string | null;
};

const naira = (kobo: bigint) => formatNaira(fromLedgerKobo(kobo));

/** Which part of the business a reference belongs to, from its shape. */
export function sourceOf(reference: string): ReconciliationSource {
  if (reference.startsWith('auction-buy-')) return 'buy_now';
  if (reference.startsWith('auction-storage-')) return 'storage';
  if (reference.startsWith('wd_')) return 'withdrawal';
  return 'topup';
}

const FAILED = new Set(['failed', 'reversed', 'abandoned']);

/** Null when the two sides agree; otherwise the problem, in plain words. */
export function matchReference(
  paystack: PaystackSide | undefined,
  ours: OurSide | undefined,
): MatchException | null {
  const reference = paystack?.reference ?? ours?.reference;
  const direction = paystack?.direction ?? ours?.direction;
  if (!reference || !direction) return null;
  const found = paystack?.found ? paystack : undefined;
  const problem = (
    kind: ReconciliationKind,
    reason: string,
  ): MatchException => ({
    reference,
    direction,
    source: ours?.source ?? sourceOf(reference),
    kind,
    reason,
    paystackKobo: found ? found.amountKobo : null,
    paystackFeeKobo: found ? found.feeKobo : null,
    oursKobo: ours ? ours.amountKobo : null,
    ledgerKobo: ours?.ledgerKobo ?? null,
    userId: ours?.userId ?? found?.accountUserId ?? null,
  });

  if (paystack && !paystack.found) {
    if (paystack.unavailable)
      return problem(
        'other',
        'Paystack couldn’t confirm this right now. Check again later.',
      );
    // Paystack has never heard of it: only a problem if we think it was paid.
    return ours?.status === 'done'
      ? problem(
          'missing_paystack',
          direction === 'in'
            ? 'Recorded here as paid, but Paystack has no record of this payment.'
            : 'Recorded here as sent, but Paystack has no record of this transfer.',
        )
      : null;
  }
  if (!found) return null;

  const success = found.status === 'success';
  const failed = FAILED.has(found.status);

  if (!ours) {
    // Paid into a top-up account that no wallet owns (2026-12-05): nobody
    // can be credited, so the money goes back to the sender.
    if (
      success &&
      direction === 'in' &&
      found.channel === 'dedicated_nuban' &&
      (found.accountUserId === null || found.accountClosed)
    )
      return problem(
        'no_wallet',
        found.accountUserId === null
          ? 'Paid into a top-up account that isn’t linked to any wallet here.'
          : 'Paid into the top-up account of a closed account, so no wallet can take it.',
      );
    if (success)
      return problem(
        'missing_ours',
        direction === 'in'
          ? 'Paystack received this payment, but it isn’t recorded here.'
          : 'Paystack sent this transfer, but there’s no matching withdrawal here.',
      );
    if (!failed && direction === 'out')
      return problem(
        'other',
        'Paystack has a transfer in progress that isn’t recorded here.',
      );
    return null;
  }

  if (found.currency !== 'NGN' || found.domain !== 'test')
    return problem(
      'other',
      'Paystack shows a different currency or account mode.',
    );

  if (failed)
    return ours.status === 'done'
      ? direction === 'out'
        ? problem(
            'payout',
            'Paystack shows this transfer as failed or reversed, but it’s recorded here as paid.',
          )
        : problem(
            'missing_paystack',
            'Paystack shows this payment as failed, but the wallet was credited here.',
          )
      : null;

  if (!success)
    return problem(
      'other',
      'Still in progress at Paystack. It will be checked again.',
    );

  if (ours.status === 'failed')
    return direction === 'out'
      ? problem(
          'payout',
          'Paystack sent this transfer, but it’s recorded here as failed and the money went back to the wallet.',
        )
      : problem(
          'other',
          'Paystack shows this as successful, but it’s recorded here as not paid.',
        );
  if (ours.status === 'pending')
    return direction === 'in'
      ? problem(
          'missing_ours',
          'Paystack received this payment, but it hasn’t been applied here yet.',
        )
      : problem(
          'payout',
          'Paystack completed this transfer, but it’s still waiting to be confirmed here.',
        );

  if (found.amountKobo !== ours.amountKobo)
    return problem(
      'amount',
      `Amounts differ: Paystack ${naira(found.amountKobo)}, here ${naira(ours.amountKobo)}.`,
    );
  if (ours.feeKobo !== null) {
    if (found.feeKobo === null)
      return problem('amount', 'Paystack didn’t report its fee.');
    if (
      ours.feeIsMax
        ? found.feeKobo > ours.feeKobo
        : found.feeKobo !== ours.feeKobo
    )
      return problem(
        'amount',
        `Fees differ: Paystack ${naira(found.feeKobo)}, here ${naira(ours.feeKobo)}.`,
      );
  }
  if (ours.channel && found.channel !== ours.channel)
    return problem('other', 'Paid by a different method than recorded here.');
  if (found.accountUserId !== undefined && found.accountUserId !== ours.userId)
    return problem(
      'other',
      'Paid into a different buyer’s account number than recorded here.',
    );
  if (
    ours.recipientCode !== undefined &&
    found.recipientCode !== (ours.recipientCode ?? undefined)
  )
    return problem(
      'other',
      'Sent to a different bank account than recorded here.',
    );
  if (ours.ledger === 'missing')
    return problem(
      'missing_ours',
      'Recorded as paid, but the ledger has no entry for it.',
    );
  if (ours.ledger === 'mismatch')
    return problem('amount', 'The ledger entry doesn’t match this payment.');
  return null;
}

export type DayTotals = {
  paystackInCount: number;
  paystackInKobo: bigint;
  oursInKobo: bigint;
  paystackOutCount: number;
  paystackOutKobo: bigint;
  oursOutKobo: bigint;
};

/**
 * Matches every reference seen on a day. `listed` are the references
 * Paystack reported for the day, `window` the ones we recorded that day;
 * totals use only those, while matching uses everything known about each
 * reference, whichever day it landed on.
 */
export function matchDay(input: {
  paystack: readonly PaystackSide[];
  ours: readonly OurSide[];
  listed: ReadonlySet<string>;
  window: ReadonlySet<string>;
}): { totals: DayTotals; exceptions: MatchException[] } {
  const paystack = new Map(input.paystack.map((p) => [p.reference, p]));
  // A reference recorded twice (as a top-up and as a Buy Now payment, say)
  // is checked once, and the extra credits are reported as duplicates.
  const ours = new Map<string, OurSide>();
  const extra: OurSide[] = [];
  for (const o of input.ours)
    if (!ours.has(o.reference)) ours.set(o.reference, o);
    else extra.push(o);
  const totals: DayTotals = {
    paystackInCount: 0,
    paystackInKobo: 0n,
    oursInKobo: 0n,
    paystackOutCount: 0,
    paystackOutKobo: 0n,
    oursOutKobo: 0n,
  };
  for (const reference of input.listed) {
    const p = paystack.get(reference);
    if (!p?.found || p.status !== 'success') continue;
    if (p.direction === 'in') {
      totals.paystackInCount++;
      totals.paystackInKobo += p.amountKobo;
    } else {
      totals.paystackOutCount++;
      totals.paystackOutKobo += p.amountKobo;
    }
  }
  for (const reference of input.window) {
    const o = ours.get(reference);
    if (!o || o.status !== 'done') continue;
    if (o.direction === 'in') totals.oursInKobo += o.amountKobo;
    else totals.oursOutKobo += o.amountKobo;
  }
  const exceptions: MatchException[] = [];
  for (const o of extra) {
    if (o.status !== 'done' || o.direction !== 'in') continue;
    const p = paystack.get(o.reference);
    exceptions.push({
      reference: o.reference,
      direction: 'in',
      source: o.source,
      kind: 'duplicate',
      reason: 'This Paystack payment was credited more than once here.',
      paystackKobo: p?.found ? p.amountKobo : null,
      paystackFeeKobo: p?.found ? p.feeKobo : null,
      oursKobo: o.amountKobo,
      ledgerKobo: o.ledgerKobo ?? null,
      userId: o.userId,
    });
  }
  for (const reference of [
    ...new Set([...input.listed, ...input.window]),
  ].sort()) {
    const found = matchReference(paystack.get(reference), ours.get(reference));
    if (found) exceptions.push(found);
  }
  return { totals, exceptions };
}

/**
 * The amount an exception puts in doubt, for the "Unreconciled" total: the
 * difference when both sides have an amount and they differ, otherwise the
 * whole amount. A duplicate puts the extra credit in doubt.
 */
export function exceptionKobo(e: {
  paystackKobo: bigint | null;
  oursKobo: bigint | null;
  kind?: string;
}) {
  const { paystackKobo: p, oursKobo: o } = e;
  if (e.kind === 'duplicate') return o ?? 0n;
  if (p === null || o === null) return p ?? o ?? 0n;
  const difference = p > o ? p - o : o - p;
  return difference === 0n ? p : difference;
}

/**
 * The one fix a problem offers (owner mockup, 2026-12-05), and for a wallet
 * correction its signed amount: + credits the buyer, − takes money back.
 * Only wallet top-ups are corrected; anything else is explained and closed.
 */
export function exceptionFix(e: {
  kind: string;
  direction: string;
  source: string;
  paystackKobo: bigint | null;
  oursKobo: bigint | null;
  ledgerKobo: bigint | null;
  userId: string | null;
}): {
  action: 'credit' | 'correct' | 'refund' | 'sync' | 'none';
  fixKobo: bigint | null;
} {
  const none = { action: 'none' as const, fixKobo: null };
  if (e.direction === 'out')
    return e.kind === 'payout' && e.source === 'withdrawal'
      ? { action: 'sync', fixKobo: null }
      : none;
  if (e.kind === 'missing_ours') return { action: 'credit', fixKobo: null };
  if (e.kind === 'no_wallet') return { action: 'refund', fixKobo: null };
  if (e.source !== 'topup' || !e.userId || e.ledgerKobo === null) return none;
  if (e.kind === 'missing_paystack' || e.kind === 'duplicate')
    return e.ledgerKobo > 0n
      ? { action: 'correct', fixKobo: -e.ledgerKobo }
      : none;
  if (e.kind === 'amount' && e.paystackKobo !== null && e.oursKobo !== null) {
    // The fee was already taken on the amount recorded here, so the buyer is
    // owed (or was over-credited) exactly the gap between the two amounts.
    // A fee-only difference changes no wallet: it is explained instead.
    const fix = e.paystackKobo - e.oursKobo;
    if (fix === 0n || (fix < 0n && -fix > e.ledgerKobo)) return none;
    return { action: 'correct', fixKobo: fix };
  }
  return none;
}
