import { describe, expect, it } from 'vitest';
import { isUnfinishedWithdrawal } from '../packages/shared/src/withdrawal-schemas';

describe('isUnfinishedWithdrawal', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const later = new Date('2026-12-03T10:04:00Z');
  const earlier = new Date('2026-12-03T09:56:00Z');
  it.each([
    ['live draft', 'draft', later, 0, true],
    ['draft on its last try', 'draft', later, 4, true],
    ['draft out of tries', 'draft', later, 5, false],
    ['expired draft', 'draft', earlier, 0, false],
    ['draft expiring this instant', 'draft', now, 0, false],
    ['under review', 'review', earlier, 0, true],
    ['queued', 'queued', earlier, 0, true],
    ['processing', 'processing', earlier, 0, true],
    ['pending at the bank', 'pending', earlier, 0, true],
    ['paid', 'success', later, 0, false],
    ['failed', 'failed', later, 0, false],
    ['reversed', 'reversed', later, 0, false],
    ['rejected', 'rejected', later, 0, false],
    ['cancelled', 'cancelled', later, 0, false],
  ] as const)('%s', (_, status, expiresAt, attempts, expected) => {
    expect(isUnfinishedWithdrawal({ status, expiresAt, attempts }, now)).toBe(
      expected,
    );
  });
});
