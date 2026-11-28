import { describe, expect, it } from 'vitest';
import { safeMobilePath } from '../apps/mobile/lib/mobile-path';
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
