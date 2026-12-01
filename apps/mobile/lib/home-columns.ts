/**
 * Home sections in two rows of up to four (2026-11-29, owner request). Each
 * row slides on its own (2026-12-01: they used to move together because the
 * list was one strip of two-card columns).
 */
export const HOME_TWO_ROW_MAX = 8;
export const HOME_ROW_SIZE = 4;

/** Items 1-4 on the top row and 5-8 below; no empty second row. */
export function homeRows<T>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (
    let i = 0;
    i < Math.min(items.length, HOME_TWO_ROW_MAX);
    i += HOME_ROW_SIZE
  )
    rows.push(items.slice(i, i + HOME_ROW_SIZE));
  return rows;
}

/** A card is a little under half the phone width, so the next one peeks. */
export function homeColumnWidth(width: number, content: number) {
  return width >= 768 ? (Math.min(width, content) - 80) / 4 : width * 0.42;
}
