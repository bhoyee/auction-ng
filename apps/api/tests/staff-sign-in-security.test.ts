import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { signInLockRules, staffSignInRules } from '@auction-ng/shared';
import { AuthService } from '../src/auth/auth-service';
import {
  hashStaffPassword,
  newTotpSecret,
  totpCode,
} from '../src/auth/staff-crypto';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { LedgerService } from '../src/ledger/ledger-service';
import { NotificationService } from '../src/closing/notification-service';
import {
  maskStaffIp,
  staffDeviceLabel,
} from '../src/auth/staff-sign-in-device';
import {
  STAFF_SECURITY_TEMPLATE,
  staffSecurityEmail,
  staffSecurityKept,
} from '../src/auth/staff-security-email';

// Staff sign-in security (2026-12-12): lockout after 5 wrong passwords or
// codes, device records with new-device emails, and password reset by email.
let auth: AuthService, ledger: LedgerService;
let clock = Date.now();
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

beforeAll(() => {
  const databaseUrl =
    process.env.STAFF_OPTIONAL_MFA_TEST_DATABASE_URL ??
    process.env.STAFF_ADMIN_TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw Error('Isolated staff database required');
  auth = new AuthService({
    databaseUrl,
    mode: 'local',
    now: () => clock,
    emailProvider: { async sendCode() {} },
  });
  ledger = new LedgerService(databaseUrl);
});
afterAll(async () => {
  await auth?.close();
  await ledger?.close();
});

async function staff(options: { totp?: boolean } = {}) {
  const email = randomUUID() + '@example.test',
    password = 'Synthetic private staff passphrase 42',
    secret = newTotpSecret();
  const user = await auth.db.user.create({
    data: {
      name: 'Halima Bello',
      role: 'manager',
      emailVerifiedAt: new Date(),
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      authenticatorEnabled: !!options.totp,
      staffCredential: {
        create: {
          passwordHash: await hashStaffPassword(password),
          ...(options.totp
            ? { totpSecretCiphertext: encryptPii(secret, 'staff-totp') }
            : {}),
        },
      },
    },
  });
  // Each sign-in gets a fresh address so the per-address limit stays clear.
  const signIn = (
    input: { password?: string; code?: string; deviceId?: string } = {},
    userAgent = CHROME_WINDOWS,
  ) =>
    auth.staffSignIn(
      {
        email,
        password: input.password ?? password,
        deviceId: input.deviceId ?? randomUUID(),
        client: 'web',
        ...(input.code ? { code: input.code } : {}),
      },
      '102.89.34.' + Math.floor(Math.random() * 250),
      userAgent,
    );
  // Clears the per-email request limit so only the lock is being tested.
  const clearRate = () =>
    auth.db
      .$executeRaw`DELETE FROM auth_rate_limits WHERE key=${hashPii(`staff-sign-in-email:${email}`, 'auth-rate')}`;
  const credential = () =>
    auth.db.staffCredential.findUniqueOrThrow({ where: { userId: user.id } });
  const mails = async () =>
    (
      await auth.db.notification.findMany({
        where: { userId: user.id, template: STAFF_SECURITY_TEMPLATE },
        orderBy: { createdAt: 'asc' },
      })
    ).map(
      (row) =>
        JSON.parse(
          decryptPii(Buffer.from(row.payloadCiphertext), 'notification'),
        ).message as { kind: string; token?: string },
    );
  return {
    user,
    email,
    password,
    secret,
    signIn,
    clearRate,
    credential,
    mails,
  };
}

describe('device names and addresses', () => {
  it('keeps only browser and system, and masks the address', () => {
    expect(staffDeviceLabel(CHROME_WINDOWS)).toBe('Chrome on Windows');
    expect(staffDeviceLabel(SAFARI_IPHONE)).toBe('Safari on iOS');
    expect(
      staffDeviceLabel(
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 EdgA/131.0',
      ),
    ).toBe('Edge on Android');
    expect(staffDeviceLabel(undefined)).toBe('Unknown device');
    expect(maskStaffIp('102.89.34.7')).toBe('102.89.x.x');
    expect(maskStaffIp('::ffff:41.58.1.2')).toBe('41.58.x.x');
    expect(maskStaffIp('2c0f:f5c0:1::9')).toBe('2c0f:f5c0:x:x');
    expect(maskStaffIp('not an address')).toBe('Unknown address');
  });
});

describe('lockout', () => {
  it('locks for 15 minutes after 5 wrong passwords, emails once, then lets the right password in', async () => {
    const f = await staff();
    for (let attempt = 0; attempt < signInLockRules.maxFailures; attempt++)
      await expect(
        f.signIn({ password: 'wrong password' }),
      ).rejects.toMatchObject({
        status: 401,
      });
    await f.clearRate();
    const locked = await f.credential();
    expect(locked.lockedUntil?.getTime()).toBe(
      clock + signInLockRules.locksMs[0],
    );
    expect(locked.failedAttempts).toBe(0);
    // Even the right password is refused, with the same answer as the limit.
    await expect(f.signIn()).rejects.toMatchObject({ status: 429 });
    // Wrong attempts during the lock don't extend it or send more email.
    await f.clearRate();
    await expect(f.signIn({ password: 'wrong again' })).rejects.toMatchObject({
      status: 429,
    });
    expect((await f.mails()).map((m) => m.kind)).toEqual(['locked']);
    expect(
      await auth.db.auditLog.count({
        where: { entityId: f.user.id, action: 'staff.sign_in_failed' },
      }),
    ).toBe(5);
    expect(
      await auth.db.auditLog.count({
        where: { entityId: f.user.id, action: 'staff.locked' },
      }),
    ).toBe(1);
    clock += signInLockRules.locksMs[0];
    await f.clearRate();
    expect((await f.signIn()).user.id).toBe(f.user.id);
  });

  it('locks for an hour, then 4 hours, and starts over after a day or a sign-in', async () => {
    const f = await staff();
    const lockFor = async () => {
      const wrong = () =>
        expect(f.signIn({ password: 'wrong' })).rejects.toMatchObject({
          status: 401,
        });
      await wrong();
      // The tries in between are set directly: each real one is slow.
      await auth.db.staffCredential.update({
        where: { userId: f.user.id },
        data: { failedAttempts: signInLockRules.maxFailures - 1 },
      });
      await wrong();
      await f.clearRate();
      const until = (await f.credential()).lockedUntil;
      return (until?.getTime() ?? 0) - clock;
    };
    const [first, second, third] = signInLockRules.locksMs;
    expect(await lockFor()).toBe(first);
    clock += first;
    expect(await lockFor()).toBe(second);
    clock += first;
    // The longer lock is still on when the first one would have ended.
    await expect(f.signIn()).rejects.toMatchObject({ status: 429 });
    clock += second;
    expect(await lockFor()).toBe(third);
    clock += third;
    expect(await lockFor()).toBe(third);
    clock += signInLockRules.forgetMs;
    expect(await lockFor()).toBe(first);
    clock += first;
    await f.clearRate();
    await f.signIn();
    expect((await f.credential()).lockLevel).toBe(0);
    expect(await lockFor()).toBe(first);
  });

  it('resets the count after a successful sign-in', async () => {
    const f = await staff();
    for (let attempt = 0; attempt < 3; attempt++)
      await expect(f.signIn({ password: 'wrong' })).rejects.toMatchObject({
        status: 401,
      });
    expect((await f.credential()).failedAttempts).toBe(3);
    await f.signIn();
    expect((await f.credential()).failedAttempts).toBe(0);
  });

  it('counts wrong authenticator codes but not a missing one', async () => {
    const f = await staff({ totp: true });
    await expect(f.signIn()).rejects.toMatchObject({ status: 422 });
    expect((await f.credential()).failedAttempts).toBe(0);
    await expect(f.signIn({ code: '000000' })).rejects.toMatchObject({
      status: 422,
    });
    expect((await f.credential()).failedAttempts).toBe(1);
    await f.signIn({ code: totpCode(f.secret, Math.floor(clock / 30000)) });
    expect((await f.credential()).failedAttempts).toBe(0);
  });

  it('counts concurrent wrong passwords exactly once each', async () => {
    const f = await staff();
    await Promise.allSettled(
      [0, 1, 2, 3].map(() => f.signIn({ password: 'wrong' })),
    );
    expect((await f.credential()).failedAttempts).toBe(4);
  });
});

describe('devices', () => {
  it('records each sign-in and emails only for a device not used recently', async () => {
    const f = await staff();
    const laptop = randomUUID(),
      phone = randomUUID();
    await f.signIn({ deviceId: laptop });
    await f.clearRate();
    await f.signIn({ deviceId: laptop });
    await f.clearRate();
    await f.signIn({ deviceId: phone }, SAFARI_IPHONE);
    const rows = await auth.db.staffSignIn.findMany({
      where: { userId: f.user.id },
      orderBy: { createdAt: 'asc' },
    });
    // The test clock stands still, so compare without relying on order.
    expect(rows.map((r) => `${r.deviceLabel}:${r.newDevice}`).sort()).toEqual([
      'Chrome on Windows:false',
      'Chrome on Windows:false',
      'Safari on iOS:true',
    ]);
    expect(rows.every((r) => /^102\.89\.x\.x$/.test(r.ipMasked))).toBe(true);
    // A sign-in row belongs to its session family.
    const session = await auth.db.authSession.findFirstOrThrow({
      where: {
        userId: f.user.id,
        familyId: rows.find((r) => r.newDevice)?.familyId,
      },
    });
    expect(session.revokedAt).toBeNull();
    expect((await f.mails()).map((m) => m.kind)).toEqual(['new-device']);
    // After 90 days away the laptop counts as new again.
    clock += staffSignInRules.newDeviceMs + 1000;
    await f.clearRate();
    await f.signIn({ deviceId: laptop });
    expect((await f.mails()).map((m) => m.kind)).toEqual([
      'new-device',
      'new-device',
    ]);
  });
});

describe('password reset by email', () => {
  it('answers the same for unknown addresses and sends nothing', async () => {
    const answer = await auth.requestStaffReset(
      { email: randomUUID() + '@example.test', client: 'web' },
      randomUUID(),
    );
    const f = await staff();
    expect(
      await auth.requestStaffReset(
        { email: f.email, client: 'web' },
        randomUUID(),
      ),
    ).toEqual(answer);
  });

  it('sets a new password, signs out everywhere, clears a lock and works once', async () => {
    const f = await staff();
    await f.signIn();
    await f.clearRate();
    for (let attempt = 0; attempt < signInLockRules.maxFailures; attempt++)
      await f.signIn({ password: 'wrong' }).catch(() => undefined);
    expect((await f.credential()).lockedUntil).not.toBeNull();
    await auth.requestStaffReset(
      { email: f.email, client: 'web' },
      randomUUID(),
    );
    await auth.requestStaffReset(
      { email: f.email, client: 'web' },
      randomUUID(),
    );
    const links = (await f.mails())
      .filter((m) => m.kind === 'password-reset')
      .map((m) => m.token ?? '');
    expect(links).toHaveLength(2);
    // Only the newest link works.
    await expect(
      auth.checkStaffReset({ token: links[0] ?? '' }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    const token = links[1] ?? '';
    expect(await auth.checkStaffReset({ token }, randomUUID())).toMatchObject({
      twoFactor: false,
    });
    const newPassword = 'A brand new staff passphrase 2026';
    await expect(
      auth.finishStaffReset({ token, newPassword: 'too short' }, randomUUID()),
    ).rejects.toThrow();
    await auth.finishStaffReset({ token, newPassword }, randomUUID());
    expect(
      await auth.db.authSession.count({
        where: { userId: f.user.id, revokedAt: null },
      }),
    ).toBe(0);
    const credential = await f.credential();
    expect(credential.lockedUntil).toBeNull();
    expect(credential.passwordChangedAt?.getTime()).toBe(clock);
    await expect(
      auth.finishStaffReset({ token, newPassword }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    await expect(f.signIn()).rejects.toMatchObject({ status: 401 });
    await f.clearRate();
    expect((await f.signIn({ password: newPassword })).user.id).toBe(f.user.id);
    expect(
      await auth.db.auditLog.count({
        where: { entityId: f.user.id, action: 'staff.password_reset' },
      }),
    ).toBe(1);
  });

  it('needs the authenticator when it is on, and keeps the attempt count', async () => {
    const f = await staff({ totp: true });
    await auth.requestStaffReset(
      { email: f.email, client: 'web' },
      randomUUID(),
    );
    const token =
      (await f.mails()).find((m) => m.kind === 'password-reset')?.token ?? '';
    expect(await auth.checkStaffReset({ token }, randomUUID())).toMatchObject({
      twoFactor: true,
    });
    const newPassword = 'Another brand new staff passphrase';
    await expect(
      auth.finishStaffReset({ token, newPassword }, randomUUID()),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      auth.finishStaffReset(
        {
          token,
          newPassword,
          factor: { method: 'authenticator', code: '000000' },
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422 });
    const row = await auth.db.staffPasswordReset.findUniqueOrThrow({
      where: { tokenHash: hashPii(token, 'staff-password-reset') },
    });
    expect(row.attempts).toBe(2);
    await auth.finishStaffReset(
      {
        token,
        newPassword,
        factor: {
          method: 'authenticator',
          code: totpCode(f.secret, Math.floor(clock / 30000)),
        },
      },
      randomUUID(),
    );
    await f.clearRate();
    await expect(
      f.signIn({
        password: newPassword,
        code: totpCode(f.secret, Math.floor(clock / 30000) + 1),
      }),
    ).resolves.toBeTruthy();
  });

  it('refuses an expired link and a link for a deactivated person', async () => {
    const f = await staff();
    await auth.requestStaffReset(
      { email: f.email, client: 'web' },
      randomUUID(),
    );
    const token =
      (await f.mails()).find((m) => m.kind === 'password-reset')?.token ?? '';
    clock += staffSignInRules.resetLinkMs;
    await expect(
      auth.checkStaffReset({ token }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
    const g = await staff();
    await auth.requestStaffReset(
      { email: g.email, client: 'web' },
      randomUUID(),
    );
    const other =
      (await g.mails()).find((m) => m.kind === 'password-reset')?.token ?? '';
    await auth.db.user.update({
      where: { id: g.user.id },
      data: { status: 'suspended', archivedAt: new Date() },
    });
    await expect(
      auth.checkStaffReset({ token: other }, randomUUID()),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('emails the link once and drops it from storage after sending', async () => {
    const f = await staff();
    await auth.requestStaffReset(
      { email: f.email, client: 'web' },
      randomUUID(),
    );
    const sent: { to: string; subject: string; text: string }[] = [];
    const mailer = new NotificationService(
      ledger,
      {
        async send(to: string, message: { Subject: string; Text: string }) {
          sent.push({ to, subject: message.Subject, text: message.Text });
        },
      } as never,
      { savedSearchesEnabled: false },
    );
    await mailer.deliver();
    await mailer.deliver();
    const mine = sent.filter((m) => m.to === f.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.subject).toBe('Reset your GiddyDeal staff password');
    expect(mine[0]?.text).toContain('/reset-password#');
    expect((await f.mails())[0]?.token).toBeUndefined();
  });
});

describe('email wording', () => {
  it('explains each event in plain words and never keeps the reset link', () => {
    const locked = staffSecurityEmail({
      kind: 'locked',
      name: 'Halima Bello',
      until: '2026-12-12T09:15:00.000Z',
    });
    expect(locked.Text).toContain('Hello Halima,');
    expect(locked.Text).toContain('5 times in a row');
    expect(locked.Text).toContain('10:15');
    const device = staffSecurityEmail({
      kind: 'new-device',
      name: 'Halima Bello',
      device: 'Safari on iOS',
      address: '102.89.x.x',
      at: '2026-12-12T09:00:00.000Z',
    });
    expect(device.Subject).toBe('New sign-in to your GiddyDeal staff account');
    expect(device.Text).toContain('Safari on iOS (address 102.89.x.x)');
    const reset = {
      kind: 'password-reset' as const,
      name: 'Halima Bello',
      token: 'a'.repeat(43),
      expiresAt: '2026-12-12T09:30:00.000Z',
      requestedBy: 'Adaeze Okafor',
    };
    expect(staffSecurityEmail(reset).Text).toContain(
      'Adaeze Okafor sent you a link',
    );
    expect(JSON.stringify(staffSecurityKept(reset))).not.toContain(reset.token);
    expect(() =>
      staffSecurityEmail({ ...reset, name: '<b>x</b>', token: 'bad' }),
    ).toThrow();
  });
});
