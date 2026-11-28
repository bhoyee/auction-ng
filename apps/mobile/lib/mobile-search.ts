/**
 * Search helpers for the app (2026-11-28): the same rules as the website.
 * Pure functions, so they are unit tested without React Native.
 */

export type SearchFilters = {
  q: string;
  categoryId?: string;
  locationId?: string;
  maxPriceKobo?: number;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * Reads Browse route parameters (from a saved search or a link). Anything
 * malformed is ignored rather than trusted.
 */
export function searchFromParams(
  params: Record<string, string | string[] | undefined>,
): SearchFilters | null {
  const q = first(params.q)?.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!q) return null;
  const categoryId = first(params.categoryId);
  const locationId = first(params.locationId);
  const max = Number(first(params.maxPriceKobo));
  return {
    q,
    ...(categoryId && uuid.test(categoryId) ? { categoryId } : {}),
    ...(locationId && uuid.test(locationId) ? { locationId } : {}),
    ...(Number.isSafeInteger(max) && max > 0 ? { maxPriceKobo: max } : {}),
  };
}

/** Browse route parameters for a saved search. */
export function searchParams(search: {
  query: string;
  categoryId?: string | null;
  locationId?: string | null;
  maxPriceKobo?: number | null;
}): Record<string, string> {
  return {
    q: search.query,
    ...(search.categoryId ? { categoryId: search.categoryId } : {}),
    ...(search.locationId ? { locationId: search.locationId } : {}),
    ...(search.maxPriceKobo != null
      ? { maxPriceKobo: String(search.maxPriceKobo) }
      : {}),
  };
}

/** A shorter search to suggest when nothing matched ("iphone 13 pro max" → "iphone 13"). */
export function shorterSearch(q: string): string | null {
  const words = q.trim().split(/\s+/);
  return words.length > 2 ? words.slice(0, 2).join(' ') : null;
}
