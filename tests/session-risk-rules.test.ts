import { describe, expect, it } from 'vitest';
import {
  countryDistanceKm,
  impossibleTravel,
} from '../apps/api/src/session-risk/country-distance';
import {
  RecentCounts,
  riskOutcome,
  sessionRiskRules,
} from '../apps/api/src/session-risk/session-risk-rules';

// Session risk (2026-12-16): the pure rules.
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('travel between countries', () => {
  it('knows roughly how far apart countries are', () => {
    const far = countryDistanceKm('NG', 'US') ?? 0;
    expect(far).toBeGreaterThan(9_500);
    expect(far).toBeLessThan(11_500);
    expect(countryDistanceKm('NG', 'NG')).toBe(0);
    expect(countryDistanceKm('NG', 'GB')).toBe(countryDistanceKm('GB', 'NG'));
  });

  it.each([
    ['US', 'NG', 20 * MIN, true],
    ['NG', 'GB', 30 * MIN, true],
    ['NG', 'CN', 2 * HOUR, true],
    // A real flight.
    ['US', 'NG', 11 * HOUR, false],
    ['GB', 'NG', 6 * HOUR, false],
    // Neighbours, and a phone roaming near a border.
    ['NG', 'BJ', 0, false],
    ['NG', 'GH', MIN, false],
    ['US', 'CA', 0, false],
    ['GB', 'DE', 0, false],
    // Places we can't judge: Tor, unknown codes.
    ['NG', 'T1', 0, false],
    ['ZZ', 'NG', 0, false],
    ['NG', 'NG', 0, false],
    // A clock that went backwards is not time travel to judge harder.
    ['NG', 'GH', -HOUR, false],
  ] as const)('%s to %s after %i ms: %s', (from, to, ms, expected) => {
    expect(impossibleTravel(from, to, ms)).toBe(expected);
  });
});

it.each([
  [0, 'none'],
  [39, 'none'],
  [40, 'confirm'],
  [79, 'confirm'],
  [80, 'end'],
  [200, 'end'],
] as const)('a score of %i means %s', (score, outcome) => {
  expect(riskOutcome(score)).toBe(outcome);
});

it('never ends a sign-in for a single unusual thing', () => {
  for (const points of [
    ...Object.values(sessionRiskRules.points),
    sessionRiskRules.stepPoints,
  ])
    expect(riskOutcome(points)).not.toBe('end');
});

describe('counting different things', () => {
  it('adds points only as a step is reached', () => {
    const counts = new RecentCounts();
    const points = Array.from({ length: 25 }, (_, i) =>
      counts.add('a', 'refused-pages', 'page ' + i, 1000 + i),
    );
    expect(points.flatMap((p, i) => (p ? [i + 1] : []))).toEqual([8, 20]);
  });

  it('does not ask again each time a steady pace moves over a step', () => {
    const counts = new RecentCounts();
    const asked: number[] = [];
    // One new buyer profile a minute, for three hours.
    for (let minute = 0; minute < 180; minute++)
      if (counts.add('a', 'many-profiles', 'buyer ' + minute, minute * MIN))
        asked.push(minute);
    expect(asked).toEqual([59, 119, 179]);
  });

  it('the same few pages again later add nothing', () => {
    const counts = new RecentCounts();
    let points = 0;
    for (const at of [0, 11 * MIN, 22 * MIN])
      for (let i = 0; i < 8; i++)
        points += counts.add('a', 'refused-pages', 'page ' + i, HOUR + at + i);
    expect(points).toBe(40);
  });

  it('counts the same page once, and each sign-in on its own', () => {
    const counts = new RecentCounts();
    for (let i = 0; i < 50; i++)
      expect(counts.add('a', 'refused-pages', 'same', 1000 + i)).toBe(0);
    expect(counts.count('a', 'refused-pages')).toBe(1);
    expect(counts.count('b', 'refused-pages')).toBe(0);
  });

  it('forgets what is older than the window', () => {
    const counts = new RecentCounts();
    const { withinMs } = sessionRiskRules.counts['many-exports'];
    for (let i = 0; i < 5; i++) counts.add('a', 'many-exports', 'x' + i, 1000);
    expect(counts.add('a', 'many-exports', 'late', 1000 + withinMs)).toBe(0);
    expect(counts.count('a', 'many-exports')).toBe(1);
  });
});
