import type { Prisma } from '../generated/prisma/client';
import { encryptPii } from '../security/pii';
import { requestContext } from '../security/request-context';
import { impossibleTravel, knownCountry } from './country-distance';
import {
  riskOutcome,
  sessionRiskRules,
  type RiskKind,
  type RiskOutcome,
} from './session-risk-rules';

type Tx = Prisma.TransactionClient;
export type RiskSession = {
  familyId: string;
  userId: string;
  audience: 'staff' | 'buyer';
};
export type RiskResult = {
  outcome: RiskOutcome;
  score: number;
  enforced: boolean;
  eventId: string | null;
};
export const quiet: RiskResult = {
  outcome: 'none',
  score: 0,
  enforced: false,
  eventId: null,
};

/**
 * Only SESSION_RISK_MODE=enforce acts on what is found. Anything else writes
 * it down and changes nothing for anyone.
 */
export const sessionRiskEnforced = () =>
  process.env.SESSION_RISK_MODE === 'enforce';

/** Points since the last confirmation, within the window. */
export async function sessionRiskScore(
  tx: Tx,
  session: RiskSession,
  now: number,
  windowMs: number = sessionRiskRules.windowMs,
) {
  const [row] = await tx.$queryRaw<{ score: number }[]>`
    SELECT coalesce(sum(e.points), 0)::int AS score
    FROM session_risk_events e
    LEFT JOIN session_risk_states s ON s.family_id = e.family_id
    WHERE e.family_id = ${session.familyId}::uuid
      AND e.created_at > ${new Date(now - windowMs)}
      AND (s.settled_at IS NULL OR e.created_at > s.settled_at)`;
  return row?.score ?? 0;
}

/** Writes one unusual thing down. The caller holds the lock on the user. */
export async function addSessionRisk(
  tx: Tx,
  session: RiskSession,
  signal: {
    kind: RiskKind;
    points: number;
    detail?: string;
    /** The country or browser it turned up in. */
    place?: string;
    /** Decided elsewhere, for a withdrawal. */
    outcome?: RiskOutcome;
  },
  now: number,
): Promise<RiskResult> {
  const score = (await sessionRiskScore(tx, session, now)) + signal.points;
  const reached = riskOutcome(score);
  const outcome =
    signal.outcome ??
    // Buyers are never interrupted: only a very risky renewal ends.
    (session.audience === 'buyer' && reached === 'confirm' ? 'none' : reached);
  const enforced = outcome !== 'none' && sessionRiskEnforced();
  const event = await tx.sessionRiskEvent.create({
    data: {
      familyId: session.familyId,
      userId: session.userId,
      audience: session.audience,
      kind: signal.kind,
      points: signal.points,
      score,
      outcome,
      enforced,
      detail: (signal.detail ?? '').slice(0, 120),
      place: signal.place ?? '',
      createdAt: new Date(now),
    },
    select: { id: true },
  });
  return { outcome, score, enforced, eventId: event.id };
}

/**
 * Compares this request with where the sign-in was last seen. A new address
 * alone means nothing here: only a country nobody could have reached in time,
 * or the same sign-in turning up in a different browser.
 */
export async function assessSessionPlace(
  tx: Tx,
  session: RiskSession,
  seen: {
    country: string | null;
    device: string | null;
    /** This sign-in has just been proven, so its first place is accepted. */
    proven?: boolean;
  },
  now: number,
): Promise<RiskResult> {
  const state = await tx.sessionRiskState.findUnique({
    where: { familyId: session.familyId },
  });
  // A new sign-in is compared with the person's latest other one.
  const before =
    state ??
    (seen.proven
      ? null
      : await tx.sessionRiskState.findFirst({
          where: {
            userId: session.userId,
            country: { not: null },
            countryAt: { gt: new Date(now - 24 * 60 * 60_000) },
          },
          orderBy: { countryAt: 'desc' },
        }));
  const found: {
    kind: 'impossible-travel' | 'browser-changed';
    detail: string;
    place: string;
    /** Where the person last proved it was them. */
    own: string | null;
  }[] = [];
  if (seen.country && before?.country && before.countryAt) {
    const elapsed = now - before.countryAt.getTime();
    if (impossibleTravel(before.country, seen.country, elapsed))
      found.push({
        kind: 'impossible-travel',
        detail: `${before.country} to ${seen.country} in ${Math.round(elapsed / 60_000)} min`,
        place: seen.country,
        own: state?.settledCountry ?? null,
      });
  }
  if (state?.deviceLabel && seen.device && state.deviceLabel !== seen.device)
    found.push({
      kind: 'browser-changed',
      detail: `${state.deviceLabel} to ${seen.device}`,
      place: seen.device,
      own: state.settledDevice,
    });
  const place = {
    // Tor has no place: it must not hide where the sign-in was before it.
    ...(seen.country && knownCountry(seen.country)
      ? { country: seen.country, countryAt: new Date(now) }
      : {}),
    ...(seen.device ? { deviceLabel: seen.device } : {}),
  };
  await tx.sessionRiskState.upsert({
    where: { familyId: session.familyId },
    create: { familyId: session.familyId, userId: session.userId, ...place },
    update: place,
  });
  let result = quiet;
  for (const { own, ...signal } of found) {
    let points: number = sessionRiskRules.points[signal.kind];
    const last = await tx.sessionRiskEvent.findFirst({
      where: {
        familyId: session.familyId,
        kind: signal.kind,
        createdAt: { gt: new Date(now - sessionRiskRules.windowMs) },
      },
      orderBy: { createdAt: 'desc' },
      select: { place: true, createdAt: true },
    });
    if (last) {
      // Moving back and forth counts once. The exception: the person was
      // asked about this very place and proved themselves from another one,
      // so whoever is back there isn't them.
      const disowned =
        !!state?.settledAt &&
        last.createdAt <= state.settledAt &&
        last.place === signal.place &&
        !!own &&
        own !== signal.place;
      if (!disowned) continue;
      points = sessionRiskRules.endAt;
    }
    result = await addSessionRisk(tx, session, { ...signal, points }, now);
  }
  return result;
}

/** Runs a risk step so its failure undoes only itself, never the caller. */
async function apart<T, F>(
  tx: Tx,
  what: string,
  failed: F,
  work: () => Promise<T>,
): Promise<T | F> {
  await tx.$executeRaw`SAVEPOINT session_risk`;
  try {
    const result = await work();
    await tx.$executeRaw`RELEASE SAVEPOINT session_risk`;
    return result;
  } catch (error) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT session_risk`;
    console.error(`Session risk check failed at ${what}`, {
      error: error instanceof Error ? error.name : 'unknown',
    });
    return failed;
  }
}

/**
 * The person has just proved it's them: earlier points stop counting, and
 * the place they did it from is where this sign-in belongs.
 */
export const settleSessionRisk = (tx: Tx, sessionId: string, now: number) =>
  apart(tx, 'confirmation', undefined, async () => {
    const session = await tx.authSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: { familyId: true, userId: true },
    });
    const country = requestContext()?.country ?? null;
    const device = requestContext()?.device ?? null;
    const place = {
      settledAt: new Date(now),
      settledCountry: country,
      settledDevice: device,
      ...(country && knownCountry(country)
        ? { country, countryAt: new Date(now) }
        : {}),
      ...(device ? { deviceLabel: device } : {}),
    };
    await tx.sessionRiskState.upsert({
      where: { familyId: session.familyId },
      create: { ...session, ...place },
      update: place,
    });
  });

/** The audit log keeps it, and admins hear when it was a staff sign-in. */
export async function recordEndedSession(
  tx: Tx,
  session: RiskSession,
  result: RiskResult,
) {
  await tx.auditLog.create({
    data: {
      action: 'session.ended_risk',
      entityType: 'user',
      entityId: session.userId,
      afterCiphertext: encryptPii(
        JSON.stringify({ score: result.score, event: result.eventId }),
        'audit',
      ),
    },
  });
  if (session.audience === 'staff' && result.eventId)
    await tx.staffActivityEvent.createMany({
      skipDuplicates: true,
      data: [
        {
          sourceKey: 'security.session:' + session.familyId,
          kind: 'security.session',
          entityId: result.eventId,
        },
      ],
    });
}

const buyerPlace = (client: string) => ({
  country: requestContext()?.country ?? null,
  // The app has no browser to compare.
  device: client === 'web' ? (requestContext()?.device ?? null) : null,
});

/**
 * A buyer's sign-in is checked when it renews, never while browsing or
 * bidding. Returns true when it must end. A failed check never signs anyone
 * out. Runs inside the renewal, which holds the locks.
 */
export async function renewalEndsForRisk(
  tx: Tx,
  session: { familyId: string; userId: string; client: string },
  now: number,
) {
  const who: RiskSession = {
    familyId: session.familyId,
    userId: session.userId,
    audience: 'buyer',
  };
  return apart(tx, 'renewal', false, async () => {
    const result = await assessSessionPlace(
      tx,
      who,
      buyerPlace(session.client),
      now,
    );
    const ends = result.enforced && result.outcome === 'end';
    if (ends) await recordEndedSession(tx, who, result);
    return ends;
  });
}

/**
 * Whether a withdrawal should wait for staff because of its sign-in: the
 * reasons to show them, or null to carry on. 'failed' means it couldn't be
 * checked, which holds the withdrawal too; while only recording it must not
 * touch anyone's money. Either way the caller's other checks stand.
 */
export const riskyWithdrawal = (
  tx: Tx,
  session: { familyId: string; userId: string; client: string },
  now: number,
) =>
  apart(
    tx,
    'withdrawal',
    sessionRiskEnforced() ? ('failed' as const) : null,
    () => withdrawalEvidence(tx, session, now),
  );

async function withdrawalEvidence(
  tx: Tx,
  session: { familyId: string; userId: string; client: string },
  now: number,
) {
  const who: RiskSession = {
    familyId: session.familyId,
    userId: session.userId,
    audience: 'buyer',
  };
  await assessSessionPlace(tx, who, buyerPlace(session.client), now);
  const windowMs = sessionRiskRules.withdrawalWindowMs;
  const score = await sessionRiskScore(tx, who, now, windowMs);
  if (score < sessionRiskRules.confirmAt) return null;
  const { enforced } = await addSessionRisk(
    tx,
    who,
    {
      kind: 'risky-withdrawal',
      points: 0,
      outcome: 'review',
      detail: `${score} points in 24 hours`,
    },
    now,
  );
  if (!enforced) return null;
  const events = await tx.sessionRiskEvent.findMany({
    where: {
      familyId: who.familyId,
      points: { gt: 0 },
      createdAt: { gt: new Date(now - windowMs) },
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: { kind: true, detail: true },
  });
  return events.map((event) => ({
    label:
      event.kind === 'impossible-travel'
        ? 'Sign-in used from two far-apart countries'
        : 'Sign-in moved to another browser',
    value: event.detail,
  }));
}
