import { describe, expect, it } from 'vitest';
import { estimatedTotal } from '../packages/shared/src/fees';
import {
  classifyLedgerJournal,
  ledgerAccountLabel,
  ledgerDisplayAmount,
  ledgerNumber,
  ledgerQuerySchema,
  walletNumber,
} from '../packages/shared/src/ledger-explorer';

// Wallets and ledger (owner mockups admin-ledger.png and admin-wallet.png,
// 2026-12-03): each journal gets a type, who made it and the record it
// belongs to, from its operation and reference.

const id = '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';

describe('hold formula on the wallet page', () => {
  it.each([
    [9_000_000, 10_483_500], // ₦90,000 → ₦104,835.00
    [1_200_000, 1_425_750], // ₦12,000 → ₦14,257.50
    [460_000, 566_425], // ₦4,600 → ₦5,664.25
  ])('max %i kobo holds %i kobo', (max, hold) => {
    expect(estimatedTotal(max)).toBe(hold);
  });
});

describe('classifyLedgerJournal', () => {
  it.each([
    ['paystack:ab12', 'topup', 'topup', 'paystack', null],
    [`purchase:credit:${id}`, 'topup', 'topup', 'paystack', id],
    [`purchase:debit:${id}`, 'debit', 'win', 'buyer', id],
    [`storage:external:${id}`, 'debit', 'storage', 'storage_job', id],
    ['auction-storage-xyz', null, 'storage', 'paystack', null],
    [`withdraw:hold:${id}`, 'hold', 'withdrawal', 'buyer', id],
    [`withdraw:cancel:${id}`, 'release', 'withdrawal', 'buyer', id],
    [`withdraw:reverse:${id}`, 'refund', 'withdrawal', 'paystack', id],
    [`withdraw:pay:${id}`, 'payout', 'withdrawal', 'staff', id],
    [`withdraw:reject:${id}`, 'release', 'withdrawal', 'staff', id],
    [`staff-refund:${id}:l1:p1`, 'refund', 'refund', 'staff', id],
    [`settlement:${id}`, 'capture', 'win', 'lot_close', id],
    [`bid-cancel:${id}:fee`, 'capture', 'win', 'staff', id],
    [`bid:reserve:${id}`, 'hold', 'hold', 'bid_engine', id],
    [`bid:release:${id}`, 'release', 'release', 'bid_engine', id],
    ['prebid:hold:u1:k1', 'hold', 'hold', 'bid_engine', null],
    [`correction:${id}`, 'correction', 'correction', 'staff', id],
    // Unknown references fall back to what the money did.
    ['3f1c-unknown', 'topup', 'topup', 'system', null],
    ['3f1c-unknown', 'capture', 'win', 'system', null],
  ])('%s (%s) → %s by %s', (reference, operation, kind, maker, subject) => {
    expect(classifyLedgerJournal({ reference, operation })).toEqual({
      kind,
      maker,
      subjectId: subject,
    });
  });

  it('only takes a well-formed ID as the subject', () => {
    expect(
      classifyLedgerJournal({ reference: 'bid:reserve:abc', operation: 'hold' })
        .subjectId,
    ).toBeNull();
    expect(
      classifyLedgerJournal({
        reference: `bid:reserve:${id.toUpperCase()}`,
        operation: 'hold',
      }).subjectId,
    ).toBe(id);
  });

  it('calls a storage receipt with no operation a storage fee', () => {
    expect(
      classifyLedgerJournal({
        reference: 'r',
        operation: null,
        type: 'storage_receipt',
      }).kind,
    ).toBe('storage');
  });
});

describe('ledgerDisplayAmount', () => {
  it('shows a win as money taken from the buyer', () => {
    expect(
      ledgerDisplayAmount({
        operation: 'capture',
        amountKobo: 1_425_750n,
        availableDeltaKobo: 0n,
      }),
    ).toBe(-1_425_750n);
  });
  it.each([
    ['topup', 5_000_000n, 5_000_000n],
    ['hold', 1_425_750n, -1_425_750n],
    ['release', 1_425_750n, 1_425_750n],
    ['payout', 2_000_000n, 0n],
  ])('%s shows the change to available money', (operation, amount, delta) => {
    expect(
      ledgerDisplayAmount({
        operation,
        amountKobo: amount,
        availableDeltaKobo: delta,
      }),
    ).toBe(delta);
  });
});

describe('numbers and account names', () => {
  it('formats entry and wallet numbers', () => {
    expect(ledgerNumber(1000123n)).toBe('LE-1000123');
    expect(walletNumber('B-10021')).toBe('W-10021');
    expect(walletNumber(null)).toBeNull();
  });
  it.each([
    [
      { kind: 'available', code: 'wallet:w:available' },
      'Kelechi Uba wallet, available (owed to buyer)',
    ],
    [
      { kind: 'held', code: 'wallet:w:held' },
      'Kelechi Uba wallet, held for bids (owed to buyer)',
    ],
    [
      { kind: 'system', code: 'system:payments-clearing' },
      'Paystack settlement (asset)',
    ],
    [{ kind: 'system', code: 'system:payout-clearing' }, 'Bank payouts'],
    [{ kind: 'system', code: 'system:something-new' }, 'Something new'],
  ])('%o → %s', (account, label) => {
    expect(ledgerAccountLabel(account, 'Kelechi Uba')).toBe(label);
  });
});

describe('ledgerQuerySchema', () => {
  it('reads several types from a comma list and defaults to today', () => {
    expect(ledgerQuerySchema.parse({ types: 'hold,release' })).toMatchObject({
      types: ['hold', 'release'],
      period: 'today',
      dir: 'older',
    });
  });
  it('rejects unknown fields, unknown types and a wrong amount range', () => {
    expect(ledgerQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(ledgerQuerySchema.safeParse({ types: 'bonus' }).success).toBe(false);
    expect(
      ledgerQuerySchema.safeParse({ minKobo: '500', maxKobo: '100' }).success,
    ).toBe(false);
  });
  it('needs both dates for a custom period', () => {
    expect(
      ledgerQuerySchema.safeParse({ period: 'custom', from: '2026-12-01' })
        .success,
    ).toBe(false);
    expect(
      ledgerQuerySchema.safeParse({
        period: 'custom',
        from: '2026-12-01',
        to: '2026-12-03',
      }).success,
    ).toBe(true);
  });
});
