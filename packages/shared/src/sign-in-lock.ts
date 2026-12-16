/**
 * Account lockout for buyers and staff (owner-approved 2026-12-16). Every
 * fifth wrong password in a row locks sign-in, for longer each time.
 */
export const signInLockRules = {
  /** Wrong tries in a row before a lock. */
  maxFailures: 5,
  /** The first lock, the second, then the third and every one after. */
  locksMs: [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000],
  /** This long without a wrong try goes back to the first lock. */
  forgetMs: 24 * 60 * 60_000,
  /** A buyer's device signed in within this time keeps its own count. */
  knownDeviceMs: 90 * 24 * 60 * 60_000,
} as const;

export type SignInFailures = {
  failedAttempts: number;
  lockLevel: number;
  lastFailedAt: Date | null;
};

/** The new state after one more wrong try. `lockMs` is null without a lock. */
export function nextSignInFailure(
  state: SignInFailures | null | undefined,
  now: number,
) {
  const current =
    state?.lastFailedAt &&
    now - state.lastFailedAt.getTime() < signInLockRules.forgetMs
      ? state
      : { failedAttempts: 0, lockLevel: 0 };
  const failedAttempts = current.failedAttempts + 1;
  if (failedAttempts < signInLockRules.maxFailures)
    return { failedAttempts, lockLevel: current.lockLevel, lockMs: null };
  const { locksMs } = signInLockRules;
  return {
    failedAttempts: 0,
    lockLevel: Math.min(current.lockLevel + 1, locksMs.length),
    lockMs: locksMs[Math.min(current.lockLevel, locksMs.length - 1)] as number,
  };
}

/** "15 minutes", "1 hour" or "4 hours". */
export function signInLockLength(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? '1 hour' : `${hours} hours`;
}
