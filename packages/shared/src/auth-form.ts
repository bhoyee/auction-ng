// Sign-in and sign-up form rules with no validation library, so the buyer
// site can check fields instantly without adding zod to every page's first
// load (the sign-in form is part of the shell). The server's zod schemas in
// auth-schemas.ts use these same values.

/** Seconds before another email code can be asked for. */
export const RESEND_CODE_AFTER_SECONDS = 60;

/**
 * A Nigerian mobile number as people write it: exactly 11 digits, starting
 * 070, 080, 081, 090 or 091 (owner, 2026-12-02), or 071 or 072 for newer
 * virtual networks (owner, 2026-12-05).
 */
export const NIGERIAN_MOBILE_PATTERN = /^0(7[0-2]|8[01]|9[01])\d{8}$/;

/**
 * What to show under the phone field as soon as the buyer leaves it, or
 * null when it is fine. Empty is left to the submit check.
 */
export function phoneFieldProblem(value: string): string | null {
  const digits = value.trim();
  if (!digits || NIGERIAN_MOBILE_PATTERN.test(digits)) return null;
  return 'Invalid Nigerian mobile number';
}
