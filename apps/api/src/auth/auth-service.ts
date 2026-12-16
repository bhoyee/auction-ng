import {
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  HttpException,
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  profileSchema,
  pickupArrivalRateLimits,
  buyerAuthRateLimits,
  BID_PREPARE_LIMIT,
  BID_PREPARE_IP_LIMIT,
  type RequestCodeInput,
  type ResendCodeInput,
  RESEND_CODE_AFTER_SECONDS,
  type VerifyCodeInput,
  type RefreshInput,
  type Profile,
  type profilePatchSchema,
  type resetPasswordSchema,
  type changePasswordSchema,
  staffPasswordChangeSchema,
  staffRoles,
  staffSessionRules,
  staffSignInRules,
  signInLockRules,
  nextSignInFailure,
  staffSessionStateSchema,
  buyerSessionRules,
  buyerIdleEndsAt,
  mobileBuyerSessionRules,
  sessionRefreshLimits,
  buyerSessionStateSchema,
  type staffSignInSchema,
  type staffRecoveryStartSchema,
  type staffRecoveryVerifySchema,
  type staffResetRequestSchema,
  type staffResetCheckSchema,
  staffResetFinishSchema,
  type StaffResetFinish,
} from '@auction-ng/shared';
import { createDatabase } from '../database/client';
import type { Prisma } from '../generated/prisma/client';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import { emailInbox, inboxHash } from './email-inbox';
import { signInEmail, type EmailProvider } from './email-provider';
import { createMailDelivery } from '../email/mail-delivery';
import { queueWelcomeEmail } from './welcome-queue';
import type { z } from 'zod';
import {
  hashStaffPassword as hashPassword,
  verifyStaffPassword,
  verifyTotp,
} from './staff-crypto';
import { consumeTwoFactor, factorError } from './two-factor-proof';
import {
  normalizeNigerianPhone,
  staffPolicyRules,
  supportRules,
} from '@auction-ng/shared';
import { staffAccess } from './staff-access';
import type { StaffPermission } from '@auction-ng/shared';
import { TwoFactorService } from './two-factor-service';
import { maskStaffIp, staffDeviceLabel } from './staff-sign-in-device';
import { queueStaffSecurityEmail } from './staff-security-email';
import { queueBuyerLockedEmail } from './buyer-security-email';
import { createStaffReset } from './staff-password-reset';
import { signInAttention, usualCountriesFrom } from '../policy/staff-policy';
import { renewalEndsForRisk } from '../session-risk/session-risk';
import { requestContext } from '../security/request-context';

const CODE_MS = 300000;
const ACCESS_MS = 900000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RATE_MS = 900000;
/** Thrown inside the sign-in transaction so the failure is counted outside it. */
class StaffFactorFailure extends Error {}
/** Same answer as the rate limit, so a lock doesn't reveal the account exists. */
const lockedError = () =>
  new HttpException('Too many attempts. Try again later.', 429);
const staffResetUnavailable = () =>
  new BadRequestException(
    'This reset link has expired or was already used. Ask for a new one from the sign-in page.',
  );
type Db = ReturnType<typeof createDatabase>;
type Tx = Prisma.TransactionClient;
export interface AuthOptions {
  databaseUrl?: string;
  emailProvider?: EmailProvider;
  mode?: string;
  origins?: string[];
  now?: () => number;
}
export type AuthIdentity = {
  user: Profile;
  sessionId: string;
  /** 'web' or 'mobile': where the session was signed in. */
  client?: string;
  permissions?: StaffPermission[];
};
export type SessionTokens = {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  user: Profile;
  sessionState?: import('@auction-ng/shared').BuyerSessionState;
};
/**
 * Buyers who may hold a session. Suspended buyers sign in view-only (owner
 * decision 2026-11-30): bidding, Buy Now, top-ups and withdrawals check
 * for an active account on their own paths.
 */
const emailTaken = () =>
  new ConflictException({
    code: 'FIELD_ERROR',
    field: 'email',
    message:
      'This email already has an account. Sign in or reset your password.',
  });
const inboxTaken = () =>
  new ConflictException({
    code: 'FIELD_ERROR',
    field: 'email',
    message:
      'This inbox already has an account under a similar address. Sign in with the address you used first.',
  });
const phoneTaken = () =>
  new ConflictException({
    code: 'FIELD_ERROR',
    field: 'phone',
    message:
      'This phone number is already on another account. Use a different number.',
  });
export const buyerCanSignIn = (user: { status: string }) =>
  user.status === 'active' || user.status === 'suspended';
export class AuthService {
  beforeSessionRevocation: ((ids: string[]) => Promise<void>) | undefined;
  readonly db: Db;
  readonly origins: string[];
  readonly local: boolean;
  readonly staffOrigins = (
    process.env.STAFF_WEB_ORIGINS ?? 'http://localhost:3301'
  ).split(',');
  private readonly provider: EmailProvider | undefined;
  private readonly now: () => number;
  constructor(options: AuthOptions = {}) {
    this.db = createDatabase(options.databaseUrl ?? process.env.DATABASE_URL);
    this.origins =
      options.origins ??
      (
        process.env.AUTH_WEB_ORIGINS ??
        'http://localhost:3300,http://localhost:3301'
      ).split(',');
    const mode = options.mode ?? process.env.AUTH_MODE;
    this.local = mode === 'local';
    if (mode === 'local' || mode === 'smtp') {
      if (options.emailProvider) this.provider = options.emailProvider;
      else {
        const delivery = createMailDelivery(mode);
        this.provider = delivery
          ? {
              sendCode: (email, code, purpose) =>
                delivery
                  .send(email, signInEmail(code, purpose))
                  .then(() => undefined),
            }
          : undefined;
      }
    }
    this.now = options.now ?? Date.now;
  }
  async close() {
    await this.db.$disconnect();
  }
  time() {
    return this.now();
  }
  async securityRate(userId: string, ip: string) {
    await this.rate('security-user', userId, 20);
    await this.rate('security-ip', ip, 60);
  }
  async staffActionRate(userId: string, ip: string) {
    await this.rate('staff-action-user', userId, 120, 60000);
    await this.rate('staff-action-ip', ip, 300, 60000);
  }
  async supportRate(userId: string, ip: string, write = false) {
    await this.rate(
      write ? 'support-write-user' : 'support-read-user',
      userId,
      write ? supportRules.writePerMinute : supportRules.readPerMinute,
      60000,
    );
    await this.rate(
      write ? 'support-write-ip' : 'support-read-ip',
      ip,
      write ? supportRules.writeIpPerMinute : supportRules.readIpPerMinute,
      60000,
    );
  }
  async sendSecurityCode(email: string, code: string) {
    await this.enabled().sendCode(email, code, 'security');
  }
  async revokeForAuthenticator(
    tx: Tx,
    userId: string,
    keepSessionId: string,
    version: number,
  ) {
    await this.fenceSessions(tx, {
      userId,
      id: { not: keepSessionId },
      revokedAt: null,
    });
    await tx.authSession.updateMany({
      where: { userId, id: { not: keepSessionId }, revokedAt: null },
      data: { revokedAt: new Date(this.now()) },
    });
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    await tx.authSession.update({
      where: { id: keepSessionId },
      data: {
        authenticatorVersion: version,
        ...(user.role !== 'buyer'
          ? { staffMfa: user.authenticatorEnabled }
          : {}),
      },
    });
  }
  async onModuleDestroy() {
    await this.close();
  }
  private async fenceSessions(tx: Tx, where: Prisma.AuthSessionWhereInput) {
    const sessions = await tx.authSession.findMany({
      where,
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    for (const session of sessions)
      await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id=${session.id}::uuid FOR UPDATE`;
    if (this.beforeSessionRevocation) {
      await this.beforeSessionRevocation(sessions.map((session) => session.id));
      await tx.$executeRaw`SELECT set_config('auction_ng.bid_fenced','on',true)`;
    }
  }
  /** Ends one sign-in everywhere. The caller holds the lock on the user. */
  async endSignIn(tx: Tx, familyId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${familyId},1))`;
    await this.fenceSessions(tx, { familyId, revokedAt: null });
    await tx.authSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date(this.now()) },
    });
  }
  private enabled() {
    if (!this.provider)
      throw new ServiceUnavailableException('Email login is not configured.');
    return this.provider;
  }
  private device(deviceId: string, client: string) {
    return hashPii(`${client}:${deviceId}`, 'auth-device');
  }
  private digest(token: string) {
    return hashPii(token, 'auth-token');
  }
  private async rate(
    scope: string,
    subject: string,
    limit: number,
    windowMs = RATE_MS,
  ) {
    const key = hashPii(`${scope}:${subject}`, 'auth-rate');
    const now = new Date(this.now());
    const expires = new Date(this.now() + windowMs);
    const rows = await this.db.$queryRaw<
      { count: number }[]
    >`INSERT INTO auth_rate_limits (key,count,expires_at) VALUES (${key},1,${expires}) ON CONFLICT (key) DO UPDATE SET count=CASE WHEN auth_rate_limits.expires_at<=${now} THEN 1 ELSE LEAST(auth_rate_limits.count+1,1000000) END,expires_at=CASE WHEN auth_rate_limits.expires_at<=${now} THEN ${expires} ELSE auth_rate_limits.expires_at END RETURNING count`;
    if ((rows[0]?.count ?? limit + 1) > limit)
      throw new HttpException('Too many attempts. Try again later.', 429);
  }
  async limitPickupRequests(userId: string, ip: string, staff = false) {
    await this.rate(
      'pickup-arrival-user',
      userId,
      staff ? pickupArrivalRateLimits.staff : pickupArrivalRateLimits.buyer,
    );
    await this.rate('pickup-arrival-ip', ip, pickupArrivalRateLimits.ip);
  }
  async limitPaymentRequests(userId: string, ip: string) {
    await this.rate('payment-user', userId, 20);
    await this.rate('payment-ip', ip, 60);
  }
  /** Recent-search writes: generous for real typing, closed to scripts. */
  async limitSearchHistory(userId: string) {
    await this.rate('search-history-user', userId, 300);
  }
  async limitPaymentReads(userId: string, ip: string) {
    await this.rate('payment-read-user', userId, 240);
    await this.rate('payment-read-ip', ip, 720);
  }
  async limitWithdrawals(userId: string, ip: string, confirm = false) {
    await this.rate(
      confirm ? 'withdraw-confirm-user' : 'withdraw-user',
      userId,
      confirm ? 20 : 5,
    );
    await this.rate(
      confirm ? 'withdraw-confirm-ip' : 'withdraw-ip',
      ip,
      confirm ? 60 : 20,
    );
  }
  async sendWithdrawalCode(email: string, code: string) {
    await this.enabled().sendCode(email, code, 'withdraw');
  }
  async sendBankChangeCode(email: string, code: string) {
    await this.enabled().sendCode(email, code, 'bank-change');
  }
  async revokeLegacyBuyerSessions() {
    // Old email-only sessions must not retain funded bid preparations after
    // password authentication becomes mandatory. Use the existing Redis fence.
    for (;;) {
      const rows = await this.db.authSession.findMany({
        where: {
          buyerMfa: false,
          staffMfa: false,
          revokedAt: null,
          user: { role: 'buyer' },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 50,
      });
      if (!rows.length) return;
      await this.db.$transaction(async (tx) => {
        const where = {
          id: { in: rows.map((row) => row.id) },
          revokedAt: null,
        };
        await this.fenceSessions(tx, where);
        await tx.authSession.updateMany({
          where,
          data: { revokedAt: new Date(this.now()) },
        });
      });
    }
  }
  async limitPurchaseStatusRequests(userId: string, ip: string) {
    await this.rate('purchase-status-user', userId, 120, 60000);
    await this.rate('purchase-status-ip', ip, 300, 60000);
  }
  async requestCode(input: RequestCodeInput, ip: string) {
    const provider = this.enabled();
    await this.rate('send-ip', ip, 20);
    await this.rate('send-global', 'all', 200, 60000);
    // Per inbox, so "+" tags can't multiply the codes one person is sent. A
    // sign-in counts only once its password is right (below).
    if (input.purpose !== 'login')
      await this.rate('send-email', emailInbox(input.email), 3);
    const limits = buyerAuthRateLimits[input.purpose];
    await this.rate(`buyer-${input.purpose}-ip`, ip, limits.ip);
    await this.rate(
      `buyer-${input.purpose}-device`,
      this.device(input.deviceId, input.client),
      limits.device,
    );
    if (input.purpose === 'signup') {
      await this.rate('buyer-signup-global', 'all', 50, 60000);
      if (input.website)
        throw new BadRequestException('Could not complete this request.');
    }
    const id = randomUUID();
    const acknowledgement = {
      challengeId: id,
      expiresInSeconds: CODE_MS / 1000,
      message:
        'If the details are eligible, check your email for a verification code.',
    };
    const code = randomInt(0, 1000000).toString().padStart(6, '0');
    const emailHash = hashPii(input.email, 'email');
    const user = await this.db.user.findUnique({ where: { emailHash } });
    let passwordHash: string | null = null;
    if (input.purpose === 'login') {
      const encoded =
        user?.buyerPasswordHash ??
        'scrypt32768r8p3$' + '0'.repeat(32) + '$' + '0'.repeat(64);
      const valid = await verifyStaffPassword(input.password, encoded);
      await this.guardBuyerPassword({
        emailHash,
        user,
        deviceHash: this.device(input.deviceId, input.client),
        valid: valid && !!user && user.role === 'buyer' && buyerCanSignIn(user),
        ip,
      });
      // Counted apart from recovery codes, which anyone can ask for, so a
      // stranger can't use up the buyer's sign-in codes.
      await this.rate('send-sign-in-email', emailInbox(input.email), 3);
      passwordHash = encoded;
    } else if (input.purpose === 'signup') {
      // Say so straight away rather than send a code (owner, 2026-12-06).
      // Phone numbers already work this way, and password recovery already
      // answers for unknown emails; the sign-up limits slow any probing.
      if (user) throw emailTaken();
      // One account per inbox: Gmail ignores dots and "+" tags (owner,
      // 2026-12-11).
      if (
        await this.db.user.findUnique({
          where: { emailInboxHash: inboxHash(input.email) },
          select: { id: true },
        })
      )
        throw inboxTaken();
      // One account per phone number (owner, 2026-12-02).
      if (
        await this.db.user.findUnique({
          where: {
            phoneHash: hashPii(normalizeNigerianPhone(input.phone), 'phone'),
          },
          select: { id: true },
        })
      )
        throw new ConflictException({
          code: 'FIELD_ERROR',
          field: 'phone',
          message:
            'This phone number is already on another account. Sign in, or use a different number.',
        });
      passwordHash = await hashPassword(input.password);
    } else if (!user || user.role !== 'buyer' || user.status !== 'active')
      throw new BadRequestException(
        'No active buyer account was found for this email.',
      );
    const issued = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${emailHash},0))`;
      const current = await tx.user.findUnique({ where: { emailHash } });
      if (
        input.purpose === 'signup'
          ? Boolean(current)
          : !current ||
            current.role !== 'buyer' ||
            !(input.purpose === 'login'
              ? buyerCanSignIn(current)
              : current.status === 'active') ||
            (input.purpose === 'login' &&
              current.buyerPasswordHash !== passwordHash)
      )
        return false;
      await tx.authChallenge.updateMany({
        where: { emailHash, consumedAt: null },
        data: { consumedAt: new Date(this.now()) },
      });
      await tx.authChallenge.create({
        data: {
          id,
          emailHash,
          emailCiphertext: encryptPii(input.email, 'email'),
          codeHash: hashPii(id + ':' + code, 'auth-otp'),
          deviceHash: this.device(input.deviceId, input.client),
          client: input.client,
          purpose: input.purpose,
          passwordHash,
          pendingName: input.purpose === 'signup' ? input.name : null,
          pendingMarketingOptIn:
            input.purpose === 'signup' && input.newsAndOffers === true,
          ...(input.purpose === 'signup'
            ? {
                pendingPhoneCiphertext: encryptPii(
                  normalizeNigerianPhone(input.phone),
                  'phone',
                ),
                pendingPhoneHash: hashPii(
                  normalizeNigerianPhone(input.phone),
                  'phone',
                ),
              }
            : {}),
          expiresAt: new Date(this.now() + CODE_MS),
          // The resend wait is measured from this, on the same clock.
          createdAt: new Date(this.now()),
        },
      });
      return true;
    });
    if (!issued) {
      if (input.purpose === 'signup') throw emailTaken();
      if (input.purpose === 'reset')
        throw new BadRequestException(
          'No active buyer account was found for this email.',
        );
      return acknowledgement;
    }
    try {
      await provider.sendCode(input.email, code, input.purpose);
    } catch {
      await this.db.authChallenge.update({
        where: { id },
        data: { consumedAt: new Date(this.now()) },
      });
      throw new ServiceUnavailableException(
        'Could not send the code. Please try again later.',
      );
    }
    return acknowledgement;
  }

  /**
   * Counts a wrong buyer password and refuses while locked, even when the
   * password is right. Emails without an account are counted the same way, so
   * a lock says nothing about who has one. A device the buyer has signed in
   * on keeps its own count: a stranger can't lock the buyer out of it.
   */
  private async guardBuyerPassword(input: {
    emailHash: string;
    user: {
      id: string;
      name: string;
      role: string;
      status: string;
      emailCiphertext: Uint8Array | null;
    } | null;
    deviceHash: string;
    valid: boolean;
    ip: string;
  }) {
    const { emailHash, user, valid } = input;
    const outcome = await this.db.$transaction(async (tx) => {
      // Simultaneous tries wait here, so each one counts and none gets past a
      // lock that an earlier one set.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${emailHash},0))`;
      const now = this.now();
      const known =
        !!user &&
        !!(await tx.authSession.findFirst({
          where: {
            userId: user.id,
            deviceHash: input.deviceHash,
            createdAt: { gt: new Date(now - signInLockRules.knownDeviceMs) },
          },
          select: { id: true },
        }));
      const key = { emailHash, deviceHash: known ? input.deviceHash : '' };
      const row = await tx.buyerSignInGuard.findUnique({
        where: { emailHash_deviceHash: key },
      });
      if (row?.lockedUntil && row.lockedUntil.getTime() > now) return 'locked';
      if (valid) return 'allowed';
      const next = nextSignInFailure(row, now);
      const until = next.lockMs === null ? null : new Date(now + next.lockMs);
      const data = {
        failedAttempts: next.failedAttempts,
        lockLevel: next.lockLevel,
        lockedUntil: until,
        lastFailedAt: new Date(now),
      };
      await tx.buyerSignInGuard.upsert({
        where: { emailHash_deviceHash: key },
        create: { ...key, ...data },
        update: data,
      });
      // Rows this old no longer count; a few are tidied with each wrong try.
      await tx.$executeRaw`DELETE FROM buyer_sign_in_guards WHERE (email_hash, device_hash) IN (
        SELECT email_hash, device_hash FROM buyer_sign_in_guards
        WHERE last_failed_at < ${new Date(now - signInLockRules.forgetMs)}
        ORDER BY last_failed_at LIMIT 100 FOR UPDATE SKIP LOCKED)`;
      if (until && next.lockMs && user?.role === 'buyer') {
        await tx.auditLog.create({
          data: {
            action: 'buyer.locked',
            entityType: 'user',
            entityId: user.id,
            afterCiphertext: encryptPii(
              JSON.stringify({
                until: until.toISOString(),
                address: maskStaffIp(input.ip),
                knownDevice: known,
              }),
              'audit',
            ),
          },
        });
        if (buyerCanSignIn(user))
          await queueBuyerLockedEmail(tx, user, {
            until,
            lockMs: next.lockMs,
            // A phone and a stranger can lock at the same moment.
            reference: `buyer-locked:${user.id}:${known ? input.deviceHash.slice(0, 16) : 'other'}:${until.getTime()}`,
          });
      }
      return 'wrong';
    });
    if (outcome === 'locked') throw lockedError();
    if (outcome === 'wrong')
      throw new UnauthorizedException('Invalid email or password.');
  }
  private profile(user: {
    id: string;
    name: string;
    role: string;
    status: string;
    emailCiphertext: Uint8Array | null;
    emailVerifiedAt: Date | null;
    phoneCiphertext: Uint8Array | null;
    phoneVerifiedAt: Date | null;
    addressCiphertext?: Uint8Array | null;
    buyerPasswordHash?: string | null;
    authenticatorEnabled?: boolean;
  }): Profile {
    return profileSchema.parse({
      id: user.id,
      name: user.name,
      role: user.role,
      status: user.status,
      email: user.emailCiphertext
        ? decryptPii(Buffer.from(user.emailCiphertext), 'email')
        : '',
      emailVerified: user.emailVerifiedAt !== null,
      phone: user.phoneCiphertext
        ? decryptPii(Buffer.from(user.phoneCiphertext), 'phone')
        : null,
      phoneVerified: user.phoneVerifiedAt !== null,
      address: user.addressCiphertext
        ? decryptPii(Buffer.from(user.addressCiphertext), 'address')
        : null,
      passwordSet: Boolean(user.buyerPasswordHash),
      twoFactorEnabled: Boolean(user.authenticatorEnabled),
    });
  }
  private async issue(
    tx: Tx,
    userId: string,
    deviceHash: string,
    client: string,
    familyId: string = randomUUID(),
    expiresAt = new Date(
      this.now() +
        (client === 'mobile' ? mobileBuyerSessionRules.lifetimeMs : SESSION_MS),
    ),
    staffAuthenticated = false,
    staffMfa = false,
    staffLastActiveAt = new Date(this.now()),
    buyerLastActiveAt = new Date(this.now()),
    purchaseUnlockedUntil: Date | null = null,
  ): Promise<SessionTokens> {
    const accessToken = randomBytes(32).toString('base64url');
    const refreshToken = randomBytes(32).toString('base64url');
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    await tx.authSession.create({
      data: {
        userId,
        staffMfa,
        staffAuthenticated,
        staffLastActiveAt,
        buyerLastActiveAt,
        authenticatorVersion: user.authenticatorVersion,
        buyerMfa: !staffAuthenticated,
        deviceHash,
        client,
        familyId,
        accessHash: this.digest(accessToken),
        refreshHash: this.digest(refreshToken),
        accessExpiresAt: new Date(this.now() + ACCESS_MS),
        expiresAt,
        purchaseUnlockedUntil,
      },
    });
    return {
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_MS / 1000,
      user: this.profile(user),
      ...(!staffAuthenticated && user.role === 'buyer'
        ? {
            sessionState: {
              serverTime: new Date(this.now()).toISOString(),
              idleExpiresAt: new Date(
                buyerIdleEndsAt({ client, buyerLastActiveAt, expiresAt }),
              ).toISOString(),
              expiresAt: expiresAt.toISOString(),
            },
          }
        : {}),
    };
  }
  /**
   * "Send a new code": retires the open code request and issues a fresh one
   * with the same details (stored password hash, name, phone), so the buyer
   * stays on the code step. An unknown, used or other-device request gets the
   * same answer with a dead id and no email.
   */
  async resendCode(input: ResendCodeInput, ip: string) {
    const provider = this.enabled();
    await this.rate('send-ip', ip, 20);
    await this.rate('send-global', 'all', 200, 60000);
    await this.rate(
      'resend-device',
      this.device(input.deviceId, input.client),
      6,
    );
    const id = randomUUID();
    const acknowledgement = {
      challengeId: id,
      expiresInSeconds: CODE_MS / 1000,
      message:
        'If the details are eligible, check your email for a new verification code.',
    };
    const code = randomInt(0, 1000000).toString().padStart(6, '0');
    const old = await this.db.authChallenge.findUnique({
      where: { id: input.challengeId },
    });
    if (
      !old ||
      old.deviceHash !== this.device(input.deviceId, input.client) ||
      old.client !== input.client ||
      !['login', 'signup', 'reset'].includes(old.purpose)
    )
      return acknowledgement;
    // The minute wait only applies to real requests. That tells a prober no
    // more than password recovery already does (it answers 400 for unknown
    // emails, owner-approved).
    if (old.createdAt.getTime() > this.now() - RESEND_CODE_AFTER_SECONDS * 1000)
      throw new HttpException(
        'Wait a minute before asking for another code.',
        429,
      );
    const email = decryptPii(Buffer.from(old.emailCiphertext), 'email');
    await this.rate(
      old.purpose === 'login' ? 'send-sign-in-email' : 'send-email',
      emailInbox(email),
      3,
    );
    const issued = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${old.emailHash},0))`;
      const current = await tx.authChallenge.findUnique({
        where: { id: old.id },
      });
      // Only the latest open request can be renewed; a newer request or a
      // used code means the buyer has moved on.
      if (!current || current.consumedAt) return false;
      const user = await tx.user.findUnique({
        where: { emailHash: old.emailHash },
      });
      if (
        old.purpose === 'signup'
          ? Boolean(user)
          : !user ||
            user.role !== 'buyer' ||
            !(old.purpose === 'login'
              ? buyerCanSignIn(user)
              : user.status === 'active') ||
            (old.purpose === 'login' &&
              user.buyerPasswordHash !== old.passwordHash)
      )
        return false;
      await tx.authChallenge.updateMany({
        where: { emailHash: old.emailHash, consumedAt: null },
        data: { consumedAt: new Date(this.now()) },
      });
      await tx.authChallenge.create({
        data: {
          id,
          emailHash: old.emailHash,
          emailCiphertext: old.emailCiphertext,
          codeHash: hashPii(id + ':' + code, 'auth-otp'),
          deviceHash: old.deviceHash,
          client: old.client,
          purpose: old.purpose,
          passwordHash: old.passwordHash,
          pendingName: old.pendingName,
          pendingMarketingOptIn: old.pendingMarketingOptIn,
          pendingPhoneCiphertext: old.pendingPhoneCiphertext,
          pendingPhoneHash: old.pendingPhoneHash,
          expiresAt: new Date(this.now() + CODE_MS),
          // The resend wait is measured from this, on the same clock.
          createdAt: new Date(this.now()),
        },
      });
      return true;
    });
    if (!issued) return acknowledgement;
    try {
      await provider.sendCode(
        email,
        code,
        old.purpose as 'login' | 'signup' | 'reset',
      );
    } catch {
      await this.db.authChallenge.update({
        where: { id },
        data: { consumedAt: new Date(this.now()) },
      });
      throw new ServiceUnavailableException(
        'Could not send the code. Please try again later.',
      );
    }
    return acknowledgement;
  }
  async verifyCode(input: VerifyCodeInput, ip: string): Promise<SessionTokens> {
    const result = await this.completeChallenge(input, ip);
    if (result === 'changed') throw new UnauthorizedException();
    return result;
  }
  async resetPassword(input: z.infer<typeof resetPasswordSchema>, ip: string) {
    const result = await this.completeChallenge(input, ip, input.newPassword);
    if (result !== 'changed') throw new UnauthorizedException();
  }
  private async completeChallenge(
    input: VerifyCodeInput,
    ip: string,
    newPassword?: string,
  ): Promise<SessionTokens | 'changed'> {
    this.enabled();
    await this.rate('verify-ip', ip, 60);
    const replacement =
      newPassword === undefined ? undefined : await hashPassword(newPassword);
    const result = await this.db.$transaction(async (tx) => {
      const candidate = await tx.authChallenge.findUnique({
        where: { id: input.challengeId },
      });
      if (!candidate) return null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.emailHash},0))`;
      await tx.$queryRaw`SELECT id FROM auth_challenges WHERE id=${input.challengeId}::uuid FOR UPDATE`;
      const challenge = await tx.authChallenge.findUnique({
        where: { id: input.challengeId },
      });
      if (
        !challenge ||
        challenge.consumedAt ||
        challenge.expiresAt.getTime() <= this.now() ||
        challenge.attempts >= 5 ||
        (replacement
          ? challenge.purpose !== 'reset'
          : !['login', 'signup'].includes(challenge.purpose))
      )
        return null;
      await tx.authChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      const digest = hashPii(`${challenge.id}:${input.code}`, 'auth-otp');
      if (
        !timingSafeEqual(
          Buffer.from(digest),
          Buffer.from(challenge.codeHash),
        ) ||
        challenge.deviceHash !== this.device(input.deviceId, input.client) ||
        challenge.client !== input.client
      )
        return null;
      const now = new Date(this.now());
      let user = await tx.user.findUnique({
        where: { emailHash: challenge.emailHash },
      });
      if (challenge.purpose === 'signup') {
        if (user || !challenge.passwordHash || !challenge.pendingName)
          return null;
        // The inbox or number may have been taken since the code was sent.
        const inbox = inboxHash(
          decryptPii(Buffer.from(challenge.emailCiphertext), 'email'),
        );
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${inbox},0))`;
        if (
          await tx.user.findUnique({
            where: { emailInboxHash: inbox },
            select: { id: true },
          })
        )
          throw inboxTaken();
        if (
          challenge.pendingPhoneHash &&
          (await tx.user.findUnique({
            where: { phoneHash: challenge.pendingPhoneHash },
            select: { id: true },
          }))
        )
          throw new ConflictException({
            code: 'FIELD_ERROR',
            field: 'phone',
            message:
              'This phone number is already on another account. Sign in, or start again with a different number.',
          });
        user = await tx.user.create({
          data: {
            name: challenge.pendingName,
            ...(challenge.pendingPhoneHash && challenge.pendingPhoneCiphertext
              ? {
                  phoneHash: challenge.pendingPhoneHash,
                  phoneCiphertext: Buffer.from(
                    challenge.pendingPhoneCiphertext,
                  ),
                }
              : {}),
            emailHash: challenge.emailHash,
            emailInboxHash: inbox,
            emailCiphertext: Buffer.from(challenge.emailCiphertext),
            emailVerifiedAt: now,
            buyerPasswordHash: challenge.passwordHash,
            ...(challenge.pendingMarketingOptIn
              ? { marketingOptIn: true, marketingOptInAt: now }
              : {}),
          },
        });
        // Committed with the account; sent later by the notification loop.
        await queueWelcomeEmail(tx, user);
      }
      // Suspended buyers sign in to view orders and pickup passes only
      // (owner decision 2026-11-30); every other purpose needs an active account.
      const allowed = (u: { status: string }) =>
        challenge.purpose === 'login'
          ? buyerCanSignIn(u)
          : u.status === 'active';
      if (!user || user.role !== 'buyer' || !allowed(user)) return null;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${user.id}::uuid FOR UPDATE`;
      user = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
      if (user.role !== 'buyer' || !allowed(user)) return null;
      if (
        challenge.purpose === 'login' &&
        (!user.buyerPasswordHash ||
          user.buyerPasswordHash !== challenge.passwordHash)
      )
        return null;
      const factor = await consumeTwoFactor(
        tx,
        user.id,
        input.factor,
        this.now(),
        { allowSuspended: challenge.purpose === 'login' },
      );
      if (factor === 'required' || factor === 'invalid') return { factor };
      await tx.authChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: now },
      });
      // A finished sign-in or a new password lifts any lock.
      await tx.buyerSignInGuard.deleteMany({
        where: { emailHash: challenge.emailHash },
      });
      if (replacement) {
        await this.replacePassword(tx, user.id, replacement);
        await tx.user.update({
          where: { id: user.id },
          data: { emailVerifiedAt: now },
        });
        return 'changed' as const;
      }
      await tx.user.update({
        where: { id: user.id },
        data: { emailVerifiedAt: now },
      });
      return this.issue(tx, user.id, challenge.deviceHash, challenge.client);
    });
    if (!result)
      throw new UnauthorizedException(
        'Code is invalid or expired. Request a new code.',
      );
    if (typeof result === 'object' && 'factor' in result)
      throw factorError(result.factor);
    return result;
  }
  async staffSignIn(
    input: z.infer<typeof staffSignInSchema>,
    ip: string,
    userAgent?: string,
  ) {
    await this.rate('staff-sign-in-ip', ip, 20);
    await this.rate('staff-sign-in-email', input.email, 5);
    await this.rate('staff-sign-in-global', 'all', 100, 60000);
    const candidate = await this.db.user.findUnique({
      where: { emailHash: hashPii(input.email, 'email') },
      include: { staffCredential: true },
    });
    const encoded =
      candidate?.staffCredential?.passwordHash ??
      `scrypt32768r8p3$${'0'.repeat(32)}$${'0'.repeat(64)}`;
    const validPassword = await verifyStaffPassword(input.password, encoded);
    const invalid = () =>
      new UnauthorizedException(
        'Check your staff email, password and authenticator code.',
      );
    // Checked after the password so a locked account takes as long to refuse.
    if (this.staffLocked(candidate?.staffCredential)) throw lockedError();
    if (!candidate?.staffCredential) throw invalid();
    if (!validPassword) {
      await this.recordStaffFailure(candidate.id, ip);
      throw invalid();
    }
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id=${candidate.id}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT user_id FROM staff_credentials WHERE user_id=${candidate.id}::uuid FOR UPDATE`;
        const user = await tx.user.findUniqueOrThrow({
          where: { id: candidate.id },
          include: { staffCredential: true },
        });
        const credential = user.staffCredential;
        if (this.staffLocked(credential)) throw lockedError();
        if (
          !credential ||
          credential.passwordHash !== encoded ||
          user.status !== 'active' ||
          !staffRoles.some((role) => role === user.role)
        )
          throw invalid();
        if (user.authenticatorEnabled) {
          if (!input.code) throw factorError('required');
          if (!credential.totpSecretCiphertext) throw invalid();
          const counter = verifyTotp(
            decryptPii(
              Buffer.from(credential.totpSecretCiphertext),
              'staff-totp',
            ),
            input.code,
            this.now(),
            credential.lastCounter,
          );
          if (counter === null) throw new StaffFactorFailure();
          await tx.staffCredential.update({
            where: { userId: user.id },
            data: { lastCounter: counter },
          });
        }
        const method = user.authenticatorEnabled ? 'password_totp' : 'password';
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: 'staff.signed_in',
            entityType: 'user',
            entityId: user.id,
            afterCiphertext: encryptPii(JSON.stringify({ method }), 'audit'),
          },
        });
        const familyId = randomUUID();
        const deviceHash = this.device(input.deviceId, 'web');
        await this.recordStaffSignIn(tx, user, {
          familyId,
          deviceHash,
          method,
          ip,
          userAgent,
        });
        return this.issue(
          tx,
          user.id,
          deviceHash,
          'web',
          familyId,
          new Date(this.now() + staffSessionRules.maximumMs),
          true,
          user.authenticatorEnabled,
        );
      });
    } catch (cause) {
      // A wrong authenticator code counts towards the lock like a wrong
      // password; it is recorded after the sign-in transaction rolls back.
      if (cause instanceof StaffFactorFailure) {
        await this.recordStaffFailure(candidate.id, ip);
        throw factorError('invalid');
      }
      throw cause;
    }
  }
  private staffLocked(credential?: { lockedUntil: Date | null } | null) {
    return (
      !!credential?.lockedUntil && credential.lockedUntil.getTime() > this.now()
    );
  }
  /**
   * Counts a wrong password or code. Every fifth in a row locks the account,
   * longer each time, and emails the staff member; a success starts over.
   */
  async recordStaffFailure(userId: string, ip: string) {
    await this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          failed_attempts: number;
          locked_until: Date | null;
          lock_level: number;
          last_failed_at: Date | null;
        }[]
      >`SELECT failed_attempts, locked_until, lock_level, last_failed_at FROM staff_credentials WHERE user_id=${userId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) return;
      if (row.locked_until && row.locked_until.getTime() > this.now()) return;
      const next = nextSignInFailure(
        {
          failedAttempts: row.failed_attempts,
          lockLevel: row.lock_level,
          lastFailedAt: row.last_failed_at,
        },
        this.now(),
      );
      const until =
        next.lockMs === null ? null : new Date(this.now() + next.lockMs);
      await tx.staffCredential.update({
        where: { userId },
        data: {
          failedAttempts: next.failedAttempts,
          lockLevel: next.lockLevel,
          lastFailedAt: new Date(this.now()),
          ...(until ? { lockedUntil: until } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'staff.sign_in_failed',
          entityType: 'user',
          entityId: userId,
          afterCiphertext: encryptPii(
            JSON.stringify({ address: maskStaffIp(ip), locked: !!until }),
            'audit',
          ),
        },
      });
      if (!until || !next.lockMs) return;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      await tx.auditLog.create({
        data: {
          action: 'staff.locked',
          entityType: 'user',
          entityId: userId,
          afterCiphertext: encryptPii(
            JSON.stringify({ until: until.toISOString() }),
            'audit',
          ),
        },
      });
      await queueStaffSecurityEmail(
        tx,
        user,
        {
          kind: 'locked',
          name: user.name,
          until: until.toISOString(),
          lockMs: next.lockMs,
        },
        `staff-locked:${userId}:${until.getTime()}`,
      );
    });
  }
  /**
   * Remembers the device behind a staff sign-in (shown on the staff page and
   * used for "Sign out" per device), resets the failure count, and emails the
   * person when the device hasn't been used in the last 90 days.
   */
  private async recordStaffSignIn(
    tx: Tx,
    user: { id: string; name: string; emailCiphertext: Uint8Array | null },
    input: {
      familyId: string;
      deviceHash: string;
      method: 'password' | 'password_totp' | 'recovery';
      ip: string;
      userAgent?: string;
    },
  ) {
    const seen = await tx.staffSignIn.findFirst({
      where: {
        userId: user.id,
        deviceHash: input.deviceHash,
        createdAt: {
          gt: new Date(this.now() - staffSignInRules.newDeviceMs),
        },
      },
      select: { familyId: true },
    });
    // The very first recorded sign-in (straight after setup) isn't a surprise.
    const earlier =
      !seen &&
      !!(await tx.staffSignIn.findFirst({
        where: { userId: user.id },
        select: { familyId: true },
      }));
    const device = staffDeviceLabel(input.userAgent);
    const address = maskStaffIp(input.ip);
    const at = new Date(this.now());
    const country = requestContext()?.country ?? null;
    const history = await tx.staffSignIn.findMany({
      where: {
        userId: user.id,
        // Only sign-ins their owner stood behind say what is usual.
        attention: { isEmpty: true },
        createdAt: {
          gt: new Date(this.now() - staffPolicyRules.usualCountryMs),
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { countries: true, createdAt: true },
    });
    const attention = signInAttention({
      first: !seen && !earlier,
      newDevice: earlier,
      country,
      usualCountries: usualCountriesFrom(history),
      now: at,
      earlier: history
        .map((row) => row.createdAt)
        .filter(
          (time) => time.getTime() > this.now() - staffPolicyRules.usualHoursMs,
        ),
    });
    // An authenticator or recovery code just proved who this is; a password
    // alone leaves anything unusual to be confirmed before work starts.
    const proven = input.method !== 'password';
    await tx.staffSignIn.create({
      data: {
        familyId: input.familyId,
        userId: user.id,
        deviceHash: input.deviceHash,
        deviceLabel: device,
        ipMasked: address,
        method: input.method,
        newDevice: earlier,
        attention: proven ? [] : attention,
        countries:
          country && (proven || !attention.includes('new-country'))
            ? [country]
            : [],
        confirmedUntil: proven
          ? new Date(this.now() + staffPolicyRules.confirmMs)
          : null,
        createdAt: at,
      },
    });
    // Two-step sign-in becomes required a week after someone starts.
    if (!proven)
      await tx.staffCredential.updateMany({
        where: { userId: user.id, twoStepDueAt: null },
        data: {
          twoStepDueAt: new Date(this.now() + staffPolicyRules.twoStepGraceMs),
        },
      });
    await tx.staffCredential.updateMany({
      where: {
        userId: user.id,
        OR: [{ failedAttempts: { gt: 0 } }, { lockLevel: { gt: 0 } }],
      },
      data: { failedAttempts: 0, lockLevel: 0 },
    });
    if (earlier)
      await queueStaffSecurityEmail(
        tx,
        user,
        {
          kind: 'new-device',
          name: user.name,
          device,
          address,
          at: at.toISOString(),
        },
        `staff-new-device:${input.familyId}`,
      );
  }
  /**
   * "Forgot password?" on the staff sign-in page. The answer is the same
   * whether or not the address belongs to staff, so it can't be used to find
   * staff accounts.
   */
  async requestStaffReset(
    input: z.infer<typeof staffResetRequestSchema>,
    ip: string,
  ) {
    await this.rate('staff-reset-ip', ip, 10);
    await this.rate('staff-reset-email', input.email, 3);
    await this.rate('staff-reset-global', 'all', 100, 60000);
    await this.db.$transaction(async (tx) => {
      const candidate = await tx.user.findUnique({
        where: { emailHash: hashPii(input.email, 'email') },
        include: { staffCredential: true },
      });
      if (!candidate) return;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${candidate.id}::uuid FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { staffCredential: true },
      });
      if (
        !user.staffCredential ||
        user.status !== 'active' ||
        user.archivedAt ||
        !user.emailVerifiedAt ||
        !staffRoles.some((role) => role === user.role)
      )
        return;
      await createStaffReset(tx, user, null, this.now());
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'staff.password_reset_requested',
          entityType: 'user',
          entityId: user.id,
        },
      });
    });
    return {
      message:
        'If that email belongs to a staff account, we’ve sent a link to reset the password. It works for 30 minutes.',
    };
  }
  private async staffResetRow(tx: Tx, token: string) {
    const found = await tx.staffPasswordReset.findUnique({
      where: { tokenHash: hashPii(token, 'staff-password-reset') },
    });
    if (!found) return null;
    await tx.$queryRaw`SELECT id FROM users WHERE id=${found.userId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM staff_password_resets WHERE id=${found.id}::uuid FOR UPDATE`;
    const row = await tx.staffPasswordReset.findUniqueOrThrow({
      where: { id: found.id },
      include: { user: { include: { staffCredential: true } } },
    });
    if (
      row.usedAt ||
      row.attempts >= 5 ||
      row.expiresAt.getTime() <= this.now() ||
      !row.user.staffCredential ||
      row.user.status !== 'active' ||
      row.user.archivedAt ||
      !staffRoles.some((role) => role === row.user.role)
    )
      return null;
    return row;
  }
  /** Tells the reset page whether to ask for an authenticator code. */
  async checkStaffReset(
    input: z.infer<typeof staffResetCheckSchema>,
    ip: string,
  ) {
    await this.rate('staff-reset-check-ip', ip, 30);
    const row = await this.db.$transaction((tx) =>
      this.staffResetRow(tx, input.token),
    );
    if (!row) throw staffResetUnavailable();
    return {
      twoFactor: row.user.authenticatorEnabled,
      expiresAt: row.expiresAt.toISOString(),
    };
  }
  /**
   * Sets the new password, ends every session and pending code, and clears a
   * lock. Doesn't sign in: the person signs in with the new password.
   */
  async finishStaffReset(input: StaffResetFinish, ip: string) {
    await this.rate('staff-reset-finish-ip', ip, 20);
    const value = staffResetFinishSchema.parse(input);
    const passwordHash = await hashPassword(value.newPassword);
    const outcome = await this.db.$transaction(async (tx) => {
      const row = await this.staffResetRow(tx, value.token);
      if (!row) return 'unavailable' as const;
      await tx.staffPasswordReset.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      if (row.user.authenticatorEnabled) {
        const factor = await consumeTwoFactor(
          tx,
          row.userId,
          value.factor,
          this.now(),
        );
        // Returned, not thrown, so the attempt count above is kept.
        if (factor !== 'valid') return factor;
      }
      const at = new Date(this.now());
      await this.fenceSessions(tx, { userId: row.userId, revokedAt: null });
      await tx.staffCredential.update({
        where: { userId: row.userId },
        data: {
          passwordHash,
          passwordChangedAt: at,
          failedAttempts: 0,
          lockLevel: 0,
          lockedUntil: null,
        },
      });
      await tx.authSession.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: at },
      });
      if (row.user.emailHash)
        await tx.authChallenge.updateMany({
          where: { emailHash: row.user.emailHash, consumedAt: null },
          data: { consumedAt: at },
        });
      await tx.accountSecurityChallenge.updateMany({
        where: { userId: row.userId, consumedAt: null },
        data: { consumedAt: at },
      });
      await tx.staffPasswordReset.updateMany({
        where: { userId: row.userId, usedAt: null },
        data: { usedAt: at },
      });
      await tx.auditLog.create({
        data: {
          actorId: row.userId,
          action: 'staff.password_reset',
          entityType: 'user',
          entityId: row.userId,
          afterCiphertext: encryptPii(
            JSON.stringify({ requestedBy: row.requestedById }),
            'audit',
          ),
        },
      });
      // The sign-in limit for this address starts again with the new password.
      if (row.user.emailCiphertext)
        await tx.$executeRaw`DELETE FROM auth_rate_limits WHERE key=${hashPii(
          `staff-sign-in-email:${decryptPii(Buffer.from(row.user.emailCiphertext), 'email')}`,
          'auth-rate',
        )}`;
      return 'done' as const;
    });
    if (outcome === 'unavailable') throw staffResetUnavailable();
    if (outcome !== 'done')
      throw factorError(outcome === 'required' ? 'required' : 'invalid');
  }
  async staffRecoveryStart(
    input: z.infer<typeof staffRecoveryStartSchema>,
    ip: string,
  ) {
    await this.rate('staff-recovery-ip', ip, 10);
    await this.rate('staff-recovery-email', input.email, 5);
    await this.rate('staff-recovery-global', 'all', 100, 60000);
    const candidate = await this.db.user.findUnique({
      where: { emailHash: hashPii(input.email, 'email') },
      include: { staffCredential: true },
    });
    const encoded =
      candidate?.staffCredential?.passwordHash ??
      `scrypt32768r8p3$${'0'.repeat(32)}$${'0'.repeat(64)}`;
    const passwordValid = await verifyStaffPassword(input.password, encoded);
    if (this.staffLocked(candidate?.staffCredential)) throw lockedError();
    if (candidate?.staffCredential && !passwordValid)
      await this.recordStaffFailure(candidate.id, ip);
    if (
      !candidate?.staffCredential ||
      !candidate.authenticatorEnabled ||
      !candidate.emailVerifiedAt ||
      candidate.status !== 'active' ||
      !staffRoles.some((role) => role === candidate.role) ||
      !passwordValid
    )
      throw new UnauthorizedException('Check your staff email and password.');
    const id = randomUUID(),
      code = randomInt(0, 1000000).toString().padStart(6, '0');
    await this.db.authChallenge.create({
      data: {
        id,
        purpose: 'staff-recovery',
        passwordHash: candidate.staffCredential.passwordHash,
        emailHash: hashPii(input.email, 'email'),
        emailCiphertext: encryptPii(input.email, 'email'),
        codeHash: hashPii(`${id}:${code}`, 'auth-otp'),
        deviceHash: this.device(input.deviceId, 'web'),
        client: 'web',
        expiresAt: new Date(this.now() + CODE_MS),
      },
    });
    await this.enabled().sendCode(input.email, code, 'login');
    return {
      challengeId: id,
      expiresInSeconds: CODE_MS / 1000,
      message: 'Check your staff email before using a recovery code.',
    };
  }
  async staffRecoveryVerify(
    input: z.infer<typeof staffRecoveryVerifySchema>,
    ip: string,
    userAgent?: string,
  ) {
    await this.rate('staff-recovery-verify-ip', ip, 20);
    const result = await this.db.$transaction(async (tx) => {
      const candidate = await tx.authChallenge.findUnique({
        where: { id: input.challengeId },
      });
      if (!candidate) return null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.emailHash},0))`;
      await tx.$queryRaw`SELECT id FROM auth_challenges WHERE id=${candidate.id}::uuid FOR UPDATE`;
      const row = await tx.authChallenge.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      if (
        row.purpose !== 'staff-recovery' ||
        row.consumedAt ||
        row.attempts >= 5 ||
        row.expiresAt.getTime() <= this.now() ||
        row.deviceHash !== this.device(input.deviceId, 'web')
      )
        return null;
      await tx.authChallenge.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      if (
        !timingSafeEqual(
          Buffer.from(row.codeHash),
          Buffer.from(hashPii(`${row.id}:${input.code}`, 'auth-otp')),
        )
      )
        return null;
      const candidateUser = await tx.user.findUnique({
        where: { emailHash: row.emailHash },
      });
      if (!candidateUser) return null;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${candidateUser.id}::uuid FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({
        where: { id: candidateUser.id },
        include: { staffCredential: true },
      });
      if (
        user.status !== 'active' ||
        !staffRoles.some((role) => role === user.role) ||
        user.staffCredential?.passwordHash !== row.passwordHash
      )
        return null;
      if (
        (await consumeTwoFactor(
          tx,
          user.id,
          { method: 'recovery', code: input.recoveryCode },
          this.now(),
        )) !== 'valid'
      )
        return null;
      await tx.authChallenge.update({
        where: { id: row.id },
        data: { consumedAt: new Date(this.now()) },
      });
      const familyId = randomUUID();
      await this.recordStaffSignIn(tx, user, {
        familyId,
        deviceHash: row.deviceHash,
        method: 'recovery',
        ip,
        userAgent,
      });
      return this.issue(
        tx,
        user.id,
        row.deviceHash,
        'web',
        familyId,
        new Date(this.now() + staffSessionRules.maximumMs),
        true,
        true,
      );
    });
    if (!result)
      throw new UnauthorizedException(
        'Check your email and unused recovery code.',
      );
    return result;
  }
  async limitCatalogueRequests(userId: string, ip: string) {
    await this.rate('catalogue-user', userId, 60, 60000);
    await this.rate('catalogue-ip', ip, 120, 60000);
  }
  async limitBidPreparations(userId: string, ip: string) {
    await this.rate('bid-prepare-user', userId, BID_PREPARE_LIMIT, 60000);
    await this.rate('bid-prepare-ip', ip, BID_PREPARE_IP_LIMIT, 60000);
  }
  async limitSearchRequests(ip: string) {
    await this.rate('search-ip', ip, 120, 60000);
  }
  // Contact form: a few messages per hour per network and per email address.
  /** No-login unsubscribe links (2026-12-01). */
  async limitUnsubscribe(ip: string) {
    // Links are signed, so this only stops floods; Gmail one-click posts
    // arrive through the website, so one address carries many buyers.
    await this.rate('unsubscribe-ip', ip, 600, 3600000);
  }
  async limitContactRequests(ip: string, email: string) {
    await this.rate('contact-ip', ip, 5, 3600000);
    await this.rate('contact-email', email.trim().toLowerCase(), 3, 3600000);
  }
  async authenticate(
    token: string | undefined,
    deviceId: string | undefined,
  ): Promise<AuthIdentity> {
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !deviceId)
      throw new UnauthorizedException('Sign in to continue.');
    const session = await this.db.authSession.findUnique({
      where: { accessHash: this.digest(token) },
      include: { user: true },
    });
    if (
      !session ||
      session.revokedAt ||
      ((session.staffAuthenticated || session.staffMfa) &&
        session.staffLastActiveAt.getTime() + staffSessionRules.idleMs <=
          this.now()) ||
      (session.user.role === 'buyer' &&
        buyerIdleEndsAt(session) <= this.now()) ||
      session.authenticatorVersion !== session.user.authenticatorVersion ||
      (session.user.role === 'buyer' &&
        (!session.buyerMfa || !buyerCanSignIn(session.user))) ||
      session.accessExpiresAt.getTime() <= this.now() ||
      session.expiresAt.getTime() <= this.now() ||
      session.deviceHash !== this.device(deviceId, session.client) ||
      ((session.staffAuthenticated ||
        session.staffMfa ||
        session.user.role !== 'buyer') &&
        !(
          (session.staffAuthenticated || session.staffMfa) &&
          (!session.user.authenticatorEnabled || session.staffMfa) &&
          staffRoles.some((role) => role === session.user.role) &&
          session.user.status === 'active'
        ))
    )
      throw new UnauthorizedException(
        'Your session has expired. Sign in again.',
      );
    return {
      user: this.profile(session.user),
      sessionId: session.id,
      client: session.client,
      ...(session.staffAuthenticated || session.staffMfa
        ? {
            permissions: (await staffAccess(this.db, session.userId))
              .permissions,
          }
        : {}),
    };
  }
  async realtimeSession(identity: AuthIdentity) {
    await this.rate('realtime-session', identity.user.id, 600);
    const session = await this.db.authSession.findUniqueOrThrow({
      where: { id: identity.sessionId },
    });
    if (
      session.userId !== identity.user.id ||
      session.revokedAt ||
      session.accessExpiresAt.getTime() <= this.now()
    )
      throw new UnauthorizedException();
    return {
      userId: identity.user.id,
      sessionId: session.id,
      buyer: identity.user.role === 'buyer',
      ...(identity.permissions?.includes('support.manage')
        ? { supportStaff: true }
        : {}),
      ...(identity.permissions?.length ? { staffWorkspace: true } : {}),
      ...(identity.permissions?.includes('auctions.manage') &&
      (session.staffAuthenticated || session.staffMfa)
        ? { staffLive: true }
        : {}),
      expiresAt: new Date(
        Math.min(
          session.accessExpiresAt.getTime(),
          session.expiresAt.getTime(),
          session.staffAuthenticated || session.staffMfa
            ? session.staffLastActiveAt.getTime() + staffSessionRules.idleMs
            : buyerIdleEndsAt(session),
        ),
      ).toISOString(),
    };
  }
  async staffSession(identity: AuthIdentity, activity = false) {
    if (!staffRoles.some((role) => role === identity.user.role))
      throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      // Same lock order as token rotation: activity and refresh cannot lose an
      // accepted activity update or revive a session which has already expired.
      await tx.$queryRaw`SELECT id FROM users WHERE id=${identity.user.id}::uuid FOR UPDATE`;
      const candidate = await tx.authSession.findUniqueOrThrow({
        where: { id: identity.sessionId },
      });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.familyId},1))`;
      const session = await tx.authSession.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { user: true },
      });
      const now = this.now();
      if (
        session.userId !== identity.user.id ||
        session.revokedAt ||
        !(session.staffAuthenticated || session.staffMfa) ||
        session.accessExpiresAt.getTime() <= now ||
        session.expiresAt.getTime() <= now ||
        session.staffLastActiveAt.getTime() + staffSessionRules.idleMs <= now ||
        session.user.status !== 'active' ||
        session.user.archivedAt ||
        !staffRoles.some((role) => role === session.user.role) ||
        session.authenticatorVersion !== session.user.authenticatorVersion ||
        (session.user.authenticatorEnabled && !session.staffMfa)
      )
        throw new UnauthorizedException();
      const lastActive = activity ? new Date(now) : session.staffLastActiveAt;
      if (activity)
        await tx.authSession.update({
          where: { id: session.id },
          data: { staffLastActiveAt: lastActive },
        });
      return staffSessionStateSchema.parse({
        serverTime: new Date(now).toISOString(),
        idleExpiresAt: new Date(
          Math.min(
            lastActive.getTime() + staffSessionRules.idleMs,
            session.expiresAt.getTime(),
          ),
        ).toISOString(),
        expiresAt: session.expiresAt.toISOString(),
      });
    });
  }
  async buyerSessionRate(userId: string, ip: string) {
    await this.rate(
      'buyer-activity-user',
      userId,
      buyerSessionRules.activityUserLimit,
    );
    await this.rate('buyer-activity-ip', ip, buyerSessionRules.activityIpLimit);
  }
  async buyerSession(identity: AuthIdentity, activity = false) {
    if (identity.user.role !== 'buyer') throw new ForbiddenException();
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${identity.user.id}::uuid FOR UPDATE`;
      const candidate = await tx.authSession.findUniqueOrThrow({
        where: { id: identity.sessionId },
      });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.familyId},1))`;
      const session = await tx.authSession.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { user: true },
      });
      const now = this.now();
      if (
        session.userId !== identity.user.id ||
        session.revokedAt ||
        !session.buyerMfa ||
        session.staffAuthenticated ||
        session.staffMfa ||
        session.accessExpiresAt.getTime() <= now ||
        session.expiresAt.getTime() <= now ||
        buyerIdleEndsAt(session) <= now ||
        session.user.role !== 'buyer' ||
        !buyerCanSignIn(session.user) ||
        session.user.archivedAt ||
        session.authenticatorVersion !== session.user.authenticatorVersion
      )
        throw new UnauthorizedException();
      const lastActive = activity ? new Date(now) : session.buyerLastActiveAt;
      if (activity)
        await tx.authSession.update({
          where: { id: session.id },
          data: { buyerLastActiveAt: lastActive },
        });
      return buyerSessionStateSchema.parse({
        serverTime: new Date(now).toISOString(),
        idleExpiresAt: new Date(
          buyerIdleEndsAt({ ...session, buyerLastActiveAt: lastActive }),
        ).toISOString(),
        expiresAt: session.expiresAt.toISOString(),
      });
    });
  }
  async refresh(
    input: RefreshInput,
    token: string | undefined,
    ip: string,
    staff = false,
  ): Promise<SessionTokens> {
    if (!staff) this.enabled();
    // Visitors who never signed in ask on every page load. Answer them before
    // counting, so they can't use up the allowance of buyers on their network.
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new UnauthorizedException('Sign in again.');
    const known = await this.db.authSession.findUnique({
      where: { refreshHash: this.digest(token) },
      select: { familyId: true },
    });
    // Per sign-in first: one runaway tab stops itself, not its whole network.
    if (known)
      await this.rate(
        'refresh-session',
        known.familyId,
        sessionRefreshLimits.session,
      );
    await this.rate('refresh-ip', ip, sessionRefreshLimits.ip);
    const result = await this.db.$transaction(async (tx) => {
      const hash = this.digest(token);
      const found = await tx.authSession.findUnique({
        where: { refreshHash: hash },
      });
      if (!found) return null;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${found.userId}::uuid FOR UPDATE`;
      // Family lock serializes refresh, replay detection and logout across rotations.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${found.familyId},1))`;
      const session = await tx.authSession.findUniqueOrThrow({
        where: { id: found.id },
        include: { user: true },
      });
      if (
        session.deviceHash !== this.device(input.deviceId, input.client) ||
        session.client !== input.client
      )
        return null;
      if (session.revokedAt) {
        await this.fenceSessions(tx, {
          familyId: session.familyId,
          revokedAt: null,
        });
        await tx.authSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: new Date(this.now()) },
        });
        return null;
      }
      if (
        session.expiresAt.getTime() <= this.now() ||
        (staff &&
          session.staffLastActiveAt.getTime() + staffSessionRules.idleMs <=
            this.now()) ||
        (!staff && buyerIdleEndsAt(session) <= this.now()) ||
        session.authenticatorVersion !== session.user.authenticatorVersion ||
        (staff
          ? !(session.staffAuthenticated || session.staffMfa) ||
            (session.user.authenticatorEnabled && !session.staffMfa) ||
            session.user.status !== 'active' ||
            !staffRoles.some((role) => role === session.user.role)
          : session.staffAuthenticated ||
            session.staffMfa ||
            !session.buyerMfa ||
            !buyerCanSignIn(session.user) ||
            session.user.role !== 'buyer')
      )
        return null;
      // Staff sign-ins are checked on every request instead.
      if (!staff && (await renewalEndsForRisk(tx, session, this.now()))) {
        await this.endSignIn(tx, session.familyId);
        return null;
      }
      await this.fenceSessions(tx, { id: session.id });
      await tx.authSession.update({
        where: { id: session.id },
        data: { revokedAt: new Date(this.now()) },
      });
      const tokens = await this.issue(
        tx,
        session.userId,
        session.deviceHash,
        session.client,
        session.familyId,
        // An app sign-in lasts 90 days from its latest renewal (owner
        // decision 2026-12-13); website sign-ins keep their fixed end.
        !staff && session.client === 'mobile'
          ? new Date(this.now() + mobileBuyerSessionRules.lifetimeMs)
          : session.expiresAt,
        session.staffAuthenticated || session.staffMfa,
        session.staffMfa,
        session.staffLastActiveAt,
        session.buyerLastActiveAt,
        // A routine token refresh keeps the bid and Buy Now confirmation
        // (owner decision 2026-11-27); a reused refresh token or sign-out
        // ends the whole sign-in instead.
        session.purchaseUnlockedUntil,
      );
      const next = await tx.authSession.findUniqueOrThrow({
        where: { refreshHash: this.digest(tokens.refreshToken) },
        select: { id: true },
      });
      await tx.accountSecurityChallenge.updateMany({
        where: {
          sessionId: session.id,
          purpose: { in: ['purchase-unlock', 'staff-confirm'] },
          consumedAt: null,
        },
        data: { sessionId: next.id },
      });
      return tokens;
    });
    if (!result)
      throw new UnauthorizedException(
        'Your session has expired. Sign in again.',
      );
    return result;
  }
  async logout(input: RefreshInput, token: string | undefined, ip: string) {
    await this.rate('logout-ip', ip, 60);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    await this.db.$transaction(async (tx) => {
      const session = await tx.authSession.findUnique({
        where: { refreshHash: this.digest(token) },
      });
      if (
        !session ||
        session.deviceHash !== this.device(input.deviceId, input.client)
      )
        return;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${session.familyId},1))`;
      await this.fenceSessions(tx, {
        familyId: session.familyId,
        revokedAt: null,
      });
      await tx.authSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date(this.now()) },
      });
      if (session.staffAuthenticated || session.staffMfa)
        await tx.auditLog.create({
          data: {
            actorId: session.userId,
            action: 'staff.signed_out',
            entityType: 'user',
            entityId: session.userId,
            afterCiphertext: encryptPii(
              JSON.stringify({ revoked: true }),
              'audit',
            ),
          },
        });
    });
  }
  private async replacePassword(tx: Tx, userId: string, passwordHash: string) {
    await this.fenceSessions(tx, { userId, revokedAt: null });
    await tx.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(this.now()) },
    });
    const user = await tx.user.update({
      where: { id: userId },
      data: { buyerPasswordHash: passwordHash },
    });
    if (user.emailHash)
      await tx.authChallenge.updateMany({
        where: { emailHash: user.emailHash, consumedAt: null },
        data: { consumedAt: new Date(this.now()) },
      });
    await tx.auditLog.create({
      data: {
        actorId: userId,
        action: 'buyer.password_changed',
        entityType: 'user',
        entityId: userId,
      },
    });
  }
  async changePassword(
    identity: AuthIdentity,
    input: z.infer<typeof changePasswordSchema>,
    ip: string,
  ) {
    if (identity.user.role !== 'buyer') throw new ForbiddenException();
    await this.rate('password-change-user', identity.user.id, 5);
    await this.rate('password-change-ip', ip, 20);
    const candidate = await this.db.user.findUniqueOrThrow({
      where: { id: identity.user.id },
    });
    if (
      !candidate.buyerPasswordHash ||
      !(await verifyStaffPassword(
        input.currentPassword,
        candidate.buyerPasswordHash,
      ))
    )
      throw new UnauthorizedException('Check your current password.');
    const encoded = await hashPassword(input.newPassword);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.emailHash},0))`;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${candidate.id}::uuid FOR UPDATE`;
      const current = await tx.user.findUniqueOrThrow({
        where: { id: candidate.id },
      });
      const session = await tx.authSession.findUnique({
        where: { id: identity.sessionId },
      });
      if (
        current.buyerPasswordHash !== candidate.buyerPasswordHash ||
        !buyerCanSignIn(current) ||
        current.role !== 'buyer' ||
        !session ||
        session.revokedAt ||
        session.accessExpiresAt.getTime() <= this.now()
      )
        throw new UnauthorizedException();
      if (current.authenticatorEnabled)
        await new TwoFactorService(this).authorisePassword(
          tx,
          identity,
          input.securityChallengeId,
          input.newPassword,
          input.factor,
        );
      await this.replacePassword(tx, current.id, encoded);
    });
  }
  async changeStaffPassword(
    identity: AuthIdentity,
    input: z.infer<typeof staffPasswordChangeSchema>,
    ip: string,
  ) {
    if (!staffRoles.some((role) => role === identity.user.role))
      throw new ForbiddenException();
    const value = staffPasswordChangeSchema.parse(input);
    await this.rate('staff-password-change-user', identity.user.id, 5);
    await this.rate('staff-password-change-ip', ip, 20);
    const candidate = await this.db.user.findUniqueOrThrow({
      where: { id: identity.user.id },
      include: { staffCredential: true },
    });
    const previousHash = candidate.staffCredential?.passwordHash;
    if (
      !previousHash ||
      !(await verifyStaffPassword(value.currentPassword, previousHash))
    )
      throw new UnauthorizedException('Check your current password.');
    const passwordHash = await hashPassword(value.newPassword);
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.emailHash},0))`;
      await tx.$queryRaw`SELECT id FROM users WHERE id=${candidate.id}::uuid FOR UPDATE`;
      const current = await tx.user.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { staffCredential: true },
      });
      const session = await tx.authSession.findFirst({
        where: {
          id: identity.sessionId,
          userId: current.id,
          revokedAt: null,
          accessExpiresAt: { gt: new Date(this.now()) },
          expiresAt: { gt: new Date(this.now()) },
          authenticatorVersion: current.authenticatorVersion,
          OR: [{ staffAuthenticated: true }, { staffMfa: true }],
        },
      });
      if (
        !session ||
        current.status !== 'active' ||
        current.archivedAt ||
        !staffRoles.some((role) => role === current.role) ||
        current.staffCredential?.passwordHash !== previousHash ||
        (current.authenticatorEnabled && !session.staffMfa)
      )
        throw new UnauthorizedException(
          'Sign in again before changing your password.',
        );
      // Email proof is required for every staff password change, even without TOTP.
      await new TwoFactorService(this).authorisePassword(
        tx,
        identity,
        value.securityChallengeId,
        value.newPassword,
        value.factor,
      );
      await this.fenceSessions(tx, { userId: current.id, revokedAt: null });
      await tx.staffCredential.update({
        where: { userId: current.id },
        data: { passwordHash, passwordChangedAt: new Date(this.now()) },
      });
      await tx.authSession.updateMany({
        where: { userId: current.id, revokedAt: null },
        data: { revokedAt: new Date(this.now()) },
      });
      if (current.emailHash)
        await tx.authChallenge.updateMany({
          where: { emailHash: current.emailHash, consumedAt: null },
          data: { consumedAt: new Date(this.now()) },
        });
      await tx.accountSecurityChallenge.updateMany({
        where: { userId: current.id, consumedAt: null },
        data: { consumedAt: new Date(this.now()) },
      });
      await tx.auditLog.create({
        data: {
          actorId: current.id,
          action: 'staff.password_changed',
          entityType: 'user',
          entityId: current.id,
        },
      });
    });
  }
  async updateProfile(
    identity: AuthIdentity,
    value: string | z.infer<typeof profilePatchSchema>,
  ): Promise<Profile> {
    const input = typeof value === 'string' ? { name: value } : value;
    const { name } = input;
    await this.rate('profile-update', identity.user.id, 30, 60000);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id=${identity.user.id}::uuid FOR UPDATE`;
      const before = await tx.user.findUniqueOrThrow({
        where: { id: identity.user.id },
      });
      const phoneHash = input.phone ? hashPii(input.phone, 'phone') : null;
      if (input.phone !== undefined && phoneHash !== before.phoneHash) {
        // Removing a number would free it for another account.
        if (!phoneHash)
          throw new BadRequestException({
            code: 'FIELD_ERROR',
            field: 'phone',
            message: 'You can change your phone number, but not remove it.',
          });
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phoneHash},0))`;
        if (
          await tx.user.findUnique({
            where: { phoneHash },
            select: { id: true },
          })
        )
          throw phoneTaken();
      }
      if (
        input.phone !== undefined &&
        before.phoneVerifiedAt &&
        (input.phone ? hashPii(input.phone, 'phone') : null) !==
          before.phoneHash
      )
        await this.fenceSessions(tx, { userId: before.id, revokedAt: null });
      const after = await tx.user.update({
        where: { id: before.id },
        data: {
          name,
          ...(input.phone !== undefined
            ? {
                phoneCiphertext: input.phone
                  ? encryptPii(input.phone, 'phone')
                  : null,
                phoneHash: input.phone ? hashPii(input.phone, 'phone') : null,
                ...((input.phone ? hashPii(input.phone, 'phone') : null) !==
                before.phoneHash
                  ? { phoneVerifiedAt: null }
                  : {}),
              }
            : {}),
          ...(input.address !== undefined
            ? {
                addressCiphertext: input.address
                  ? encryptPii(input.address, 'address')
                  : null,
              }
            : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: before.id,
          action: 'profile.update',
          entityType: 'user',
          entityId: before.id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ name: before.name }),
            'audit',
          ),
          afterCiphertext: encryptPii(JSON.stringify({ name }), 'audit'),
        },
      });
      return this.profile(after);
    });
  }
}
