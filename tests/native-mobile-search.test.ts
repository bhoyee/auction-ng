import { describe, expect, it } from 'vitest';
import { safeMobilePath } from '../apps/mobile/lib/mobile-path';
import { productInformationRows } from '../apps/mobile/lib/product-information';
import {
  HOME_TWO_ROW_MAX,
  homeColumnWidth,
  homeRows,
} from '../apps/mobile/lib/home-columns';
import {
  searchFromParams,
  searchParams,
  shorterSearch,
} from '../apps/mobile/lib/mobile-search';

const category = '1c9430d2-a5ef-4c7b-99bf-ee237aa55383';
const location = '2d9430d2-a5ef-4c7b-99bf-ee237aa55384';

describe('app search parameters', () => {
  it('reads a saved search back from Browse parameters', () => {
    const saved = {
      query: 'iphone 13',
      categoryId: category,
      locationId: location,
      maxPriceKobo: 5_000_000,
    };
    expect(searchFromParams(searchParams(saved))).toEqual({
      q: 'iphone 13',
      categoryId: category,
      locationId: location,
      maxPriceKobo: 5_000_000,
    });
    expect(searchParams({ query: 'fan', categoryId: null })).toEqual({
      q: 'fan',
    });
  });

  it('ignores missing or malformed parameters instead of trusting them', () => {
    expect(searchFromParams({})).toBeNull();
    expect(searchFromParams({ q: '   ' })).toBeNull();
    expect(
      searchFromParams({
        q: '  standing   fan ',
        categoryId: 'not-a-uuid',
        locationId: "'; drop",
        maxPriceKobo: '-5',
      }),
    ).toEqual({ q: 'standing fan' });
    expect(
      searchFromParams({ q: ['tv', 'radio'], maxPriceKobo: '1.5' }),
    ).toEqual({ q: 'tv' });
    expect(searchFromParams({ q: 'x'.repeat(300) })?.q).toHaveLength(120);
  });

  it('suggests a shorter search only for long searches', () => {
    expect(shorterSearch('iphone 13 pro max')).toBe('iphone 13');
    expect(shorterSearch('standing fan')).toBeNull();
  });
});

describe('allowed in-app links', () => {
  it('opens the Saved searches screen and searches, and nothing unexpected', () => {
    expect(safeMobilePath('/saved-searches')).toBe('/saved-searches');
    expect(safeMobilePath('/browse?q=iphone')).toBe('/browse?q=iphone');
    expect(safeMobilePath(`/lots/${category}`)).toBe(`/lots/${category}`);
    expect(safeMobilePath('/saved-searches-evil')).toBe('/');
    expect(safeMobilePath('//evil.example')).toBe('/');
    expect(safeMobilePath('https://evil.example')).toBe('/');
  });
});

describe('item page Product information', () => {
  it('lists the cards in the website order, brand only when set', () => {
    const lot = {
      lotNumber: 'LOT-XNNLFS9H',
      category: { name: 'Kitchen' },
      brand: null,
      details: [{ name: 'Capacity', value: '5L' }],
      retailPriceKobo: 8_250_000,
      location: { name: 'Lekki hub' },
    };
    expect(productInformationRows(lot).map((row) => row.name)).toEqual([
      'Condition',
      'Lot number',
      'Category',
      'Capacity',
      'Retail estimate',
      'Pickup centre',
    ]);
    const withBrand = productInformationRows({ ...lot, brand: 'Kenwood' });
    expect(withBrand[3]).toEqual({
      name: 'Brand',
      kind: 'text',
      value: 'Kenwood',
    });
    expect(
      withBrand.find((row) => row.name === 'Retail estimate'),
    ).toMatchObject({ value: '₦82,500', tabular: true });
  });
});

describe('home sections in two sliding rows', () => {
  it('splits up to eight items into columns of two', () => {
    // Top row 1-4, bottom row 5-8, each sliding on its own.
    expect(homeRows([1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]);
    expect(homeRows([1, 2, 3])).toEqual([[1, 2, 3]]);
    expect(homeRows([1, 2, 3, 4, 5])).toEqual([[1, 2, 3, 4], [5]]);
    expect(homeRows([])).toEqual([]);
    expect(HOME_TWO_ROW_MAX).toBe(8);
  });
  it('leaves room for the next column to peek in on phones', () => {
    expect(homeColumnWidth(360, 1200)).toBeCloseTo(151.2);
    expect(homeColumnWidth(360, 1200) * 2).toBeLessThan(360 - 32);
    expect(homeColumnWidth(1024, 1200)).toBe(236);
  });
});
