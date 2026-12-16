import { expect, it } from 'vitest';
import {
  nextSignInFailure,
  signInLockLength,
  signInLockRules,
} from '../packages/shared/src/sign-in-lock';

const now = Date.parse('2026-12-16T12:00:00Z');
const state = (failedAttempts: number, lockLevel: number, agoMs = 1000) => ({
  failedAttempts,
  lockLevel,
  lastFailedAt: new Date(now - agoMs),
});
const day = signInLockRules.forgetMs;

it.each([
  ['the first wrong try', null, 1, 0, null],
  ['a fourth', state(3, 0), 4, 0, null],
  ['a fifth', state(4, 0), 0, 1, 15],
  ['a fifth after one lock', state(4, 1), 0, 2, 60],
  ['a fifth after two', state(4, 2), 0, 3, 240],
  ['a fifth after three', state(4, 3), 0, 3, 240],
  ['just under a day later', state(4, 2, day - 1), 0, 3, 240],
  ['a day later', state(4, 2, day), 1, 0, null],
  ['a count with no date', { ...state(4, 2), lastFailedAt: null }, 1, 0, null],
])('%s', (_name, before, failedAttempts, lockLevel, minutes) => {
  expect(nextSignInFailure(before, now)).toEqual({
    failedAttempts,
    lockLevel,
    lockMs: minutes === null ? null : minutes * 60_000,
  });
});

it('says how long in plain words', () => {
  expect(signInLockRules.locksMs.map(signInLockLength)).toEqual([
    '15 minutes',
    '1 hour',
    '4 hours',
  ]);
});
