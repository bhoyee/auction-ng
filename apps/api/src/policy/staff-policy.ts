import { staffPolicyRules, type StaffAttention } from '@auction-ng/shared';
import { TOR_COUNTRY } from '../security/client-country';
import type { Sensitivity } from './staff-route-sensitivity';

// The staff access decision, as pure functions of the request's context so
// every rule is covered by table tests. The guard gathers the context.
export type StaffPolicyContext = {
  now: number;
  sensitivity: Sensitivity;
  twoStepOn: boolean;
  twoStepDueAt: Date | null;
  /** Reasons this sign-in still has to be confirmed. */
  attention: readonly StaffAttention[];
  /** Country of this request; null when unknown. */
  country: string | null;
  /** Countries accepted for this sign-in. */
  countries: readonly string[];
  confirmedUntil: Date | null;
};
export type StaffPolicyDecision =
  | { allow: true }
  | { allow: false; need: 'setup' | 'confirm'; reasons: StaffAttention[] };

export function decideStaffAccess(
  context: StaffPolicyContext,
): StaffPolicyDecision {
  // A person's own sign-in and security pages always open: they are how
  // someone gets out of every other answer here.
  if (context.sensitivity === 'account') return { allow: true };
  if (
    !context.twoStepOn &&
    context.twoStepDueAt &&
    context.twoStepDueAt.getTime() <= context.now
  )
    return { allow: false, need: 'setup', reasons: [] };
  const reasons = [...context.attention];
  if (
    context.country &&
    !context.countries.includes(context.country) &&
    !reasons.includes('new-country')
  )
    reasons.push('new-country');
  // A different country or an unconfirmed sign-in also cancels a recent
  // confirmation, so a stolen session can't use the real person's.
  if (reasons.length) return { allow: false, need: 'confirm', reasons };
  if (
    context.sensitivity !== 'normal' &&
    (!context.confirmedUntil || context.confirmedUntil.getTime() <= context.now)
  )
    return { allow: false, need: 'confirm', reasons: [] };
  return { allow: true };
}

/**
 * Whether this hour is far from every hour the person usually signs in at.
 * Hours are compared in UTC around the clock, so it works in any time zone.
 * Says nothing until there are enough sign-ins to know someone's habits.
 */
export function unusualHour(now: Date, earlier: readonly Date[]) {
  if (earlier.length < staffPolicyRules.usualHoursMinimum) return false;
  const hour = now.getUTCHours();
  return !earlier.some((at) => {
    const apart = Math.abs(at.getUTCHours() - hour);
    return Math.min(apart, 24 - apart) <= staffPolicyRules.usualHoursMargin;
  });
}

/** What is out of the ordinary about a new sign-in. */
export function signInAttention(input: {
  /** Nobody is surprised by the first sign-in right after setup. */
  first: boolean;
  newDevice: boolean;
  country: string | null;
  usualCountries: readonly string[];
  now: Date;
  earlier: readonly Date[];
}): StaffAttention[] {
  if (input.first) return [];
  const found: StaffAttention[] = [];
  if (input.newDevice) found.push('new-device');
  if (input.country && !input.usualCountries.includes(input.country))
    found.push('new-country');
  if (unusualHour(input.now, input.earlier)) found.push('unusual-hour');
  return found;
}

/** Tor is accepted for one confirmed sign-in but never remembered. */
export const usualCountriesFrom = (
  rows: readonly { countries: string[] }[],
) => [
  ...new Set(
    rows.flatMap((row) => row.countries).filter((code) => code !== TOR_COUNTRY),
  ),
];
