import { describe, expect, it } from 'vitest';
import {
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
      'other',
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
      'other',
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
      'other',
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
      oursKobo: 5_000_000n,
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
