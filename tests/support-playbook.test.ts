import { describe, expect, it } from 'vitest';
import { supportCategories } from '../packages/shared/src/support-tickets';
import {
  searchSupportGuides,
  supportCheckNote,
  supportGuide,
  supportGuideIds,
  supportGuides,
  supportTicketCheckSchema,
} from '../packages/shared/src/support-playbook';
import {
  ticketFindings,
  type TicketFacts,
} from '../apps/api/src/support/support-ticket-check';

// Support playbook and ticket check (owner-approved 2026-12-17).

describe('support playbook', () => {
  it('has exactly one guide per id, each complete', () => {
    expect(supportGuides.map((g) => g.id)).toEqual([...supportGuideIds]);
    for (const g of supportGuides) {
      expect(supportGuide(g.id)).toBe(g);
      expect(supportCategories).toContain(g.category);
      expect(g.title.length).toBeGreaterThan(5);
      expect(g.check.length).toBeGreaterThan(0);
      expect(g.fix.length).toBeGreaterThan(0);
      expect(g.never.length).toBeGreaterThan(0);
      expect(g.passOn.length).toBeGreaterThan(10);
    }
  });

  it('quotes the real rules, not copies of them', () => {
    const lock = supportGuide('sign-in-locked').check.join(' ');
    expect(lock).toContain('5 wrong passwords');
    expect(lock).toContain('15 minutes, then 1 hour, then 4 hours');
    expect(supportGuide('buy-now').check.join(' ')).toContain('10 minutes');
    expect(supportGuide('payout-bank').fix.join(' ')).toContain('₦1,000');
    expect(supportGuide('pickup').fix.join(' ')).toContain('5 working days');
  });

  it('finds guides by any word, title matches first, and by category', () => {
    expect(searchSupportGuides('locked')[0]?.id).toBe('sign-in-locked');
    expect(searchSupportGuides('Withdrawal')[0]?.id).toMatch(/^withdrawal-/);
    expect(searchSupportGuides('doesn’t arrive')[0]?.id).toBe('no-email-code');
    expect(searchSupportGuides('zzzz')).toEqual([]);
    expect(searchSupportGuides('', 'pickup').map((g) => g.id)).toEqual([
      'pickup',
    ]);
    expect(searchSupportGuides('')).toHaveLength(supportGuides.length);
  });
});

const now = new Date('2026-12-17T12:00:00Z');
const clean: TicketFacts = {
  now,
  buyer: {
    status: 'active',
    suspendedUntil: null,
    emailVerified: true,
    emailStatus: 'ok',
  },
  lockedUntil: null,
  walletFrozen: false,
  heldKobo: 0n,
  unmatched: [],
  lastPayment: null,
  withdrawal: null,
  pickups: 0,
  purchase: null,
  topUpsOn: true,
  withdrawalsOn: true,
  pause: null,
};
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const withdrawal = (status: string, extra = {}) => ({
  status,
  amountKobo: 5_000_000n,
  createdAt: ago(60),
  expiresAt: new Date(now.getTime() + 60_000),
  attempts: 0,
  processingIssue: null,
  ...extra,
});

describe('ticket findings', () => {
  it('gives one green line when nothing is wrong', () => {
    expect(ticketFindings(clean)).toEqual([
      expect.objectContaining({ id: 'clear', tone: 'green', guide: null }),
    ]);
  });

  it('shows times in Lagos time', () => {
    const [f] = ticketFindings({
      ...clean,
      lockedUntil: new Date('2026-12-17T13:05:00Z'),
    });
    expect(f?.text).toBe(
      'Sign-in is locked until 17 Dec, 14:05 WAT after wrong passwords.',
    );
  });

  it('ignores a lock that has ended and a suspension date in the past', () => {
    const out = ticketFindings({
      ...clean,
      lockedUntil: ago(1),
      buyer: { ...clean.buyer, status: 'suspended', suspendedUntil: ago(5) },
    });
    expect(out.map((f) => f.text)).toEqual(['Account suspended.']);
  });

  it.each([
    ['draft', 'started but not confirmed with the email code yet', 'grey'],
    ['review', 'waiting for finance to check it', 'grey'],
    ['id_requested', 'waiting for the buyer to send ID', 'yellow'],
    ['queued', 'approved and waiting to be sent', 'grey'],
    ['pending', 'sent; waiting for the bank to confirm', 'grey'],
  ])('describes a %s withdrawal', (status, stage, tone) => {
    const [f] = ticketFindings({ ...clean, withdrawal: withdrawal(status) });
    expect(f).toMatchObject({
      id: 'withdrawal',
      tone,
      guide: 'withdrawal-waiting',
    });
    expect(f?.text).toBe(
      `Withdrawal of ₦50,000 from 17 Dec, 12:00 WAT: ${stage}.`,
    );
  });

  it('never names the transfer problem, only that finance is on it', () => {
    const [f] = ticketFindings({
      ...clean,
      withdrawal: withdrawal('queued', { processingIssue: 'low_balance' }),
    });
    expect(f?.text).toContain('held up at the transfer step');
    expect(f?.text).not.toContain('balance');
  });

  it('skips an expired draft and old failures, shows a recent failure', () => {
    const expired = withdrawal('draft', { expiresAt: ago(1) });
    expect(ticketFindings({ ...clean, withdrawal: expired })[0]?.id).toBe(
      'clear',
    );
    const old = withdrawal('failed', { createdAt: ago(8 * 24 * 60) });
    expect(ticketFindings({ ...clean, withdrawal: old })[0]?.id).toBe('clear');
    expect(
      ticketFindings({ ...clean, withdrawal: withdrawal('reversed') })[0]?.id,
    ).toBe('withdrawal-returned');
  });

  it('describes the last top-up and leaves out cancelled checkouts', () => {
    const pay = (status: string, cancelled: Date | null = null) =>
      ticketFindings({
        ...clean,
        lastPayment: {
          status,
          amountKobo: 1_250_050n,
          createdAt: ago(30),
          checkoutCancelledAt: cancelled,
        },
      })[0];
    expect(pay('credited')).toMatchObject({ tone: 'green' });
    expect(pay('credited')?.text).toContain('₦12,500.50');
    expect(pay('failed')).toMatchObject({ guide: 'card-problem' });
    expect(pay('pending')).toMatchObject({
      tone: 'yellow',
      guide: 'top-up-missing',
    });
    expect(pay('pending', ago(10))?.id).toBe('clear');
  });

  it('puts pauses for everyone first and keeps under the note limit', () => {
    const out = ticketFindings({
      ...clean,
      buyer: {
        status: 'suspended',
        suspendedUntil: null,
        emailVerified: false,
        emailStatus: 'complained',
      },
      lockedUntil: new Date(now.getTime() + 60_000),
      walletFrozen: true,
      heldKobo: 100_000n,
      unmatched: [0, 1, 2].map(() => ({
        paystackKobo: null,
        createdAt: ago(5),
      })),
      lastPayment: {
        status: 'credited',
        amountKobo: 100n,
        createdAt: ago(5),
        checkoutCancelledAt: null,
      },
      withdrawal: withdrawal('review'),
      pickups: 2,
      purchase: { expiresAt: new Date(now.getTime() + 300_000) },
      topUpsOn: false,
      withdrawalsOn: false,
      pause: { operation: 'pause_all', status: 'completed' },
    });
    expect(out[0]?.id).toBe('bidding-paused');
    expect(out.map((f) => f.id)).toContain('pickup');
    const check = supportTicketCheckSchema.parse({
      checkedAt: now.toISOString(),
      findings: out,
    });
    expect(supportCheckNote(check).length).toBeLessThan(4000);
    expect(supportCheckNote(check)).toMatch(
      /^Ticket check \(from our records\):\n• /,
    );
  });

  it('shows a resume in progress', () => {
    expect(
      ticketFindings({
        ...clean,
        pause: { operation: 'resume_all', status: 'applying' },
      })[0]?.id,
    ).toBe('bidding-resuming');
    expect(
      ticketFindings({
        ...clean,
        pause: { operation: 'resume_all', status: 'completed' },
      })[0]?.id,
    ).toBe('clear');
  });
});
