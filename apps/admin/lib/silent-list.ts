// Rows for lists that refresh at the top while older ones load below
// (Engineering pages, 2026-12-15). Both keep the server's newest-first order.
/** `lastAt` moves a repeated entry back to the top; a backup's `at` is fixed. */
export type SilentRow = { id: string } & ({ lastAt: string } | { at: string });
type Page<R extends SilentRow> = { items: R[]; nextCursor: string | null };

const time = (row: SilentRow) =>
  Date.parse('lastAt' in row ? row.lastAt : row.at);

/**
 * Puts a fresh first page above the older rows already loaded. Rows are
 * compared by time, never by position: any of them may have moved to the top.
 */
export function mergeNewest<R extends SilentRow, P extends Page<R>>(
  current: P,
  fresh: P,
): P {
  const newest = current.items[0];
  const last = fresh.items.at(-1);
  if (!fresh.nextCursor || !newest || !last) return fresh;
  // The fresh page stops short of what was loaded before: rows between the two
  // were never seen, so start again rather than hide a gap.
  if (time(last) > time(newest)) return fresh;
  const ids = new Set(fresh.items.map((r) => r.id));
  // A newer row missing from the fresh page is gone, such as a resolved error.
  const older = current.items.filter(
    (r) => !ids.has(r.id) && time(r) <= time(last),
  );
  if (!older.length) return fresh;
  return {
    ...fresh,
    items: [...fresh.items, ...older],
    nextCursor: current.nextCursor,
  };
}

export function appendOlder<R extends SilentRow, P extends Page<R>>(
  current: P,
  next: P,
): P {
  const ids = new Set(current.items.map((r) => r.id));
  return {
    ...current,
    items: [...current.items, ...next.items.filter((r) => !ids.has(r.id))],
    nextCursor: next.nextCursor,
  };
}
