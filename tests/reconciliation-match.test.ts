import { describe, expect, it } from 'vitest';
import { exceptionAdvice } from '../apps/api/src/reconciliation/advice';
import {
  exceptionFix,
  exceptionKobo,
  matchDay,
  matchReference,
  sourceOf,
  type OurSide,
  type PaystackSide,
} from '../apps/api/src/reconciliation/match';

// Paystack reconciliation rules (owner, 2026-12-03). Money is integer kobo.

const paid = (over: Partial<PaystackSide & { found: true }> = {}) =>
  ({
    reference: 'ref-1',
    direction: 'in',
    found: true,
    amountKobo: 5_000_000n,
    feeKobo: 50_000n,
    status: 'success',
    currency: 'NGN',
    domain: 'test',
    channel: 'dedicated_nuban',
    accountUserId: 'buyer-1',
    ...over,
  }) as PaystackSide;
const ours = (over: Partial<OurSide> = {}): OurSide => ({
  reference: 'ref-1',
  direction: 'in',
  source: 'topup',
  userId: 'buyer-1',
  status: 'done',
  amountKobo: 5_000_000n,
  feeKobo: 50_000n,
  channel: 'dedicated_nuban',
  ledger: 'ok',
  ...over,
});
const missing = (unavailable: boolean, direction: 'in' | 'out' = 'in') =>
  ({
    reference: 'ref-1',
    direction,
    found: false,
    unavailable,
  }) as PaystackSide;
const out = (over: Partial<PaystackSide & { found: true }> = {}) =>
  paid({
    reference: 'wd_1',
    direction: 'out',
    feeKobo: 1_000n,
    channel: undefined,
    accountUserId: undefined,
    recipientCode: 'RCP_1',
    ...over,
  });
const sent = (over: Partial<OurSide> = {}) =>
  ours({
    reference: 'wd_1',
    direction: 'out',
    source: 'withdrawal',
    feeKobo: 5_000n,
    feeIsMax: true,
    channel: undefined,
    recipientCode: 'RCP_1',
    ...over,
  });

describe('matchReference', () => {
  it.each<
    [string, PaystackSide | undefined, OurSide | undefined, string | null]
  >([
    ['both sides agree', paid(), ours(), null],
    ['Paystack paid, nothing here', paid(), undefined, 'missing_ours'],
    [
      'Paystack paid, not applied yet',
      paid(),
      ours({ status: 'pending', ledger: 'n/a' }),
      'missing_ours',
    ],
    [
      'Paystack paid, recorded as not paid',
      paid(),
      ours({ status: 'failed' }),
      'other',
    ],
    [
      'credited here, Paystack never heard of it',
      missing(false),
      ours(),
      'missing_paystack',
    ],
    [
      'abandoned checkout Paystack never saw',
      missing(false),
      ours({ status: 'pending' }),
      null,
    ],
    ['Paystack unreachable', missing(true), ours(), 'other'],
    ['amount differs', paid({ amountKobo: 4_000_000n }), ours(), 'amount'],
    ['fee differs', paid({ feeKobo: 60_000n }), ours(), 'amount'],
    ['fee missing at Paystack', paid({ feeKobo: null }), ours(), 'amount'],
    ['wrong channel', paid({ channel: 'card' }), ours(), 'other'],
    [
      'paid into another buyer’s account',
      paid({ accountUserId: 'buyer-2' }),
      ours(),
      'other',
    ],
    ['account unknown at all', paid({ accountUserId: null }), ours(), 'other'],
    ['other currency', paid({ currency: 'USD' }), ours(), 'other'],
    ['live mode record', paid({ domain: 'live' }), ours(), 'other'],
    [
      'ledger entry missing',
      paid(),
      ours({ ledger: 'missing' }),
      'missing_ours',
    ],
    ['ledger entry wrong', paid(), ours({ ledger: 'mismatch' }), 'amount'],
    [
      'failed at Paystack and not paid here',
      paid({ status: 'failed' }),
      ours({ status: 'pending' }),
      null,
    ],
    [
      'failed at Paystack but credited here',
      paid({ status: 'failed' }),
      ours(),
      'missing_paystack',
    ],
    [
      'failed charge we never recorded',
      paid({ status: 'failed' }),
      undefined,
      null,
    ],
  ])('money in: %s', (_, p, o, kind) => {
    expect(matchReference(p, o)?.kind ?? null).toBe(kind);
  });

  it.each<
    [string, PaystackSide | undefined, OurSide | undefined, string | null]
  >([
    ['sent and recorded', out(), sent(), null],
    ['fee below the ceiling', out({ feeKobo: 0n }), sent(), null],
    ['fee above the ceiling', out({ feeKobo: 6_000n }), sent(), 'amount'],
    [
      'sent to another account',
      out({ recipientCode: 'RCP_2' }),
      sent(),
      'other',
    ],
    ['Paystack sent, nothing here', out(), undefined, 'missing_ours'],
    [
      'Paystack in progress, nothing here',
      out({ status: 'pending' }),
      undefined,
      'other',
    ],
    [
      'still in progress at Paystack',
      out({ status: 'pending' }),
      sent({ status: 'pending' }),
      'other',
    ],
    [
      'Paystack done, waiting here',
      out(),
      sent({ status: 'pending' }),
      'payout',
    ],
    [
      'both failed',
      out({ status: 'failed' }),
      sent({ status: 'failed' }),
      null,
    ],
    [
      'reversed at Paystack, paid here',
      out({ status: 'reversed' }),
      sent(),
      'payout',
    ],
    [
      'recorded as sent, Paystack never heard of it',
      missing(false, 'out'),
      sent(),
      'missing_paystack',
    ],
    [
      'payout ledger entry missing',
      out(),
      sent({ ledger: 'missing' }),
      'missing_ours',
    ],
  ])('money out: %s', (_, p, o, kind) => {
    expect(matchReference(p, o)?.kind ?? null).toBe(kind);
  });

  it('says what differs in Naira and keeps both amounts and the buyer', () => {
    expect(matchReference(paid({ amountKobo: 4_000_000n }), ours())).toEqual({
      reference: 'ref-1',
      direction: 'in',
      source: 'topup',
      kind: 'amount',
      reason: 'Amounts differ: Paystack ₦40,000, here ₦50,000.',
      paystackKobo: 4_000_000n,
      paystackFeeKobo: 50_000n,
      oursKobo: 5_000_000n,
      ledgerKobo: null,
      userId: 'buyer-1',
    });
  });

  it('names the buyer from the virtual account when nothing is recorded', () => {
    expect(
      matchReference(paid({ accountUserId: 'buyer-9' }), undefined),
    ).toMatchObject({
      userId: 'buyer-9',
      oursKobo: null,
      paystackKobo: 5_000_000n,
    });
  });

  it.each([
    ['auction-buy-1', 'buy_now'],
    ['auction-storage-1', 'storage'],
    ['wd_abc', 'withdrawal'],
    ['auction-card-1', 'topup'],
    ['T1234567', 'topup'],
  ])('reads %s as %s', (reference, source) => {
    expect(sourceOf(reference)).toBe(source);
  });
});

describe('matchDay', () => {
  it('totals only the day’s own records and matches every reference once', () => {
    const result = matchDay({
      paystack: [
        paid({ reference: 'a' }),
        paid({ reference: 'b', amountKobo: 1_000_000n }),
        out({ reference: 'wd_1', amountKobo: 200_000n }),
        // Seen today but paid on another day: matched, not totalled.
        paid({ reference: 'c' }),
      ],
      ours: [
        ours({ reference: 'a' }),
        ours({ reference: 'c' }),
        sent({ reference: 'wd_1', amountKobo: 200_000n }),
      ],
      listed: new Set(['a', 'b', 'wd_1']),
      window: new Set(['a', 'c', 'wd_1']),
    });
    expect(result.totals).toEqual({
      paystackInCount: 2,
      paystackInKobo: 6_000_000n,
      oursInKobo: 10_000_000n,
      paystackOutCount: 1,
      paystackOutKobo: 200_000n,
      oursOutKobo: 200_000n,
    });
    expect(result.exceptions.map((e) => [e.reference, e.kind])).toEqual([
      ['b', 'missing_ours'],
    ]);
  });

  it('an empty day is matched with zero totals', () => {
    expect(
      matchDay({
        paystack: [],
        ours: [],
        listed: new Set(),
        window: new Set(),
      }),
    ).toEqual({
      totals: {
        paystackInCount: 0,
        paystackInKobo: 0n,
        oursInKobo: 0n,
        paystackOutCount: 0,
        paystackOutKobo: 0n,
        oursOutKobo: 0n,
      },
      exceptions: [],
    });
  });
});

describe('exceptionKobo', () => {
  it.each([
    [{ paystackKobo: 500n, oursKobo: null }, 500n],
    [{ paystackKobo: null, oursKobo: 700n }, 700n],
    [{ paystackKobo: 400n, oursKobo: 500n }, 100n],
    [{ paystackKobo: 500n, oursKobo: 400n }, 100n],
    [{ paystackKobo: 500n, oursKobo: 500n }, 500n],
    [{ paystackKobo: null, oursKobo: null }, 0n],
  ])('%o puts %s in doubt', (input, expected) => {
    expect(exceptionKobo(input)).toBe(expected);
  });
});

// Reconciliation redesign (owner mockup admin-recon.png, 2026-12-05).
describe('new kinds of problem', () => {
  it('no wallet: paid into an account nobody owns, or a closed account', () => {
    expect(matchReference(paid({ accountUserId: null }), undefined)?.kind).toBe(
      'no_wallet',
    );
    expect(
      matchReference(
        paid({ accountUserId: 'buyer-9', accountClosed: true }),
        undefined,
      )?.kind,
    ).toBe('no_wallet');
    // An active buyer's account is a missed credit, not a refund.
    expect(
      matchReference(
        paid({ accountUserId: 'buyer-9', accountClosed: false }),
        undefined,
      )?.kind,
    ).toBe('missing_ours');
    // A card payment with no record is never refunded automatically.
    expect(
      matchReference(
        paid({ channel: 'card', accountUserId: undefined }),
        undefined,
      )?.kind,
    ).toBe('missing_ours');
  });
  it('duplicate: one Paystack payment credited twice is reported once', () => {
    const first = ours({ ledgerKobo: 4_950_000n });
    const second = ours({ source: 'buy_now', ledgerKobo: 4_950_000n });
    const { exceptions } = matchDay({
      paystack: [paid()],
      ours: [first, second],
      listed: new Set(['ref-1']),
      window: new Set(['ref-1']),
    });
    expect(exceptions.map((e) => e.kind)).toEqual(['duplicate']);
    expect(exceptions[0]?.ledgerKobo).toBe(4_950_000n);
    expect(
      exceptionKobo(exceptions[0] ?? { paystackKobo: null, oursKobo: null }),
    ).toBe(5_000_000n);
  });
});

describe('the fix each problem offers', () => {
  const base = {
    direction: 'in',
    source: 'topup',
    paystackKobo: 2_500_000n,
    oursKobo: 2_000_000n,
    ledgerKobo: 1_990_000n,
    userId: 'buyer-1',
  };
  it.each([
    ['missed credit', { kind: 'missing_ours' }, 'credit', null],
    ['no wallet', { kind: 'no_wallet' }, 'refund', null],
    ['amount mismatch: owed the gap', { kind: 'amount' }, 'correct', 500_000n],
    [
      'amount mismatch: over-credited',
      { kind: 'amount', paystackKobo: 1_500_000n },
      'correct',
      -500_000n,
    ],
    [
      'fee-only difference changes no wallet',
      { kind: 'amount', paystackKobo: 2_000_000n },
      'none',
      null,
    ],
    [
      'never takes back more than was credited',
      { kind: 'amount', paystackKobo: 1n },
      'none',
      null,
    ],
    [
      'credit not in Paystack',
      { kind: 'missing_paystack' },
      'correct',
      -1_990_000n,
    ],
    ['duplicate', { kind: 'duplicate' }, 'correct', -1_990_000n],
    [
      'no ledger entry to correct',
      { kind: 'missing_paystack', ledgerKobo: null },
      'none',
      null,
    ],
    [
      'Buy Now payments are not corrected',
      { kind: 'amount', source: 'buy_now' },
      'none',
      null,
    ],
    [
      'payout mismatch',
      { kind: 'payout', direction: 'out', source: 'withdrawal' },
      'sync',
      null,
    ],
    ['other', { kind: 'other' }, 'none', null],
  ] as const)('%s', (_, over, action, fixKobo) => {
    expect(exceptionFix({ ...base, ...over })).toEqual({ action, fixKobo });
  });
});

describe('the owner’s mockup day (4 December)', () => {
  const ref = (n: string) => `PSK-${n}`;
  // ₦2,375,000 matched, ₦100,000 never credited (missed webhook),
  // ₦25,000 at Paystack recorded as ₦20,000, ₦37,500 to a closed account.
  const matched = paid({
    reference: ref('OK'),
    amountKobo: 235_500_000n,
    feeKobo: 0n,
  });
  const kelechi = paid({
    reference: ref('7Y2K91'),
    amountKobo: 10_000_000n,
    feeKobo: 0n,
  });
  const halima = paid({
    reference: ref('7Y2L04'),
    amountKobo: 2_500_000n,
    feeKobo: 0n,
    accountUserId: 'halima',
  });
  const okeke = paid({
    reference: ref('7Y2M77'),
    amountKobo: 3_750_000n,
    feeKobo: 0n,
    accountUserId: 'gone',
    accountClosed: true,
  });
  const day = matchDay({
    paystack: [matched, kelechi, halima, okeke],
    ours: [
      ours({
        reference: ref('OK'),
        amountKobo: 235_500_000n,
        feeKobo: 0n,
        ledgerKobo: 235_500_000n,
      }),
      ours({
        reference: ref('7Y2L04'),
        userId: 'halima',
        amountKobo: 2_000_000n,
        feeKobo: 0n,
        ledgerKobo: 2_000_000n,
      }),
    ],
    listed: new Set([ref('OK'), ref('7Y2K91'), ref('7Y2L04'), ref('7Y2M77')]),
    window: new Set([ref('OK'), ref('7Y2L04')]),
  });
  it('totals: Paystack ₦2,517,500, ledger ₦2,375,000, difference ₦142,500', () => {
    expect(day.totals.paystackInKobo).toBe(251_750_000n);
    expect(day.totals.oursInKobo).toBe(237_500_000n);
    expect(day.totals.paystackInKobo - day.totals.oursInKobo).toBe(14_250_000n);
  });
  it('three exceptions that add up to the difference', () => {
    expect(day.exceptions.map((e) => [e.reference, e.kind])).toEqual([
      [ref('7Y2K91'), 'missing_ours'],
      [ref('7Y2L04'), 'amount'],
      [ref('7Y2M77'), 'no_wallet'],
    ]);
    expect(day.exceptions.reduce((t, e) => t + exceptionKobo(e), 0n)).toBe(
      14_250_000n,
    );
    const halimaFix = day.exceptions[1];
    expect(halimaFix && exceptionFix(halimaFix)).toEqual({
      action: 'correct',
      fixKobo: 500_000n,
    });
  });
  it('explains each one in plain words', () => {
    const [k, h, o] = day.exceptions.map((e) =>
      exceptionAdvice({
        ...e,
        buyer:
          e.userId === 'halima'
            ? 'Halima Sani'
            : e.kind === 'missing_ours'
              ? 'Kelechi Uba'
              : null,
      }),
    );
    expect(k?.suggestedFix).toBe(
      'Paystack confirms the money arrived. Credit Kelechi Uba’s wallet once, using this reference, so it can never be credited twice.',
    );
    expect(h?.description).toBe(
      'Paystack received ₦25,000; the ledger recorded ₦20,000 for the same reference.',
    );
    expect(h?.suggestedFix).toBe(
      'Post a correction of +₦5,000 to Halima Sani’s wallet (an admin approves it) and open a ticket to find the cause.',
    );
    expect(o?.suggestedFix).toBe(
      'Nobody can be credited. Refund the money to the sender’s bank through Paystack and note why.',
    );
  });
});
