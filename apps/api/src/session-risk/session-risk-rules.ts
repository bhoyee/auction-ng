// Session risk (owner-approved 2026-12-15, part 3 of 4). What is unusual while
// a sign-in is in use adds points; enough points within an hour ask the person
// to confirm, more end the sign-in. See docs/specs/session-risk.md.
export type RiskKind =
  | 'impossible-travel'
  | 'browser-changed'
  | 'refused-pages'
  | 'many-exports'
  | 'many-profiles'
  | 'failed-confirmation'
  | 'risky-withdrawal';
export type RiskOutcome = 'none' | 'confirm' | 'end' | 'review';

export const sessionRiskRules = {
  /**
   * Points this old no longer count. The same change of place also counts
   * once in this time, so switching a VPN on and off never ends a sign-in.
   */
  windowMs: 60 * 60_000,
  /** A withdrawal looks further back than a page view. */
  withdrawalWindowMs: 24 * 60 * 60_000,
  confirmAt: 40,
  endAt: 80,
  /** How often the place a sign-in is used from is written down. */
  seenMs: 5 * 60_000,
  points: {
    'impossible-travel': 40,
    'browser-changed': 40,
    'failed-confirmation': 15,
  },
  /** Different things of one kind within a time, and when that is a lot. */
  counts: {
    'refused-pages': { withinMs: 10 * 60_000, steps: [8, 20] },
    'many-exports': { withinMs: 60 * 60_000, steps: [6, 15] },
    'many-profiles': { withinMs: 60 * 60_000, steps: [60, 200] },
  },
  /** Points for reaching each of those steps. */
  stepPoints: 40,
} as const;
export type CountedKind = keyof typeof sessionRiskRules.counts;

export function riskOutcome(score: number): RiskOutcome {
  return score >= sessionRiskRules.endAt
    ? 'end'
    : score >= sessionRiskRules.confirmAt
      ? 'confirm'
      : 'none';
}

type Counted = {
  items: Map<string, number>;
  /** The highest step that already added points, and when. */
  scored: { step: number; at: number } | null;
};

/**
 * Counts different things a sign-in did recently. Kept in memory, so ordinary
 * pages cost no database write; a restart starts the count again.
 */
export class RecentCounts {
  private readonly seen = new Map<string, Counted>();

  /**
   * The number of points to add now. Each step adds points once within the
   * risk window: someone whose normal pace sits around a step isn't asked
   * again every time the count moves over it.
   */
  add(familyId: string, kind: CountedKind, item: string, now: number) {
    const rule = sessionRiskRules.counts[kind];
    const key = `${kind}:${familyId}`;
    let entry = this.seen.get(key);
    if (!entry) {
      if (this.seen.size >= 5000) this.prune(now);
      this.seen.set(key, (entry = { items: new Map(), scored: null }));
    }
    const { items } = entry;
    for (const [name, at] of items)
      if (at <= now - rule.withinMs) items.delete(name);
    if (items.has(item)) return 0;
    items.set(item, now);
    const step = Math.max(0, ...rule.steps.filter((n) => n <= items.size));
    const before =
      entry.scored && entry.scored.at > now - sessionRiskRules.windowMs
        ? entry.scored.step
        : 0;
    if (step <= before) return 0;
    entry.scored = { step, at: now };
    return sessionRiskRules.stepPoints;
  }

  count(familyId: string, kind: CountedKind) {
    return this.seen.get(`${kind}:${familyId}`)?.items.size ?? 0;
  }

  forget(familyId: string) {
    for (const kind of Object.keys(sessionRiskRules.counts))
      this.seen.delete(`${kind}:${familyId}`);
  }

  private prune(now: number) {
    const old = now - sessionRiskRules.windowMs;
    for (const [key, { items, scored }] of this.seen)
      if (
        (scored?.at ?? 0) <= old &&
        [...items.values()].every((at) => at <= old)
      )
        this.seen.delete(key);
  }
}
