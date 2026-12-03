import { describe, expect, it } from 'vitest';
import {
  ledgerAccountLabel,
  ledgerLabel,
} from '../packages/shared/src/ledger-explorer';

// Ledger explorer (Finance part 4b, 2026-12-03): every ledger row says what
// it was for in plain words.

describe('ledgerLabel', () => {
  it.each([
    ['paystack:ab12', 'topup', 'Wallet top-up'],
    ['purchase:credit:p1', 'topup', 'Buy Now payment credited to wallet'],
    ['purchase:debit:p1', 'debit', 'Buy Now payment from wallet'],
    ['storage:external:s1', null, 'Storage fee'],
    ['withdraw:hold:w1', 'hold', 'Withdrawal set aside'],
    ['withdraw:release:w1', 'release', 'Withdrawal hold released for payout'],
    ['withdraw:pay:w1', 'payout', 'Withdrawal paid'],
    ['withdraw:fee:w1', 'debit', 'Withdrawal fee'],
    ['withdraw:reverse:w1', 'refund', 'Withdrawal returned by the bank'],
    ['withdraw:reject:w1', 'release', 'Withdrawal rejected, money returned'],
    ['withdraw:cancel:w1', 'release', 'Withdrawal cancelled, money returned'],
    ['staff-refund:r1:l1:p1', 'refund', 'Refund by staff'],
    ['settlement:lot1', 'capture', 'Payment for won item'],
    ['bid:reserve:b1', 'hold', 'Bid hold'],
    ['bid:release:b1', 'release', 'Bid hold released'],
    ['prebid:hold:u1:k1', 'hold', 'Bid hold before the auction starts'],
    ['prebid:replace:p1:2', 'hold', 'Bid hold changed'],
    ['prebid:release:p1:2', 'release', 'Bid hold released'],
    // Unknown references fall back to what the money did.
    ['3f1c-unknown', 'topup', 'Wallet top-up'],
    ['3f1c-unknown', 'capture', 'Payment for won item'],
    ['3f1c-unknown', 'refund', 'Refund'],
    ['3f1c-unknown', null, 'Ledger entry'],
  ])('%s (%s) → %s', (reference, operation, label) => {
    expect(ledgerLabel({ reference, operation, type: 'x' })).toBe(label);
  });

  it('names a storage receipt with no operation', () => {
    expect(
      ledgerLabel({ reference: 'r', operation: null, type: 'storage_receipt' }),
    ).toBe('Storage fee received');
  });
});

describe('ledgerAccountLabel', () => {
  it.each([
    [
      { kind: 'available', code: 'wallet:w:available' },
      'Buyer’s available balance',
    ],
    [{ kind: 'held', code: 'wallet:w:held' }, 'Buyer’s held money'],
    [{ kind: 'system', code: 'system:payments-clearing' }, 'Payments clearing'],
    [{ kind: 'system', code: 'system:sales-settlement' }, 'Sales settlement'],
    [{ kind: 'system', code: 'system:storage-income' }, 'Storage income'],
  ])('%o → %s', (account, label) => {
    expect(ledgerAccountLabel(account)).toBe(label);
  });
});
