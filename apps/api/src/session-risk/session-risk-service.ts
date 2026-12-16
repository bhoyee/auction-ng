import { randomUUID } from 'node:crypto';
import type { AuthIdentity, AuthService } from '../auth/auth-service';
import type { Prisma } from '../generated/prisma/client';
import { requestContext } from '../security/request-context';
import {
  addSessionRisk,
  assessSessionPlace,
  quiet,
  recordEndedSession,
  type RiskResult,
  type RiskSession,
} from './session-risk';
import {
  RecentCounts,
  sessionRiskRules,
  type CountedKind,
} from './session-risk-rules';

type Tx = Prisma.TransactionClient;
type LastSeen = { country: string | null; device: string | null; at: number };

/** Risk while a staff sign-in is in use. The staff policy service asks it. */
export class SessionRiskService {
  private readonly counts = new RecentCounts();
  /** Where each sign-in was last written down, to skip doing it again. */
  private readonly last = new Map<string, LastSeen>();
  private readonly checking = new Map<string, Promise<RiskResult>>();
  constructor(private readonly auth: AuthService) {}

  /** Where this request came from, when that needs writing down. */
  async place(
    userId: string,
    familyId: string,
    proven: boolean,
  ): Promise<RiskResult> {
    const origin = requestContext();
    const country = origin?.country ?? null;
    const device = origin?.device ?? null;
    if (!country && !device) return quiet;
    const last = this.last.get(familyId);
    const now = this.auth.time();
    if (
      last &&
      last.at > now - sessionRiskRules.seenMs &&
      (!country || country === last.country) &&
      (!device || device === last.device)
    )
      return quiet;
    // A page opens with many requests at once: they share one check.
    const key = [familyId, country, device].join('|');
    const running = this.checking.get(key);
    if (running) return running;
    const check = this.write(userId, familyId, (tx, session) =>
      assessSessionPlace(tx, session, { country, device, proven }, now),
    )
      .then((result) => {
        if (this.last.size >= 5000) this.last.clear();
        this.last.set(familyId, { country, device, at: now });
        return result;
      })
      .finally(() => this.checking.delete(key));
    this.checking.set(key, check);
    return check;
  }

  /** One of many different things done, such as an export. */
  async counted(
    userId: string,
    familyId: string,
    kind: CountedKind,
    item: string = randomUUID(),
  ): Promise<RiskResult> {
    const points = this.counts.add(familyId, kind, item, this.auth.time());
    if (!points) return quiet;
    const minutes = sessionRiskRules.counts[kind].withinMs / 60_000;
    const detail = `${this.counts.count(familyId, kind)} in ${minutes} min`;
    return this.write(userId, familyId, (tx, session) =>
      addSessionRisk(tx, session, { kind, points, detail }, this.auth.time()),
    );
  }

  /** A page this person may not open. One mistyped link is nothing. */
  async refused(identity: AuthIdentity, route: string) {
    const familyId = await this.family(identity);
    return familyId
      ? this.counted(identity.user.id, familyId, 'refused-pages', route)
      : quiet;
  }

  async failedConfirmation(identity: AuthIdentity) {
    const familyId = await this.family(identity);
    if (!familyId) return quiet;
    return this.write(identity.user.id, familyId, (tx, session) =>
      addSessionRisk(
        tx,
        session,
        {
          kind: 'failed-confirmation',
          points: sessionRiskRules.points['failed-confirmation'],
        },
        this.auth.time(),
      ),
    );
  }

  private async family(identity: AuthIdentity) {
    const session = await this.auth.db.authSession.findUnique({
      where: { id: identity.sessionId },
      select: { familyId: true },
    });
    return session?.familyId;
  }

  private async write(
    userId: string,
    familyId: string,
    work: (tx: Tx, session: RiskSession) => Promise<RiskResult>,
  ) {
    const result = await this.auth.db.$transaction(async (tx) => {
      const session: RiskSession = { familyId, userId, audience: 'staff' };
      // Waits behind renewals and confirmations, but not behind ordinary work
      // that only refers to this person, and never for long.
      await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${userId}::uuid FOR NO KEY UPDATE`;
      const found = await work(tx, session);
      if (!found.enforced) return found;
      if (found.outcome === 'confirm')
        // Cleared by confirming, like anything unusual about a sign-in.
        await tx.$executeRaw`
          UPDATE staff_sign_ins SET confirmed_until = NULL,
            attention = CASE WHEN 'unusual-activity' = ANY (attention) THEN attention
              ELSE array_append(attention, 'unusual-activity'::varchar) END
          WHERE family_id = ${familyId}::uuid`;
      if (found.outcome === 'end') {
        await this.auth.endSignIn(tx, familyId);
        await recordEndedSession(tx, session, found);
      }
      return found;
    });
    if (result.enforced && result.outcome === 'end')
      this.counts.forget(familyId);
    return result;
  }
}
