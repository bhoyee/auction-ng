/**
 * Home sections that slide sideways in two rows (2026-11-29, owner request):
 * up to eight items, laid out as columns of two, so four cards show at once
 * and the next column peeks in to show the row slides.
 */
export const HOME_TWO_ROW_MAX = 8;

/** Items as columns of `rows`, in reading order down each column. */
export function homeColumns<T>(items: readonly T[], rows = 2): T[][] {
  const columns: T[][] = [];
  for (let i = 0; i < items.length; i += rows)
    columns.push(items.slice(i, i + rows));
  return columns;
}

/** A column is a little under half the phone width, so the next one peeks. */
export function homeColumnWidth(width: number, content: number) {
  return width >= 768 ? (Math.min(width, content) - 80) / 4 : width * 0.42;
}
