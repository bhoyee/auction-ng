type Category = {
  id: string;
  name: string;
  parentId: string | null;
  icon?: string;
  activeLotCount?: number;
};
export type CategoryGroup<T extends Category> = {
  category: T;
  children: T[];
  /** Live deals in the category and its sub-categories. */
  liveDeals: number;
};

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/**
 * Browse by category (owner request 2026-12-13): the flat category list as
 * main categories, each with its sub-categories, both sorted by name. A
 * sub-category whose parent is missing is shown as a main category.
 */
export function categoryGroups<T extends Category>(
  categories: readonly T[],
): CategoryGroup<T>[] {
  const ids = new Set(categories.map((c) => c.id));
  const main = categories.filter((c) => !c.parentId || !ids.has(c.parentId));
  return [...main].sort(byName).map((category) => {
    const children = categories
      .filter((c) => c.parentId === category.id)
      .sort(byName);
    return {
      category,
      children,
      liveDeals: [category, ...children].reduce(
        (sum, c) => sum + (c.activeLotCount ?? 0),
        0,
      ),
    };
  });
}
