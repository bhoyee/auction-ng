import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buyerPasswordSchema,
  generatePassword,
  passwordChecks,
  passwordProblem,
  passwordReady,
  passwordStrength,
} from '../packages/shared/src/index';

describe('buyer password checks', () => {
  it.each([
    ['', '', false, false],
    ['short-one', 'short-one', false, true],
    ['twelve-chars', 'twelve-chars', true, true],
    ['twelve-chars', 'twelve-charz', true, false],
    ['x'.repeat(129), 'x'.repeat(129), false, true],
  ])('%j / %j', (password, confirm, length, match) => {
    const checks = passwordChecks(password, confirm);
    expect(checks.find((c) => c.key === 'length')?.met).toBe(length);
    expect(checks.find((c) => c.key === 'match')?.met).toBe(match);
    expect(passwordReady(password, confirm)).toBe(length && match);
    // The length tick agrees with what the server accepts.
    expect(length).toBe(buyerPasswordSchema.safeParse(password).success);
  });

  it('explains the first problem in plain words', () => {
    expect(passwordProblem('abc', 'abc')).toBe(
      'Use at least 12 characters for your password. You have 3.',
    );
    expect(passwordProblem('twelve-chars', 'other')).toMatch(/do not match/);
    expect(passwordProblem('twelve-chars', 'twelve-chars')).toBeNull();
  });

  it.each([
    ['abcdefghijk', 'weak'],
    ['abcdefghijkl', 'weak'],
    ['abcdefghijk1', 'fair'],
    ['Abcdefghijklmn1!', 'strong'],
    ['correct horse battery staple', 'strong'],
  ] as const)('strength of %j is %s', (password, strength) => {
    expect(passwordStrength(password)).toBe(strength);
  });
});

describe('generatePassword', () => {
  it('makes readable, strong passwords the server accepts', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const value = generatePassword((n) => new Uint8Array(randomBytes(n)));
      expect(value).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
      expect(value).not.toMatch(/[01OIl]/);
      expect(buyerPasswordSchema.safeParse(value).success).toBe(true);
      expect(passwordStrength(value)).toBe('strong');
      seen.add(value);
    }
    expect(seen.size).toBe(200);
  });

  it('skips biased bytes instead of wrapping them', () => {
    // 255 is above the unbiased limit for every alphabet here; then cycle.
    let n = 0;
    const value = generatePassword((count) =>
      Uint8Array.from({ length: count }, () => (n++ % 3 === 0 ? 255 : n % 200)),
    );
    expect(value).toHaveLength(19);
  });
});
