import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  categoryIcons,
  categoryIconId,
} from '../packages/shared/src/lot-setup';
import { categoryGroups } from '../apps/mobile/lib/category-groups';

const cat = (
  id: string,
  name: string,
  parentId: string | null = null,
  activeLotCount?: number,
) => ({ id, name, parentId, activeLotCount });

describe('mobile browse categories', () => {
  it('groups sub-categories under their main category, sorted by name', () => {
    const groups = categoryGroups([
      cat('t', 'Tablets', 'e', 3),
      cat('f', 'Fashion'),
      cat('e', 'Electronics', null, 2),
      cat('a', 'Android phones', 'e'),
      cat('x', 'Orphan', 'missing', 1),
    ]);
    expect(groups.map((g) => g.category.name)).toEqual([
      'Electronics',
      'Fashion',
      'Orphan',
    ]);
    expect(groups[0]?.children.map((c) => c.name)).toEqual([
      'Android phones',
      'Tablets',
    ]);
    expect(groups.map((g) => g.liveDeals)).toEqual([5, 0, 1]);
  });

  it('has an app icon for every category icon and matches names like the website', () => {
    // React Native icons do not load in Node, so check the bank's source.
    const bank = readFileSync('apps/mobile/lib/category-icons.ts', 'utf8');
    for (const id of categoryIcons)
      expect(bank).toMatch(new RegExp(`^  '?${id}'?: [A-Z]\\w+,$`, 'm'));
    expect(categoryIconId({ name: 'Cell Phones', icon: 'tag' })).toBe(
      'smartphone',
    );
    expect(categoryIconId({ name: 'Kitchen', icon: 'cooking-pot' })).toBe(
      'cooking-pot',
    );
    expect(categoryIconId({ name: 'Frangances' })).toBe('tag');
  });
});
