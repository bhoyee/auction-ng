import { describe, expect, it } from 'vitest';
import { categoryIcons } from '../packages/shared/src/lot-setup';
import {
  categoryIconBank,
  categoryIconId,
} from '../packages/ui/web/category-icon-bank';

describe('category icon bank', () => {
  it('has a label and icon for every id staff can choose, nine original ids kept', () => {
    expect(categoryIcons.slice(0, 9)).toEqual([
      'smartphone',
      'laptop',
      'cooking-pot',
      'monitor',
      'shirt',
      'sofa',
      'baby',
      'wrench',
      'tag',
    ]);
    for (const id of categoryIcons) {
      expect(categoryIconBank[id].label.length).toBeGreaterThan(0);
      expect(categoryIconBank[id].Icon).toBeTruthy();
    }
    expect(new Set(categoryIcons).size).toBe(categoryIcons.length);
  });

  it('uses the icon staff chose, otherwise one matched from the name', () => {
    expect(categoryIconId({ name: 'Anything', icon: 'bike' })).toBe('bike');
    // Unknown or default icons fall back to the name.
    expect(categoryIconId({ name: 'Coffee Makers', icon: 'tag' })).toBe(
      'coffee',
    );
    expect(categoryIconId({ name: 'Televisions', icon: 'nope' })).toBe('tv');
    const names: [string, string][] = [
      ['Electronics', 'headphones'],
      ['Appliances', 'refrigerator'],
      ['Baby & Toddler', 'baby'],
      ['Furniture', 'sofa'],
      ['Sports & Outdoors', 'volleyball'],
      ['Home Improvement', 'drill'],
      ['Pet Supplies', 'paw-print'],
      ['Toys & Games', 'blocks'],
      ['Video games', 'gamepad'],
      ['Home & Kitchen', 'cooking-pot'],
      ['Cell Phones', 'smartphone'],
      ['Cameras', 'camera'],
      ['Cookware', 'cooking-pot'],
      ['Fitness Equipment', 'dumbbell'],
      ["Kids' Clothing", 'shirt'],
      ['Laptops', 'laptop'],
      ['Tablets', 'smartphone'],
      ["Men's Clothing", 'shirt'],
      ['Outdoor Gear', 'tent'],
      ['Vacuum Cleaners', 'fan'],
      ["Women's Clothing", 'shirt'],
      ['Mystery bundle', 'tag'],
    ];
    for (const [name, icon] of names)
      expect(categoryIconId({ name }), name).toBe(icon);
  });
});
