import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { signInLockRules } from '@auction-ng/shared';
import { AuthService } from '../src/auth/auth-service';
import {
  BUYER_SECURITY_TEMPLATE,
  buyerSecurityEmail,
} from '../src/auth/buyer-security-email';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import { NotificationService } from '../src/closing/notification-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { limitedLogin } from './limited-login';

// Buyer account lockout (owner-approved 2026-12-16), run with the API's
// limited database login because it deletes from a new table.
const PASSWORD = 'Synthetic fixture password 42';
const NEW_PASSWORD = 'Another synthetic password 43';
const [FIRST, SECOND, THIRD] = signInLockRules.locksMs;
let auth: AuthService, login: Awaited<ReturnType<typeof limitedLogin>>;
let clock = Date.now();
let passwordHash: string, ownerUrl: string;
const codes = new Map<string, string>();

beforeAll(async () => {
  const url =
    process.env.STAFF_OPTIONAL_MFA_TEST_DATABASE_URL ??
    process.env.AUTH_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated database required');
  ownerUrl = process.env.OWNER_DATABASE_URL ?? url;
  login = await limitedLogin(ownerUrl);
  auth = new AuthService({
    databaseUrl: login.url,
    mode: 'local',
    now: () => clock,
    emailProvider: {
      async sendCode(email, code) {
        codes.set(email, code);
      },
    },
  });
  passwordHash = await hashStaffPassword(PASSWORD);
});
afterAll(async () => {
  await auth?.close();
  await login?.remove();
});

async function buyer(role: 'buyer' | 'support' = 'buyer') {
  const email = randomUUID() + '@example.test';
  const user = await auth.db.user.create({
    data: {
      name: 'Chidi Okafor',
      role,
      emailVerifiedAt: new Date(),
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      buyerPasswordHash: role === 'buyer' ? passwordHash : null,
    },
  });
  return { email, user };
}
/** A fresh address and, unless given, a fresh device for every try. */
const ask = (email: string, password = PASSWORD, deviceId = randomUUID()) =>
  auth.requestCode(
    { email, password, deviceId, client: 'web', purpose: 'login' },
    randomUUID(),
  );
async function signIn(email: string, deviceId: string, password = PASSWORD) {
  const { challengeId } = await ask(email, password, deviceId);
  return auth.verifyCode(
    { challengeId, deviceId, client: 'web', code: codes.get(email) ?? '' },
    randomUUID(),
  );
}
async function wrong(email: string, times: number, deviceId?: string) {
  for (let i = 0; i < times; i++)
    await expect(
      ask(email, 'Not the password 1', deviceId),
    ).rejects.toMatchObject({ status: 401 });
}
const guards = (email: string) =>
  auth.db.buyerSignInGuard.findMany({
    where: { emailHash: hashPii(email, 'email') },
    orderBy: { deviceHash: 'asc' },
  });
const mails = (userId: string) =>
  auth.db.notification.findMany({
    where: { userId, template: BUYER_SECURITY_TEMPLATE },
    orderBy: { createdAt: 'asc' },
  });
const left = async (email: string) =>
  ((await guards(email))[0]?.lockedUntil?.getTime() ?? 0) - clock;

describe('buyer lockout', () => {
  it('locks after 5 wrong passwords, emails once, refuses the right password, then lets it in', async () => {
    const { email, user } = await buyer();
    await wrong(email, 5);
    expect(await left(email)).toBe(FIRST);
    codes.delete(email);
    await expect(ask(email)).rejects.toMatchObject({ status: 429 });
    await expect(ask(email, 'Still wrong 123')).rejects.toMatchObject({
      status: 429,
    });
    expect(codes.has(email)).toBe(false);
    // Tries during a lock don't extend it or send more email.
    expect(await left(email)).toBe(FIRST);
    const sent = await mails(user.id);
    expect(sent).toHaveLength(1);
    const payload = JSON.parse(
      decryptPii(Buffer.from(sent[0]?.payloadCiphertext ?? []), 'notification'),
    );
    const content = buyerSecurityEmail(payload.message);
    const delivered: string[] = [];
    const ledger = new LedgerService(ownerUrl);
    const mailer = new NotificationService(
      ledger,
      {
        async send(to: string, message: { Subject: string }) {
          if (to === email) delivered.push(message.Subject);
        },
      } as never,
      { savedSearchesEnabled: false },
    );
    await mailer.deliver();
    await mailer.deliver();
    await ledger.close();
    expect(delivered).toEqual([content.Subject]);
    expect(content.Subject).toContain('15 minutes');
    expect(content.Text).toContain('/forgot-password');
    expect(content.HTML).not.toContain('Staff workspace');
    expect(
      await auth.db.auditLog.count({
        where: { entityId: user.id, action: 'buyer.locked' },
      }),
    ).toBe(1);
    clock += FIRST;
    expect((await signIn(email, randomUUID())).user.id).toBe(user.id);
    expect(await guards(email)).toEqual([]);
  });

  it('locks for longer each time, 4 hours at most, and forgets after a day', async () => {
    const { email } = await buyer();
    await wrong(email, 5);
    expect(await left(email)).toBe(FIRST);
    clock += FIRST;
    for (const lock of [SECOND, THIRD, THIRD]) {
      // The first three are set directly: each real one is slow to check.
      await auth.db.buyerSignInGuard.updateMany({
        where: { emailHash: hashPii(email, 'email') },
        data: { failedAttempts: 3 },
      });
      await wrong(email, 2);
      expect(await left(email)).toBe(lock);
      clock += lock;
    }
    clock += signInLockRules.forgetMs;
    await wrong(email, 5);
    expect(await left(email)).toBe(FIRST);
  });

  it('keeps a device the buyer has signed in on out of a stranger’s lock', async () => {
    const { email, user } = await buyer();
    const phone = randomUUID();
    const session = await signIn(email, phone);
    await wrong(email, 5);
    await expect(ask(email)).rejects.toMatchObject({ status: 429 });
    // Still signed in, and can sign in again on that phone.
    expect((await auth.authenticate(session.accessToken, phone)).user.id).toBe(
      user.id,
    );
    await signIn(email, phone);
    // The phone has its own count, which doesn't lock anyone else.
    await wrong(email, 5, phone);
    clock += 1;
    await expect(ask(email, PASSWORD, phone)).rejects.toMatchObject({
      status: 429,
    });
    await expect(ask(email)).resolves.toMatchObject({
      challengeId: expect.any(String),
    });
  });

  it('answers an email without an account, or a staff one, the same way', async () => {
    const unknown = randomUUID() + '@example.test';
    const staff = await buyer('support');
    for (const email of [unknown, staff.email]) {
      await wrong(email, 5);
      await expect(ask(email)).rejects.toMatchObject({ status: 429 });
    }
    expect(await mails(staff.user.id)).toHaveLength(0);
  });

  it('lets a password reset unlock the account straight away', async () => {
    const { email, user } = await buyer();
    await wrong(email, 5);
    const deviceId = randomUUID();
    const { challengeId } = await auth.requestCode(
      { email, deviceId, client: 'web', purpose: 'reset' },
      randomUUID(),
    );
    await auth.resetPassword(
      {
        challengeId,
        deviceId,
        client: 'web',
        code: codes.get(email) ?? '',
        newPassword: NEW_PASSWORD,
      },
      randomUUID(),
    );
    expect((await signIn(email, deviceId, NEW_PASSWORD)).user.id).toBe(user.id);
  });

  it('counts simultaneous guesses once each and stops at the fifth', async () => {
    const { email, user } = await buyer();
    const results = await Promise.allSettled(
      Array.from({ length: 9 }, () => ask(email, 'Not the password 1')),
    );
    const status = results.map((r) =>
      r.status === 'rejected' ? r.reason.getStatus() : 200,
    );
    expect(status.filter((s) => s === 401)).toHaveLength(5);
    expect(status.filter((s) => s === 429)).toHaveLength(4);
    expect(await left(email)).toBe(FIRST);
    expect(await mails(user.id)).toHaveLength(1);
  });

  it('does not let wrong passwords or a stranger’s reset requests use up sign-in codes', async () => {
    const { email, user } = await buyer();
    await wrong(email, 4);
    for (let i = 0; i < 3; i++)
      await auth.requestCode(
        { email, deviceId: randomUUID(), client: 'web', purpose: 'reset' },
        randomUUID(),
      );
    expect((await signIn(email, randomUUID())).user.id).toBe(user.id);
    // Codes themselves are still limited to 3 in 15 minutes.
    await ask(email);
    await ask(email);
    await expect(ask(email)).rejects.toMatchObject({ status: 429 });
  });

  it('tidies counts that no longer matter', async () => {
    const old = randomUUID() + '@example.test';
    await wrong(old, 1);
    clock += signInLockRules.forgetMs + 1;
    await wrong(randomUUID() + '@example.test', 1);
    expect(await guards(old)).toEqual([]);
  });
});
