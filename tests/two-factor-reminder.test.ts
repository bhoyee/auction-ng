import { describe, expect, it } from 'vitest';
import {
  twoFactorReminderDue,
  twoFactorReminderKey,
  twoFactorReminderSnoozeUntil,
} from '../packages/shared/src/two-factor-reminder';

const now = Date.UTC(2026, 11, 12, 9);
const day = 24 * 60 * 60 * 1000;

describe('twoFactorReminderDue', () => {
  it('shows only when two-step sign-in is known to be off', () => {
    expect(twoFactorReminderDue(false, null, now)).toBe(true);
    expect(twoFactorReminderDue(true, null, now)).toBe(false);
    expect(twoFactorReminderDue(undefined, null, now)).toBe(false);
  });

  it('stays hidden for seven days after it is hidden, then returns', () => {
    const until = twoFactorReminderSnoozeUntil(now);
    expect(twoFactorReminderDue(false, until, now)).toBe(false);
    expect(twoFactorReminderDue(false, until, now + 7 * day - 1)).toBe(false);
    expect(twoFactorReminderDue(false, until, now + 7 * day)).toBe(true);
  });

  it('ignores a broken or far-future saved time', () => {
    expect(twoFactorReminderDue(false, 'soon', now)).toBe(true);
    expect(twoFactorReminderDue(false, '', now)).toBe(true);
    expect(twoFactorReminderDue(false, String(now + 30 * day), now)).toBe(true);
  });

  it('keeps a separate key per account', () => {
    expect(twoFactorReminderKey('a')).not.toBe(twoFactorReminderKey('b'));
  });
});
