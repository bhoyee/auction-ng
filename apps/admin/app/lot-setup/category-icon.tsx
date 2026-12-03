'use client';
import type { CategoryIconId } from '@auction-ng/shared/lot-setup';
import { categoryIconBank } from '@auction-ng/ui/web/category-icons';
import { Tag } from '@auction-ng/ui/web/icons';

// The shared icon bank (2026-11-29); see packages/ui/web/category-icons.tsx.
export const iconLabels = Object.fromEntries(
  Object.entries(categoryIconBank).map(([id, { label }]) => [id, label]),
) as Record<CategoryIconId, string>;

/** The bare Lucide icon for a category (no wrapper). */
export function categoryIconOf(name: string) {
  return categoryIconBank[name as CategoryIconId]?.Icon ?? Tag;
}

export function CategoryIcon({
  name,
  size = 'small',
}: {
  name: string;
  size?: 'small' | 'large';
}) {
  const Icon = categoryIconOf(name);
  return (
    <span className={`lv-setup-icon lv-setup-icon--${size}`} aria-hidden="true">
      <Icon size={size === 'large' ? 26 : 18} />
    </span>
  );
}
