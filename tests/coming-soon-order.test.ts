import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  COMING_SOON_NEW_MS,
  comingSoonOrder,
  comingSoonPage,
} from '../apps/api/src/catalogue/coming-soon-order';

// Coming soon with no date (owner, 2026-12-02): new items first, then a
// shuffle that changes once a day and is the same for everyone that day.
const DAY = 86_400_000;
const now = new Date('2026-12-02T12:00:00Z');
const old = Array.from({ length: 40 }, (_, i) => ({
  id: randomUUID(),
  comingSoonAt: new Date(now.getTime() - (10 + i) * DAY),
}));
const fresh = [
  { id: randomUUID(), comingSoonAt: new Date(now.getTime() - 3_600_000) },
  { id: randomUUID(), comingSoonAt: new Date(now.getTime() - DAY) },
];

describe('coming soon order', () => {
  it('puts items announced in the last 2 days first, newest first', () => {
    const order = comingSoonOrder([...old, ...fresh], '2026-12-02', now);
    expect(order.slice(0, 2)).toEqual([fresh[0]?.id, fresh[1]?.id]);
    expect(order).toHaveLength(42);
    expect(new Set(order).size).toBe(42);
    // Just over 2 days old joins the shuffle.
    const edge = {
      id: randomUUID(),
      comingSoonAt: new Date(now.getTime() - COMING_SOON_NEW_MS - 1000),
    };
    const order2 = comingSoonOrder([edge, ...fresh], '2026-12-02', now);
    // The two new items lead; the older one comes after them.
    expect(order2).toEqual([fresh[0]?.id, fresh[1]?.id, edge.id]);
  });

  it('is the same for everyone on a day and changes the next day', () => {
    const a = comingSoonOrder(old, '2026-12-02', now);
    const b = comingSoonOrder([...old].reverse(), '2026-12-02', now);
    expect(a).toEqual(b);
    const tomorrow = comingSoonOrder(old, '2026-12-03', now);
    expect(tomorrow).not.toEqual(a);
    expect([...tomorrow].sort()).toEqual([...a].sort());
    // Not simply oldest first any more.
    expect(a).not.toEqual(old.map((l) => l.id));
  });

  it('uses the Lagos date, which turns at 11pm UTC', () => {
    expect(comingSoonPage(new Date('2026-12-02T22:59:00Z')).d).toBe(
      '2026-12-02',
    );
    expect(comingSoonPage(new Date('2026-12-02T23:00:00Z')).d).toBe(
      '2026-12-03',
    );
  });
});
