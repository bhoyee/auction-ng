'use client';
import type { MarketplaceCategory } from './marketplace';
import { CategoryIconTile } from './category-icons';

/**
 * The category menu's tiles, in their own chunk (2026-11-29): the icon bank
 * downloads only when someone opens the menu, not with every page.
 */
export default function CategoryMenuChips({
  categories,
}: {
  categories: MarketplaceCategory[];
}) {
  return (
    <div className="agn-category-chips">
      {categories.map((category) => (
        <CategoryIconTile
          key={category.id}
          href={`/categories/${category.id}`}
          name={category.name}
          icon={category.icon}
          onClick={(event) => {
            const details = event.currentTarget.closest('details');
            if (details) details.open = false;
          }}
        />
      ))}
    </div>
  );
}
