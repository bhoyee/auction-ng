// Owner decision 2026-12-11: remind buyers and staff who haven't turned on
// two-step sign-in. It stays optional, so the reminder is calm (brand colours,
// never red), can be hidden for a week, and goes once 2FA is on.

export const TWO_FACTOR_REMINDER_SNOOZE_DAYS = 7;
const SNOOZE_MS = TWO_FACTOR_REMINDER_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

export const TWO_FACTOR_REMINDER_TITLE =
  'Protect your account with two-step sign-in';
export const TWO_FACTOR_REMINDER_BUYER_MESSAGE =
  'Add a code from an authenticator app when you sign in, withdraw or change your bank. It stops someone who learns your password from reaching your wallet.';
export const TWO_FACTOR_REMINDER_STAFF_MESSAGE =
  'Add a code from an authenticator app when you sign in. It stops someone who learns your password from using your staff account.';

/** Storage key per account, so one person hiding it doesn't hide it for another. */
export function twoFactorReminderKey(ownerId: string) {
  return `agn.two-factor-reminder.v1.${ownerId}`;
}

/** The time to save when someone hides the reminder. */
export function twoFactorReminderSnoozeUntil(now: number) {
  return String(now + SNOOZE_MS);
}

/**
 * Show only when we know 2FA is off. Unknown status (still loading, or an
 * older server) shows nothing rather than nagging someone who has it on.
 */
export function twoFactorReminderDue(
  enabled: boolean | undefined,
  snoozedUntil: string | null | undefined,
  now: number,
) {
  if (enabled !== false) return false;
  const until = Number(snoozedUntil);
  if (!snoozedUntil || !Number.isFinite(until)) return true;
  // A saved time more than a week ahead (clock change, tampering) is ignored
  // so the reminder can't be hidden for ever.
  return now >= until || until - now > SNOOZE_MS;
}
