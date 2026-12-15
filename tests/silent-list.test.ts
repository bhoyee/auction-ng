import { describe, expect, it } from 'vitest';
import { appendOlder, mergeNewest } from '../apps/admin/lib/silent-list';

/** Minute 9 is newer than minute 1. */
const row = (id: string, minute: number) => ({
  id,
  lastAt: new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString(),
});
const page = (
  items: ReturnType<typeof row>[],
  nextCursor: string | null = null,
) => ({ items, nextCursor });
const ids = (p: { items: { id: string }[] }) =>
  p.items.map((r) => r.id).join('');

describe('silent list', () => {
  const current = page(
    [row('a', 9), row('b', 8), row('c', 7), row('d', 6), row('e', 5)],
    'after-e',
  );

  it('adds new rows on top and keeps the older ones and their cursor', () => {
    const merged = mergeNewest(
      current,
      page([row('n', 10), row('a', 9)], 'after-a'),
    );
    expect(ids(merged)).toBe('nabcde');
    expect(merged.nextCursor).toBe('after-e');
  });

  it('loses nothing when an old entry repeats and jumps to the top', () => {
    const merged = mergeNewest(
      current,
      page([row('e', 11), row('a', 9)], 'after-a'),
    );
    expect(ids(merged)).toBe('eabcd');
    expect(merged.nextCursor).toBe('after-e');
  });

  it('drops a row that left the fresh page', () => {
    const merged = mergeNewest(
      current,
      page([row('a', 9), row('c', 7)], 'after-c'),
    );
    expect(ids(merged)).toBe('acde');
  });

  it('starts again when there may be unseen rows in between', () => {
    const fresh = page([row('x', 20), row('a', 19)], 'after-a');
    expect(mergeNewest(current, fresh)).toBe(fresh);
  });

  it('takes a fresh page that holds everything as it is', () => {
    const fresh = page([row('a', 9)]);
    expect(mergeNewest(current, fresh)).toBe(fresh);
    expect(ids(mergeNewest(page([]), current))).toBe('abcde');
  });

  it('adds older rows once and takes the next cursor', () => {
    const merged = appendOlder(current, page([row('e', 5), row('f', 4)]));
    expect(ids(merged)).toBe('abcdef');
    expect(merged.nextCursor).toBeNull();
  });
});
