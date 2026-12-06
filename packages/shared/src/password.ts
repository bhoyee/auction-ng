// What the sign-up and new-password forms show while a buyer types, on web
// and mobile. The only enforced rules are the server's (12–128 characters)
// plus the two fields matching; strength is advice only. No validation
// library here: the sign-in form is in every page's first load.

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordCheck = {
  key: 'length' | 'match';
  label: string;
  met: boolean;
};
export type PasswordStrength = 'weak' | 'fair' | 'strong';

export function passwordChecks(
  password: string,
  confirm: string,
): PasswordCheck[] {
  return [
    {
      key: 'length',
      label: `At least ${PASSWORD_MIN_LENGTH} characters`,
      met:
        password.length >= PASSWORD_MIN_LENGTH &&
        password.length <= PASSWORD_MAX_LENGTH,
    },
    {
      key: 'match',
      label: 'Both passwords match',
      met: password.length > 0 && password === confirm,
    },
  ];
}

export function passwordReady(password: string, confirm: string): boolean {
  return passwordChecks(password, confirm).every((check) => check.met);
}

/** The first problem to show when the buyer submits, or null. */
export function passwordProblem(
  password: string,
  confirm: string,
): string | null {
  if (password.length < PASSWORD_MIN_LENGTH)
    return `Use at least ${PASSWORD_MIN_LENGTH} characters for your password. You have ${password.length}.`;
  if (password.length > PASSWORD_MAX_LENGTH)
    return `Use at most ${PASSWORD_MAX_LENGTH} characters for your password.`;
  if (password !== confirm)
    return 'The passwords do not match. Enter the same password in both fields.';
  return null;
}

export function passwordStrength(password: string): PasswordStrength {
  if (password.length < PASSWORD_MIN_LENGTH) return 'weak';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) =>
    r.test(password),
  ).length;
  if (password.length >= 16 && kinds >= 3) return 'strong';
  if (password.length >= 20 && kinds >= 2) return 'strong';
  return kinds >= 2 ? 'fair' : 'weak';
}

export const passwordStrengthLabels: Record<PasswordStrength, string> = {
  weak: 'Weak',
  fair: 'Fair',
  strong: 'Strong',
};

// No look-alike characters (0/O, 1/l/I) so it can be read off a screen.
const LOWER = 'abcdefghjkmnpqrstuvwxyz';
const UPPER = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const ALL = LOWER + UPPER + DIGITS;

/**
 * Four groups of four, like "Kp7m-x3Qa-9wRt-h2Ze" (19 characters, about 95
 * bits). `randomBytes` must be a cryptographic source: crypto.getRandomValues
 * on the web, expo-crypto on mobile.
 */
export function generatePassword(
  randomBytes: (count: number) => Uint8Array,
): string {
  const pick = (alphabet: string): string => {
    // Rejection sampling keeps every character equally likely.
    const limit = 256 - (256 % alphabet.length);
    for (;;) {
      for (const byte of randomBytes(16))
        if (byte < limit) return alphabet.charAt(byte % alphabet.length);
    }
  };
  for (;;) {
    const chars = Array.from({ length: 16 }, () => pick(ALL));
    const text = chars.join('');
    // Always mix kinds so no site rule or strength meter calls it weak.
    if (!/[a-z]/.test(text) || !/[A-Z]/.test(text) || !/\d/.test(text))
      continue;
    return [0, 4, 8, 12].map((i) => text.slice(i, i + 4)).join('-');
  }
}
