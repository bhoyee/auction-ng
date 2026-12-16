import {
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  STAFF_CONFIRM_REQUIRED,
  STAFF_TWO_STEP_SETUP,
  staffConfirmChallengeSchema,
  staffConfirmFinishSchema,
  staffConfirmStartSchema,
  staffConfirmStatusSchema,
  staffPolicyRules,
  staffRoles,
  type StaffAttention,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity, AuthService } from '../auth/auth-service';
import { verifyStaffPassword } from '../auth/staff-crypto';
import { consumeTwoFactor, factorError } from '../auth/two-factor-proof';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import { requestContext } from '../security/request-context';
import {
  sessionRiskEnforced,
  type RiskResult,
} from '../session-risk/session-risk';
import type { SessionRiskService } from '../session-risk/session-risk-service';
import { confirmStaffSignIn } from './staff-confirmation';
import { decideStaffAccess, usualCountriesFrom } from './staff-policy';
import type { Sensitivity } from './staff-route-sensitivity';

type Tx = Prisma.TransactionClient;
const PURPOSE = 'staff-confirm';
const CODE_MS = 5 * 60_000;
const payloadSchema = z
  .object({ passwordHash: z.string(), version: z.number().int() })
  .strict();
const fieldError = (field: string, message: string, status: 400 | 409) =>
  new HttpException({ code: 'FIELD_ERROR', field, message }, status);
type SignInRow = {
  family_id: string | null;
  authenticator_enabled: boolean;
  two_step_due_at: Date | null;
  countries: string[] | null;
  attention: StaffAttention[] | null;
  confirmed_until: Date | null;
};
/** Exports and reveals, which the session risk rules count. */
const takesData = /export|reveal|\/link$/;
const PROFILE = 'GET admin/buyers/:id';

/**
 * Staff access policy (2026-12-15). Runs on every staff request after the
 * permission check, with the context of that request; and lets staff confirm
 * it's them. The decision itself is in staff-policy.ts.
 */
export class StaffPolicyService {
  constructor(
    private readonly auth: AuthService,
    private readonly risk: SessionRiskService,
  ) {}

  isStaff(identity: AuthIdentity) {
    return staffRoles.some((role) => role === identity.user.role);
  }

  private async context(identity: AuthIdentity) {
    const [row] = await this.auth.db.$queryRaw<SignInRow[]>`
      SELECT s.family_id, u.authenticator_enabled, c.two_step_due_at,
        s.countries, s.attention, s.confirmed_until
      FROM auth_sessions a
      JOIN users u ON u.id = a.user_id
      LEFT JOIN staff_credentials c ON c.user_id = u.id
      LEFT JOIN staff_sign_ins s ON s.family_id = a.family_id
      WHERE a.id = ${identity.sessionId}::uuid AND a.user_id = ${identity.user.id}::uuid`;
    if (!row) throw new UnauthorizedException();
    const country = requestContext()?.country ?? null;
    let countries = row.countries ?? [];
    // Moving between places the person already works from is fine: remember
    // it on this sign-in. Anywhere else is for the policy to question.
    if (country && row.family_id && !countries.includes(country)) {
      const usual = await this.usualCountries(identity.user.id);
      if (usual.includes(country)) {
        await this.auth.db.$executeRaw`
          UPDATE staff_sign_ins SET countries = array_append(countries, ${country}::varchar)
          WHERE family_id = ${row.family_id}::uuid AND NOT (${country}::varchar = ANY (countries))`;
        countries = [...countries, country];
      }
    }
    return {
      familyId: row.family_id,
      now: this.auth.time(),
      twoStepOn: row.authenticator_enabled,
      twoStepDueAt: row.two_step_due_at,
      // Back to only recording: nobody is asked for this any more.
      attention: (row.attention ?? []).filter(
        (reason) => reason !== 'unusual-activity' || sessionRiskEnforced(),
      ),
      country,
      countries,
      confirmedUntil: row.confirmed_until,
    };
  }

  private async usualCountries(userId: string) {
    return usualCountriesFrom(
      await this.auth.db.staffSignIn.findMany({
        where: {
          userId,
          countries: { isEmpty: false },
          createdAt: {
            gt: new Date(this.auth.time() - staffPolicyRules.usualCountryMs),
          },
        },
        select: { countries: true },
        distinct: ['countries'],
        take: 50,
      }),
    );
  }

  /** Refuses the request unless the policy allows it. */
  async enforce(
    identity: AuthIdentity,
    sensitivity: Sensitivity,
    target?: { route: string; id?: string },
  ) {
    if (sensitivity === 'account') return;
    const context = await this.context(identity);
    const { familyId } = context;
    const attention = [...context.attention];
    if (
      familyId &&
      (await this.risky(sensitivity, () =>
        this.risk.place(
          identity.user.id,
          familyId,
          !!context.confirmedUntil &&
            context.confirmedUntil.getTime() > context.now,
        ),
      )) &&
      !attention.includes('unusual-activity')
    )
      attention.push('unusual-activity');
    const decision = decideStaffAccess({ ...context, attention, sensitivity });
    if (!decision.allow) throw this.refusal(decision.need);
    const kind =
      target?.route === PROFILE
        ? ('many-profiles' as const)
        : sensitivity === 'sensitive' && target && takesData.test(target.route)
          ? ('many-exports' as const)
          : null;
    if (
      kind &&
      familyId &&
      (await this.risky(sensitivity, () =>
        this.risk.counted(
          identity.user.id,
          familyId,
          kind,
          kind === 'many-profiles' ? target?.id : undefined,
        ),
      ))
    )
      throw this.refusal('confirm');
  }

  /** A page the permission check refused; many different ones are a signal. */
  async refused(identity: AuthIdentity, route: string) {
    if (this.isStaff(identity))
      await this.risky('normal', () => this.risk.refused(identity, route));
  }

  /**
   * Runs a risk check. True when the person must confirm; a sign-in that has
   * just been ended stops here. If the check itself fails, ordinary work goes
   * on and sensitive actions wait.
   */
  private async risky(
    sensitivity: Sensitivity,
    check: () => Promise<RiskResult>,
  ) {
    let result: RiskResult;
    try {
      result = await check();
    } catch (error) {
      console.error('Session risk check failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      if (sessionRiskEnforced() && sensitivity !== 'normal')
        throw new ServiceUnavailableException(
          'We can’t check this action right now. Nothing was done. Try again in a minute.',
        );
      return false;
    }
    if (!result.enforced) return false;
    if (result.outcome === 'end')
      throw new UnauthorizedException(
        'This sign-in was ended to protect your account. Sign in again.',
      );
    return result.outcome === 'confirm';
  }

  private refusal(need: 'setup' | 'confirm') {
    return new HttpException(
      need === 'setup'
        ? {
            code: STAFF_TWO_STEP_SETUP,
            message:
              'Turn on two-step sign-in to keep using the staff portal. Reload this page to set it up.',
          }
        : {
            code: STAFF_CONFIRM_REQUIRED,
            message:
              'Confirm it’s you to continue. If no box opened, reload this page.',
          },
      403,
    );
  }

  async status(identity: AuthIdentity) {
    const context = await this.context(identity);
    const decision = decideStaffAccess({ ...context, sensitivity: 'normal' });
    return staffConfirmStatusSchema.parse({
      state: decision.allow ? 'ok' : decision.need,
      reasons: decision.allow ? [] : decision.reasons,
      authenticator: context.twoStepOn,
      twoStepDueAt: context.twoStepOn
        ? null
        : (context.twoStepDueAt?.toISOString() ?? null),
      confirmedUntil:
        context.confirmedUntil && context.confirmedUntil.getTime() > context.now
          ? context.confirmedUntil.toISOString()
          : null,
      serverTime: new Date(context.now).toISOString(),
    });
  }

  /** The signed-in staff member, with this sign-in still valid. */
  private async lock(tx: Tx, identity: AuthIdentity) {
    await tx.$queryRaw`SELECT id FROM users WHERE id=${identity.user.id}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id=${identity.sessionId}::uuid FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({
      where: { id: identity.user.id },
      include: { staffCredential: true },
    });
    const now = new Date(this.auth.time());
    const session = await tx.authSession.findFirst({
      where: {
        id: identity.sessionId,
        userId: user.id,
        revokedAt: null,
        OR: [{ staffAuthenticated: true }, { staffMfa: true }],
        accessExpiresAt: { gt: now },
        expiresAt: { gt: now },
        authenticatorVersion: user.authenticatorVersion,
      },
    });
    if (
      !session ||
      user.status !== 'active' ||
      !user.staffCredential ||
      !staffRoles.some((role) => role === user.role)
    )
      throw new UnauthorizedException();
    return { user, credential: user.staffCredential };
  }

  private async refuseLocked(userId: string) {
    const credential = await this.auth.db.staffCredential.findUnique({
      where: { userId },
      select: { lockedUntil: true },
    });
    if (
      credential?.lockedUntil &&
      credential.lockedUntil.getTime() > this.auth.time()
    )
      throw new HttpException('Too many attempts. Try again later.', 429);
  }

  /** Without an authenticator: check the password and email a code. */
  async start(identity: AuthIdentity, input: unknown, ip: string) {
    await this.auth.securityRate(identity.user.id, ip);
    const value = staffConfirmStartSchema.parse(input);
    await this.refuseLocked(identity.user.id);
    const candidate = await this.auth.db.user.findUniqueOrThrow({
      where: { id: identity.user.id },
      include: { staffCredential: true },
    });
    const encoded = candidate.staffCredential?.passwordHash;
    if (candidate.authenticatorEnabled) throw factorError('required');
    if (!encoded || !candidate.emailCiphertext || !candidate.emailVerifiedAt)
      throw new UnauthorizedException();
    if (!(await verifyStaffPassword(value.password, encoded))) {
      // Counts towards the sign-in lock, so a stolen session can't be used
      // to guess the password.
      await this.auth.recordStaffFailure(candidate.id, ip);
      await this.risky('normal', () => this.risk.failedConfirmation(identity));
      throw fieldError(
        'password',
        'That password isn’t right. Check it and try again.',
        400,
      );
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0'),
      id = randomUUID();
    const row = await this.auth.db.$transaction(async (tx) => {
      const { user, credential } = await this.lock(tx, identity);
      if (credential.passwordHash !== encoded || user.authenticatorEnabled)
        throw new UnauthorizedException();
      // One live request per sign-in: a new code replaces an older one.
      await tx.accountSecurityChallenge.updateMany({
        where: {
          sessionId: identity.sessionId,
          purpose: PURPOSE,
          consumedAt: null,
        },
        data: { consumedAt: new Date(this.auth.time()) },
      });
      return tx.accountSecurityChallenge.create({
        data: {
          id,
          userId: user.id,
          sessionId: identity.sessionId,
          purpose: PURPOSE,
          payloadCiphertext: encryptPii(
            JSON.stringify({
              passwordHash: encoded,
              version: user.authenticatorVersion,
            }),
            'account-security',
          ),
          codeHash: hashPii(`${id}:${code}`, 'security-email'),
          expiresAt: new Date(this.auth.time() + CODE_MS),
        },
      });
    });
    await this.auth.sendSecurityCode(
      decryptPii(Buffer.from(candidate.emailCiphertext), 'email'),
      code,
    );
    return staffConfirmChallengeSchema.parse({
      id,
      expiresAt: row.expiresAt.toISOString(),
    });
  }

  /** The authenticator or a recovery code; or the emailed code. */
  async finish(identity: AuthIdentity, input: unknown, ip: string) {
    await this.auth.securityRate(identity.user.id, ip);
    const value = staffConfirmFinishSchema.parse(input);
    await this.refuseLocked(identity.user.id);
    // Wrong answers are counted in a transaction that commits, then refused.
    const outcome = await this.auth.db.$transaction(async (tx) => {
      const { user, credential } = await this.lock(tx, identity);
      let method: string;
      if (user.authenticatorEnabled) {
        // An emailed code is never enough once the authenticator is on.
        if (!('factor' in value)) return { factor: 'required' as const };
        const result = await consumeTwoFactor(
          tx,
          user.id,
          value.factor,
          this.auth.time(),
        );
        if (result !== 'valid') return { factor: 'invalid' as const };
        method = value.factor.method;
      } else {
        if (!('id' in value)) return { problem: 'expired' as const };
        await tx.$queryRaw`SELECT id FROM account_security_challenges WHERE id=${value.id}::uuid FOR UPDATE`;
        const row = await tx.accountSecurityChallenge.findFirst({
          where: {
            id: value.id,
            userId: user.id,
            sessionId: identity.sessionId,
            purpose: PURPOSE,
          },
        });
        if (
          !row ||
          row.consumedAt ||
          row.expiresAt.getTime() <= this.auth.time() ||
          row.attempts >= 5
        )
          return { problem: 'expired' as const };
        const payload = payloadSchema.parse(
          JSON.parse(
            decryptPii(Buffer.from(row.payloadCiphertext), 'account-security'),
          ),
        );
        if (
          payload.passwordHash !== credential.passwordHash ||
          payload.version !== user.authenticatorVersion
        )
          return { problem: 'expired' as const };
        if (
          !timingSafeEqual(
            Buffer.from(row.codeHash),
            Buffer.from(hashPii(`${row.id}:${value.code}`, 'security-email')),
          )
        ) {
          await tx.accountSecurityChallenge.update({
            where: { id: row.id },
            data: { attempts: { increment: 1 } },
          });
          return { problem: 'code' as const };
        }
        await tx.accountSecurityChallenge.update({
          where: { id: row.id },
          data: {
            emailVerifiedAt: new Date(this.auth.time()),
            consumedAt: new Date(this.auth.time()),
          },
        });
        method = 'password_email';
      }
      const until = await confirmStaffSignIn(
        tx,
        identity.sessionId,
        this.auth.time(),
      );
      if (!until) throw new UnauthorizedException();
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'staff.confirmed',
          entityType: 'user',
          entityId: user.id,
          afterCiphertext: encryptPii(JSON.stringify({ method }), 'audit'),
        },
      });
      return { confirmed: true as const };
    });
    if ('factor' in outcome && outcome.factor) {
      if (outcome.factor === 'invalid') {
        await this.auth.recordStaffFailure(identity.user.id, ip);
        await this.risky('normal', () =>
          this.risk.failedConfirmation(identity),
        );
      }
      throw factorError(outcome.factor);
    }
    if ('problem' in outcome) {
      if (outcome.problem === 'code')
        await this.risky('normal', () =>
          this.risk.failedConfirmation(identity),
        );
      throw outcome.problem === 'code'
        ? fieldError(
            'code',
            'That code isn’t right. Check the latest email from GiddyDeal and try again.',
            400,
          )
        : fieldError(
            'form',
            'This code expired or was tried too many times. Ask for a new code.',
            409,
          );
    }
    return this.status(identity);
  }
}
