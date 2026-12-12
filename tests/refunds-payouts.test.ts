import { describe, expect, it } from 'vitest';
import { calculateInvoiceLine } from '../packages/shared/src/fees';
import { splitRefund } from '../packages/shared/src/invoices';
import {
  DEFAULT_PAYOUT_APPROVAL_ABOVE_KOBO,
  formatPayoutRef,
  formatRefundRef,
  namesMatch,
  parseQueueRef,
  payoutNeedsApproval,
  payoutRulesUpdateSchema,
  payoutStatusLabel,
  queueQuerySchema,
  queueTabOldestFirst,
  queueTabStatuses,
  refundDifferenceKobo,
} from '../packages/shared/src/refunds-payouts';

describe('withdrawal approval amount (owner 2026-12-04)', () => {
  const limit = DEFAULT_PAYOUT_APPROVAL_ABOVE_KOBO;
  it('defaults to ₦50,000', () => expect(limit).toBe(5_000_000));
  it.each([
    [2_000_000, false], // ₦20,000: automatic when every check passes
    [4_000_000, false], // ₦40,000
    [5_000_000, false], // exactly ₦50,000 still pays automatically
    [5_000_001, true], // one kobo above
    [15_000_000, true], // ₦150,000: finance approval
    [50_000_000, true], // ₦500,000: still one approval, never a second
  ])('%i kobo needs approval: %s', (amount, expected) =>
    expect(payoutNeedsApproval(amount, limit)).toBe(expected),
  );
  it('follows the amount admins set', () => {
    expect(payoutNeedsApproval(2_000_000, 1_000_000)).toBe(true);
    expect(payoutNeedsApproval(2_000_000, 0)).toBe(true);
  });
  it('refuses fractions and negatives', () => {
    expect(() => payoutNeedsApproval(0.5, limit)).toThrow(RangeError);
    expect(() => payoutNeedsApproval(-1, limit)).toThrow(RangeError);
  });
  it('needs a reason to change the amount', () => {
    expect(
      payoutRulesUpdateSchema.safeParse({
        approvalAboveKobo: 10_000_000,
        expectedRevision: 1,
        reason: 'no',
        idempotencyKey: crypto.randomUUID(),
      }).success,
    ).toBe(false);
  });
});

describe('daily withdrawal limit in Fees and rules (owner 2026-12-12)', () => {
  const base = {
    expectedRevision: 1,
    reason: 'Owner changed the limit',
    idempotencyKey: crypto.randomUUID(),
  };
  it.each([
    [100_000, true], // ₦1,000, the withdrawal minimum
    [50_000_000, true], // ₦500,000, the default
    [10_000_000_000, true], // ₦100m cap
    [99_999, false],
    [10_000_000_001, false],
    [50_000_000.5, false],
  ])('limit %i kobo accepted: %s', (dailyLimitKobo, ok) =>
    expect(
      payoutRulesUpdateSchema.safeParse({ ...base, dailyLimitKobo }).success,
    ).toBe(ok),
  );
  it('saves either value on its own, but not neither', () => {
    expect(
      payoutRulesUpdateSchema.safeParse({ ...base, approvalAboveKobo: 1 })
        .success,
    ).toBe(true);
    expect(payoutRulesUpdateSchema.safeParse(base).success).toBe(false);
  });
});

describe('refund calculation shown to the approver', () => {
  // Mockup: Lot L-19970, hammer ₦33,000 → premium ₦4,950 → ₦37,950.
  const line = calculateInvoiceLine(3_300_000);
  it('hammer + premium is the comparison', () => {
    expect(line.premiumKobo).toBe(495_000);
    expect(refundDifferenceKobo(3_795_000, [line])).toEqual({
      hammerPremiumKobo: 3_795_000,
      differenceKobo: 0,
    });
  });
  it('warns ₦50 more when ₦38,000 is asked', () =>
    expect(refundDifferenceKobo(3_800_000, [line]).differenceKobo).toBe(5_000));
  it('shows less as negative', () =>
    expect(refundDifferenceKobo(950_000, [line]).differenceKobo).toBe(
      -2_845_000,
    ));
  it('a ₦38,000 request still refunds part of the lot fee and VAT', () => {
    // Refund rules unchanged (owner 2026-12-04): staff may refund up to what
    // was paid; the box shows which part is fees.
    const part = splitRefund(line, 0, 3_800_000);
    expect(part.hammerKobo + part.premiumKobo).toBeLessThan(3_800_000);
    expect(part.lotFeeKobo + part.vatKobo).toBeGreaterThan(0);
    expect(
      part.hammerKobo + part.premiumKobo + part.lotFeeKobo + part.vatKobo,
    ).toBe(3_800_000);
  });
});

describe('references', () => {
  it('formats and reads back', () => {
    expect(formatRefundRef(2291)).toBe('REF-2291');
    expect(formatPayoutRef(112)).toBe('PAY-0112');
    expect(parseQueueRef('PAY-0112')).toEqual({ kind: 'payout', number: 112 });
    expect(parseQueueRef('ref2291')).toEqual({ kind: 'refund', number: 2291 });
    expect(parseQueueRef('INV-88241')).toBeUndefined();
    expect(parseQueueRef('PAY-0')).toBeUndefined();
  });
});

describe('account name check', () => {
  it.each([
    ['IBRAHIM MUSA', 'Ibrahim Musa', true],
    ['MUSA IBRAHIM', 'Ibrahim Musa', true],
    ['IBRAHIM A MUSA', 'Ibrahim Musa', true],
    ['I MUSA', 'Ibrahim Musa', true],
    ['MUSA IBRAHIM ABDULLAHI', 'Ibrahim Musa', true],
    ['CHIAMAKA OBI', 'Ibrahim Musa', false],
    ['IBRAHIM BELLO', 'Ibrahim Musa', false],
    ['', 'Ibrahim Musa', false],
    ['NGOZI EZE-OKAFOR', 'Ngozi Eze Okafor', true],
  ])('%s vs %s → %s', (bank, buyer, expected) =>
    expect(namesMatch(bank, buyer)).toBe(expected),
  );
});

describe('queue tabs', () => {
  it('waiting and to-pay list the oldest first', () => {
    expect(queueTabOldestFirst('waiting')).toBe(true);
    expect(queueTabOldestFirst('paid')).toBe(false);
  });
  it('refunds pay at approval, so never wait to be paid', () =>
    expect(queueTabStatuses.to_pay.refund).toEqual([]));
  it('asked for ID is still waiting', () =>
    expect(queueTabStatuses.waiting.payout).toContain('id_requested'));
  it('says whether we are still waiting for the buyer’s ID', () => {
    expect(payoutStatusLabel('id_requested', { reviewRequired: true })).toBe(
      'Asked for ID: waiting for the buyer',
    );
    expect(
      payoutStatusLabel('id_requested', {
        reviewRequired: true,
        idReceived: true,
      }),
    ).toBe('ID received: ready to review');
  });
  it('labels automatic and low-balance payouts', () => {
    expect(payoutStatusLabel('queued', { reviewRequired: false })).toBe(
      'Auto-approved',
    );
    expect(
      payoutStatusLabel('queued', {
        reviewRequired: true,
        processingIssue: 'low_balance',
      }),
    ).toBe('Approved, waiting for Paystack balance');
    expect(payoutStatusLabel('pending', { reviewRequired: true })).toBe(
      'Sending',
    );
  });
  it('rejects unknown filters and caps pages at 50', () => {
    expect(queueQuerySchema.safeParse({ bogus: 1 }).success).toBe(false);
    expect(queueQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(queueQuerySchema.parse({}).limit).toBe(50);
  });
});
