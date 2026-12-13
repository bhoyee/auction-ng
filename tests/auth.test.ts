import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api/src/app';
import { AuthService } from '../apps/api/src/auth/auth-service';
import type { EmailProvider } from '../apps/api/src/auth/email-provider';
import { createAuthClient } from '../packages/api-client/src/auth';
import {
  normalizeNigerianPhone,
  emailSchema,
  nigerianPhoneSchema,
  requestCodeSchema,
} from '../packages/shared/src/auth-schemas';
import {
  emailInbox,
  fillInboxHashes,
  inboxHash,
} from '../apps/api/src/auth/email-inbox';
import { decryptPii, encryptPii, hashPii } from '../apps/api/src/security/pii';

const inbox = new Map<string, string>();
const provider: EmailProvider = {
  async sendCode(email, code) {
    inbox.set(email, code);
  },
};
let now = Date.now();
let app: Awaited<ReturnType<typeof createApi>>;
let auth: AuthService;
let baseUrl: string;
const deviceId = randomUUID();
const password = 'Synthetic fixture password 42';
let phones = 0;
/** A fresh Nigerian mobile number for each sign-up (one account per number). */
function phone() {
  return '0803' + String(1_000_000 + ++phones).slice(-7);
}
const signup = {
  purpose: 'signup' as const,
  password,
  name: 'GiddyDeal buyer',
  // A getter, so every spread of this fixture gets its own number.
  get phone() {
    return phone();
  },
};
const device = { client: 'mobile' as const, deviceId };
let sequence = 0;
function email() {
  return `buyer-${++sequence}@example.test`;
}
function code(address: string) {
  const value = inbox.get(address);
  if (!value) throw new Error('Missing test email.');
  return value;
}
async function login() {
  const address = email();
  const request = await auth.requestCode(
    { email: address, ...device, ...signup },
    randomUUID(),
  );
  return auth.verifyCode(
    { ...device, challengeId: request.challengeId, code: code(address) },
    randomUUID(),
  );
}
// Keep independent scenarios in separate rate windows; each rate-limit test
// exercises all of its attempts within one unchanged server-time window.
beforeEach(() => {
  now += 900001;
});
beforeAll(async () => {
  const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw new Error('Isolated authentication test database required.');
  app = await createApi({
    databaseUrl,
    emailProvider: provider,
    mode: 'local',
    now: () => now,
  });
  auth = app.get(AuthService);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
});
it('permits verified buyer login in SMTP mode while retaining secure web cookies', async () => {
  const smtpApp = await createApi({
    databaseUrl: process.env.AUTH_TEST_DATABASE_URL,
    emailProvider: provider,
    mode: 'smtp',
    now: () => now,
  });
  try {
    await smtpApp.listen(0, '127.0.0.1');
    const base = await smtpApp.getUrl();
    const address = email();
    const headers = {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3300',
      'X-Auction-Client': 'web',
    };
    const request = await fetch(`${base}/auth/request-code`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email: address,
        deviceId,
        client: 'web',
        ...signup,
      }),
    });
    const challenge: unknown = await request.json();
    if (
      !challenge ||
      typeof challenge !== 'object' ||
      !('challengeId' in challenge)
    )
      throw new Error('Missing SMTP-mode challenge.');
    const response = await fetch(`${base}/auth/verify-code`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        challengeId: challenge.challengeId,
        code: code(address),
        deviceId,
        client: 'web',
      }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('; Secure');
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  } finally {
    await smtpApp.close();
  }
});
it('queues exactly one welcome email when a buyer signs up', async () => {
  const { queueWelcomeEmail } =
    await import('../apps/api/src/auth/welcome-queue');
  const session = await login();
  const welcome = () =>
    auth.db.notification.findMany({
      where: { userId: session.user.id, template: 'welcome-v1' },
    });
  const rows = await welcome();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    channel: 'email',
    status: 'pending',
    reference: `welcome:${session.user.id}`,
  });
  // A retry or backfill never sends a second one.
  const user = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  expect(await auth.db.$transaction((tx) => queueWelcomeEmail(tx, user))).toBe(
    false,
  );
  expect(await welcome()).toHaveLength(1);
});
it('normalizes Nigerian phones and email without inventing verification', () => {
  expect(normalizeNigerianPhone('0803 123 4567')).toBe('+2348031234567');
  expect(normalizeNigerianPhone('+2348031234567')).toBe('+2348031234567');
  expect(() => normalizeNigerianPhone('1234')).toThrow();
  expect(emailSchema.parse(' Buyer@Example.Test ')).toBe('buyer@example.test');
  expect(emailSchema.safeParse('bad\r\nBcc: other@example.test').success).toBe(
    false,
  );
});
it('signs up and logs in through the mobile typed client with encrypted email and no verified phone', async () => {
  const address = email();
  const number = phone();
  const client = createAuthClient(baseUrl, device);
  const challenge = await client.requestCode(
    address,
    password,
    'signup',
    'GiddyDeal buyer',
    '',
    false,
    number,
  );
  expect(challenge).not.toHaveProperty('code');
  const session = await client.verifyCode(challenge.challengeId, code(address));
  expect(session.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(session.user).toMatchObject({
    email: address,
    emailVerified: true,
    // The sign-up number is saved; phone verification comes later.
    phone: normalizeNigerianPhone(number),
    phoneVerified: false,
    role: 'buyer',
  });
  expect(await client.getProfile(session.accessToken)).toEqual(session.user);
  expect(
    (await client.updateProfile(session.accessToken, 'Chiamaka')).name,
  ).toBe('Chiamaka');
  const saved = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  expect(Buffer.from(saved.emailCiphertext ?? []).toString()).not.toContain(
    address,
  );
  expect(saved.phoneVerifiedAt).toBeNull();
  expect(
    await auth.db.auditLog.count({
      where: { actorId: saved.id, action: 'profile.update' },
    }),
  ).toBe(1);
  const again = await client.requestCode(address, password);
  expect(
    (await client.verifyCode(again.challengeId, code(address))).user.id,
  ).toBe(saved.id);
});
it('uses HttpOnly web cookies without returning the refresh token and rejects CSRF', async () => {
  const address = email();
  const headers = {
    'Content-Type': 'application/json',
    Origin: 'http://localhost:3300',
    'X-Auction-Client': 'web',
  };
  const web = { client: 'web', deviceId: randomUUID() };
  const request = await fetch(`${baseUrl}/auth/request-code`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...web, email: address, ...signup }),
  });
  expect(request.status).toBe(200);
  const challenge = (await request.json()) as { challengeId: string };
  const verified = await fetch(`${baseUrl}/auth/verify-code`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...web,
      challengeId: challenge.challengeId,
      code: code(address),
    }),
  });
  expect(verified.status).toBe(200);
  expect(await verified.json()).not.toHaveProperty('refreshToken');
  const cookie = verified.headers.get('set-cookie') ?? '';
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  expect(cookie).toContain('Path=/auth');
  const cookies = cookie.split(';')[0] ?? '';
  const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: { ...headers, Cookie: cookies },
    body: JSON.stringify(web),
  });
  expect(refreshed.status).toBe(200);
  expect(refreshed.headers.get('set-cookie')).not.toBe(cookie);
  const csrf = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: { ...headers, Origin: 'https://attacker.test', Cookie: cookies },
    body: JSON.stringify(web),
  });
  expect(csrf.status).toBe(403);
  expect(
    (
      await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookies },
        body: JSON.stringify(web),
      })
    ).status,
  ).toBe(403);
});
it('rejects wrong codes, device/client swaps, expired and reused codes', async () => {
  const address = email();
  const request = await auth.requestCode(
    { email: address, ...device, ...signup },
    randomUUID(),
  );
  const valid = {
    ...device,
    challengeId: request.challengeId,
    code: code(address),
  };
  const wrong = valid.code === '000000' ? '111111' : '000000';
  await expect(
    auth.verifyCode({ ...valid, code: wrong }, randomUUID()),
  ).rejects.toThrow();
  await expect(
    auth.verifyCode({ ...valid, deviceId: randomUUID() }, randomUUID()),
  ).rejects.toThrow();
  await expect(
    auth.verifyCode({ ...valid, client: 'web' }, randomUUID()),
  ).rejects.toThrow();
  await auth.verifyCode(valid, randomUUID());
  await expect(auth.verifyCode(valid, randomUUID())).rejects.toThrow();
  const other = email();
  const expiry = await auth.requestCode(
    { email: other, ...device, ...signup },
    randomUUID(),
  );
  now += 300000;
  await expect(
    auth.verifyCode(
      { ...device, challengeId: expiry.challengeId, code: code(other) },
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('locks a challenge after five wrong attempts and invalidates old codes on resend', async () => {
  const address = email();
  const request = await auth.requestCode(
    { email: address, ...device, ...signup },
    randomUUID(),
  );
  const wrong = code(address) === '000000' ? '111111' : '000000';
  for (let n = 0; n < 5; n++)
    await expect(
      auth.verifyCode(
        { ...device, challengeId: request.challengeId, code: wrong },
        randomUUID(),
      ),
    ).rejects.toThrow();
  await expect(
    auth.verifyCode(
      { ...device, challengeId: request.challengeId, code: code(address) },
      randomUUID(),
    ),
  ).rejects.toThrow();
  const oldCode = code(address);
  await auth.requestCode(
    { email: address, ...device, ...signup },
    randomUUID(),
  );
  await expect(
    auth.verifyCode(
      { ...device, challengeId: request.challengeId, code: oldCode },
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('accepts an OTP only once under concurrent verification', async () => {
  const address = email();
  const request = await auth.requestCode(
    { email: address, ...device, ...signup },
    randomUUID(),
  );
  const outcomes = await Promise.allSettled(
    Array.from({ length: 10 }, () =>
      auth.verifyCode(
        { ...device, challengeId: request.challengeId, code: code(address) },
        randomUUID(),
      ),
    ),
  );
  expect(
    outcomes.filter((outcome) => outcome.status === 'fulfilled'),
  ).toHaveLength(1);
  expect(
    await auth.db.user.count({
      where: { emailHash: hashPii(address, 'email') },
    }),
  ).toBe(1);
});
it('enforces per-email sending limits atomically under concurrent requests', async () => {
  const address = email();
  const outcomes = await Promise.allSettled(
    Array.from({ length: 10 }, () =>
      auth.requestCode({ email: address, ...device, ...signup }, randomUUID()),
    ),
  );
  expect(
    outcomes.filter((outcome) => outcome.status === 'fulfilled'),
  ).toHaveLength(3);
  for (const outcome of outcomes)
    if (outcome.status === 'rejected')
      expect(outcome.reason.getStatus()).toBe(429);
});
it('rotates refresh tokens, rejects replay, and immediately revokes the family', async () => {
  const session = await login();
  const rotated = await auth.refresh(
    { ...device, refreshToken: session.refreshToken },
    session.refreshToken,
    randomUUID(),
  );
  expect(rotated.refreshToken).not.toBe(session.refreshToken);
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  await expect(
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
  await expect(
    auth.authenticate(rotated.accessToken, deviceId),
  ).rejects.toThrow();
  await expect(
    auth.refresh(
      { ...device, refreshToken: rotated.refreshToken },
      rotated.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('expires access tokens, binds refresh to device and revokes sessions on logout', async () => {
  const session = await login();
  await expect(
    auth.authenticate(session.accessToken, randomUUID()),
  ).rejects.toThrow();
  await expect(
    auth.refresh(
      { ...device, deviceId: randomUUID(), refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
  // Keep the buyer active while testing the separate access-token deadline.
  // Idle-session expiry has its own tests and must still reject refresh.
  now += 840000;
  await auth.buyerSession(
    await auth.authenticate(session.accessToken, deviceId),
    true,
  );
  now += 60000;
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  const rotated = await auth.refresh(
    { ...device, refreshToken: session.refreshToken },
    session.refreshToken,
    randomUUID(),
  );
  await auth.logout(
    { ...device, refreshToken: rotated.refreshToken },
    rotated.refreshToken,
    randomUUID(),
  );
  await expect(
    auth.authenticate(rotated.accessToken, deviceId),
  ).rejects.toThrow();
});
it('rejects unauthenticated profile requests, role escalation and unknown fields', async () => {
  expect((await fetch(`${baseUrl}/auth/profile`)).status).toBe(401);
  const session = await login();
  const response = await fetch(`${baseUrl}/auth/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.accessToken}`,
      'X-Device-Id': deviceId,
    },
    body: JSON.stringify({ name: 'Buyer', role: 'admin', phoneVerified: true }),
  });
  expect(response.status).toBe(400);
  expect(
    (await auth.authenticate(session.accessToken, deviceId)).user.role,
  ).toBe('buyer');
});
it('does not allow email-only login to bypass staff authentication', async () => {
  const session = await login();
  await auth.db.user.update({
    where: { id: session.user.id },
    data: { role: 'admin' },
  });
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  await expect(
    auth.requestCode(
      { email: session.user.email, ...device, purpose: 'login', password },
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('documents every auth endpoint in OpenAPI', async () => {
  const doc = (await (await fetch(`${baseUrl}/docs-json`)).json()) as {
    paths: Record<string, unknown>;
  };
  for (const path of [
    'request-code',
    'verify-code',
    'resend-code',
    'reset-password',
    'change-password',
    'refresh',
    'logout',
    'profile',
  ])
    expect(doc.paths).toHaveProperty(`/auth/${path}`);
});
it('serializes concurrent profile edits so audit before/after records form an exact chain', async () => {
  const session = await login();
  const identity = await auth.authenticate(session.accessToken, deviceId);
  await Promise.all(
    ['Amina', 'Tunde', 'Halima'].map((name) =>
      auth.updateProfile(identity, name),
    ),
  );
  const entries = await auth.db.auditLog.findMany({
    where: { actorId: session.user.id, action: 'profile.update' },
  });
  const transitions = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.beforeCiphertext || !entry.afterCiphertext)
      throw new Error('Incomplete audit record.');
    const before = JSON.parse(
      decryptPii(Buffer.from(entry.beforeCiphertext), 'audit'),
    ) as { name: string };
    const after = JSON.parse(
      decryptPii(Buffer.from(entry.afterCiphertext), 'audit'),
    ) as { name: string };
    transitions.set(before.name, after.name);
  }
  expect(transitions.size).toBe(3);
  let name = session.user.name;
  for (let n = 0; n < 3; n++) {
    const next = transitions.get(name);
    if (!next) throw new Error('Audit history is not contiguous.');
    name = next;
  }
  expect(
    (await auth.authenticate(session.accessToken, deviceId)).user.name,
  ).toBe(name);
});
// App sign-ins end 90 days after their latest renewal (owner 2026-12-13).
it('expires app refresh credentials after 90 unused days', async () => {
  const session = await login();
  now += 90 * 24 * 60 * 60 * 1000;
  await expect(
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('serializes simultaneous refreshes and revokes the winner on replay', async () => {
  const session = await login();
  const outcomes = await Promise.allSettled([
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ]);
  expect(
    outcomes.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  const winner = outcomes.find((result) => result.status === 'fulfilled');
  if (winner?.status !== 'fulfilled') throw new Error('Missing first refresh.');
  await expect(
    auth.authenticate(winner.value.accessToken, deviceId),
  ).rejects.toThrow();
});
it('returns HTTP 429 with retry guidance and does not trust forwarded IP headers', async () => {
  const address = email();
  for (let attempt = 0; attempt < 3; attempt++)
    expect(
      (
        await fetch(`${baseUrl}/auth/request-code`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...device, email: address, ...signup }),
        })
      ).status,
    ).toBe(200);
  const limited = await fetch(`${baseUrl}/auth/request-code`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.4',
    },
    body: JSON.stringify({ ...device, email: address, ...signup }),
  });
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBe('900');
  expect(await limited.text()).not.toContain(address);
});
it('never stores raw OTPs or bearer credentials', async () => {
  const session = await login();
  const stored = await auth.db.authSession.findFirstOrThrow({
    where: { userId: session.user.id },
  });
  expect(stored.accessHash).not.toBe(session.accessToken);
  expect(stored.refreshHash).not.toBe(session.refreshToken);
  expect(stored.accessHash).toMatch(/^[a-f0-9]{64}$/);
  const challenge = await auth.db.authChallenge.findFirstOrThrow({
    where: { emailHash: hashPii(session.user.email, 'email') },
  });
  expect(challenge.codeHash).toBe(
    hashPii(`${challenge.id}:${code(session.user.email)}`, 'auth-otp'),
  );
  expect(challenge.codeHash).toHaveLength(64);
});
it('invalidates a challenge after delivery failure without leaking provider errors', async () => {
  const address = email();
  const failing = new AuthService({
    databaseUrl: process.env.AUTH_TEST_DATABASE_URL,
    mode: 'local',
    now: () => now,
    emailProvider: {
      async sendCode() {
        throw new Error('Provider secret must not escape.');
      },
    },
  });
  try {
    await expect(
      failing.requestCode(
        { ...device, email: address, ...signup },
        randomUUID(),
      ),
    ).rejects.toThrow('Could not send the code.');
    const challenge = await failing.db.authChallenge.findFirstOrThrow({
      where: { emailHash: hashPii(address, 'email') },
    });
    expect(challenge.consumedAt).not.toBeNull();
  } finally {
    await failing.close();
  }
});
it('requires the correct password before delivering a login code and lets a suspended buyer finish signing in view-only', async () => {
  const session = await login();
  const previous = code(session.user.email);
  await expect(
    auth.requestCode(
      {
        ...device,
        email: session.user.email,
        purpose: 'login',
        password: 'Incorrect password 42',
      },
      randomUUID(),
    ),
  ).rejects.toThrow();
  expect(code(session.user.email)).toBe(previous);
  const request = await auth.requestCode(
    { ...device, email: session.user.email, purpose: 'login', password },
    randomUUID(),
  );
  await auth.db.user.update({
    where: { id: session.user.id },
    data: { status: 'suspended' },
  });
  // Owner decision 2026-11-30: a suspended buyer signs in to see orders and
  // pickup passes; bidding, Buy Now, top-ups and withdrawals refuse them.
  const restricted = await auth.verifyCode(
    {
      ...device,
      challengeId: request.challengeId,
      code: code(session.user.email),
    },
    randomUUID(),
  );
  expect(restricted.user.status).toBe('suspended');
  expect(
    (await auth.authenticate(restricted.accessToken, deviceId)).user.status,
  ).toBe('suspended');
});
it('separates recovery from login and resets once while revoking all sessions and pending login challenges', async () => {
  const session = await login();
  const pending = await auth.requestCode(
    { ...device, email: session.user.email, purpose: 'login', password },
    randomUUID(),
  );
  const pendingCode = code(session.user.email);
  const request = await auth.requestCode(
    { ...device, email: session.user.email, purpose: 'reset' },
    randomUUID(),
  );
  const recovery = {
    ...device,
    challengeId: request.challengeId,
    code: code(session.user.email),
    newPassword: 'New unique password 2026',
  };
  await expect(
    auth.verifyCode(
      { ...device, challengeId: request.challengeId, code: recovery.code },
      randomUUID(),
    ),
  ).rejects.toThrow();
  const outcomes = await Promise.allSettled([
    auth.resetPassword(recovery, randomUUID()),
    auth.resetPassword(recovery, randomUUID()),
  ]);
  expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  await expect(
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
  await expect(
    auth.verifyCode(
      { ...device, challengeId: pending.challengeId, code: pendingCode },
      randomUUID(),
    ),
  ).rejects.toThrow();
  now += 900000;
  await expect(
    auth.requestCode(
      { ...device, email: session.user.email, purpose: 'login', password },
      randomUUID(),
    ),
  ).rejects.toThrow();
  const fresh = await auth.requestCode(
    {
      ...device,
      email: session.user.email,
      purpose: 'login',
      password: recovery.newPassword,
    },
    randomUUID(),
  );
  expect(
    (
      await auth.verifyCode(
        {
          ...device,
          challengeId: fresh.challengeId,
          code: code(session.user.email),
        },
        randomUUID(),
      )
    ).user.id,
  ).toBe(session.user.id);
  const saved = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  expect(saved.buyerPasswordHash).not.toContain(recovery.newPassword);
});
it('allows legacy buyers to set their first password only with recovery proof and rejects legacy OTP challenges', async () => {
  const address = email();
  const { encryptPii } = await import('../apps/api/src/security/pii');
  const user = await auth.db.user.create({
    data: {
      name: 'Existing buyer',
      emailHash: hashPii(address, 'email'),
      emailCiphertext: encryptPii(address, 'email'),
    },
  });
  const challengeId = randomUUID();
  await auth.db.authChallenge.create({
    data: {
      id: challengeId,
      emailHash: hashPii(address, 'email'),
      emailCiphertext: encryptPii(address, 'email'),
      codeHash: hashPii(challengeId + ':123456', 'auth-otp'),
      deviceHash: hashPii('mobile:' + deviceId, 'auth-device'),
      client: 'mobile',
      expiresAt: new Date(now + 300000),
    },
  });
  await expect(
    auth.verifyCode({ ...device, challengeId, code: '123456' }, randomUUID()),
  ).rejects.toThrow();
  await expect(
    auth.requestCode(
      { ...device, email: address, purpose: 'login', password },
      randomUUID(),
    ),
  ).rejects.toThrow();
  const request = await auth.requestCode(
    { ...device, email: address, purpose: 'reset' },
    randomUUID(),
  );
  await expect(
    auth.resetPassword(
      {
        ...device,
        deviceId: randomUUID(),
        challengeId: request.challengeId,
        code: code(address),
        newPassword: password,
      },
      randomUUID(),
    ),
  ).rejects.toThrow();
  await auth.resetPassword(
    {
      ...device,
      challengeId: request.challengeId,
      code: code(address),
      newPassword: password,
    },
    randomUUID(),
  );
  expect(
    (await auth.db.user.findUniqueOrThrow({ where: { id: user.id } }))
      .buyerPasswordHash,
  ).toBeTruthy();
});
it('changes password only with current credentials and fences all old sessions', async () => {
  const session = await login();
  const identity = await auth.authenticate(session.accessToken, deviceId);
  await expect(
    auth.changePassword(
      identity,
      {
        currentPassword: 'Incorrect password 42',
        newPassword: 'Updated unique password 42',
      },
      randomUUID(),
    ),
  ).rejects.toThrow();
  const fenced: string[][] = [];
  const previous = auth.beforeSessionRevocation;
  auth.beforeSessionRevocation = async (ids) => {
    fenced.push(ids);
    if (previous) await previous(ids);
  };
  try {
    await auth.changePassword(
      identity,
      { currentPassword: password, newPassword: 'Updated unique password 42' },
      randomUUID(),
    );
  } finally {
    auth.beforeSessionRevocation = previous;
  }
  expect(fenced.flat()).toContain(identity.sessionId);
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  await expect(
    auth.changePassword(
      identity,
      { currentPassword: 'Updated unique password 42', newPassword: password },
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('rejects unknown and staff recovery requests without sending mail or creating users', async () => {
  const unknown = email();
  await expect(
    auth.requestCode(
      { ...device, email: unknown, purpose: 'reset' },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(inbox.has(unknown)).toBe(false);
  // No account for that email (other test files share this database, so
  // the total number of users can change meanwhile).
  expect(
    await auth.db.user.count({
      where: { emailHash: hashPii(unknown, 'email') },
    }),
  ).toBe(0);
  const session = await login();
  await auth.db.user.update({
    where: { id: session.user.id },
    data: { role: 'admin' },
  });
  const previous = code(session.user.email);
  await expect(
    auth.requestCode(
      { ...device, email: session.user.email, purpose: 'reset' },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(code(session.user.email)).toBe(previous);
});
it('stores profile phone and full address encrypted while keeping email and verification protected', async () => {
  const session = await login();
  const identity = await auth.authenticate(session.accessToken, deviceId);
  const profile = await auth.updateProfile(identity, {
    name: 'Amina Yusuf',
    phone: '+2348031234567',
    address: '12 Example Road, Ikeja, Lagos',
  });
  expect(profile).toMatchObject({
    name: 'Amina Yusuf',
    email: session.user.email,
    emailVerified: true,
    phone: '+2348031234567',
    phoneVerified: false,
    address: '12 Example Road, Ikeja, Lagos',
  });
  const saved = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  expect(Buffer.from(saved.addressCiphertext ?? []).toString()).not.toContain(
    'Example Road',
  );
  expect(Buffer.from(saved.phoneCiphertext ?? []).toString()).not.toContain(
    '+234',
  );
  const client = createAuthClient(baseUrl, device);
  await expect(
    client.updateProfile(session.accessToken, {
      name: 'Amina',
      phone: 'invalid',
    }),
  ).rejects.toThrow();
  const response = await fetch(`${baseUrl}/auth/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.accessToken}`,
      'X-Device-Id': deviceId,
    },
    body: JSON.stringify({ name: 'Amina', email: 'changed@example.test' }),
  });
  expect(response.status).toBe(400);
});
it('rejects weak passwords and missing password proofs at the public boundary', async () => {
  const client = createAuthClient(baseUrl, device);
  await expect(
    client.requestCode(
      email(),
      'short',
      'signup',
      'GiddyDeal buyer',
      '',
      false,
      phone(),
    ),
  ).rejects.toThrow();
  const response = await fetch(`${baseUrl}/auth/request-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...device, email: email() }),
  });
  expect(response.status).toBe(400);
});
it('fences legacy email-only sessions during the password-auth rollout', async () => {
  const session = await login();
  const stored = await auth.db.authSession.findUniqueOrThrow({
    where: { accessHash: hashPii(session.accessToken, 'auth-token') },
  });
  await auth.db.authSession.update({
    where: { id: stored.id },
    data: { buyerMfa: false },
  });
  await expect(
    auth.authenticate(session.accessToken, deviceId),
  ).rejects.toThrow();
  await auth.revokeLegacyBuyerSessions();
  expect(
    (await auth.db.authSession.findUniqueOrThrow({ where: { id: stored.id } }))
      .revokedAt,
  ).not.toBeNull();
  await expect(
    auth.refresh(
      { ...device, refreshToken: session.refreshToken },
      session.refreshToken,
      randomUUID(),
    ),
  ).rejects.toThrow();
});
it('rejects unknown sign-in emails with the same credential error and sends no code', async () => {
  const address = email();
  await expect(
    auth.requestCode(
      { ...device, email: address, purpose: 'login', password },
      randomUUID(),
    ),
  ).rejects.toThrow('Invalid email or password.');
  expect(inbox.has(address)).toBe(false);
  expect(
    await auth.db.authChallenge.count({
      where: { emailHash: hashPii(address, 'email') },
    }),
  ).toBe(0);
});
it('limits invalid login attempts by IP even when emails and installations change', async () => {
  const ip = randomUUID();
  for (let index = 0; index < 10; index++)
    await expect(
      auth.requestCode(
        {
          ...device,
          deviceId: randomUUID(),
          email: email(),
          purpose: 'login',
          password,
        },
        ip,
      ),
    ).rejects.toMatchObject({ status: 401 });
  await expect(
    auth.requestCode(
      {
        ...device,
        deviceId: randomUUID(),
        email: email(),
        purpose: 'login',
        password,
      },
      ip,
    ),
  ).rejects.toMatchObject({ status: 429 });
});
it('limits invalid login attempts by installation across different IP addresses', async () => {
  const deviceId = randomUUID();
  for (let index = 0; index < 8; index++)
    await expect(
      auth.requestCode(
        { ...device, deviceId, email: email(), purpose: 'login', password },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 401 });
  await expect(
    auth.requestCode(
      { ...device, deviceId, email: email(), purpose: 'login', password },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 429 });
});
it('limits concurrent recovery requests across addresses without emailing unknown accounts', async () => {
  const ip = randomUUID();
  const addresses = Array.from({ length: 10 }, email);
  const results = await Promise.allSettled(
    addresses.map((address) =>
      auth.requestCode(
        { ...device, deviceId: randomUUID(), email: address, purpose: 'reset' },
        ip,
      ),
    ),
  );
  expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(0);
  expect(
    results.filter(
      (row) => row.status === 'rejected' && row.reason.getStatus() === 400,
    ),
  ).toHaveLength(5);
  expect(
    results.filter(
      (row) => row.status === 'rejected' && row.reason.getStatus() === 429,
    ),
  ).toHaveLength(5);
  expect(addresses.some((address) => inbox.has(address))).toBe(false);
  const deviceId = randomUUID();
  for (let index = 0; index < 3; index++)
    await expect(
      auth.requestCode(
        { ...device, deviceId, email: email(), purpose: 'reset' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
  await expect(
    auth.requestCode(
      { ...device, deviceId, email: email(), purpose: 'reset' },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 429 });
});
it('asks for an 11-digit Nigerian mobile number at sign-up, numbers only', () => {
  expect(nigerianPhoneSchema.parse('08031234567')).toBe('08031234567');
  expect(nigerianPhoneSchema.parse('09121234567')).toBe('09121234567');
  // Newer virtual networks (owner, 2026-12-05).
  expect(nigerianPhoneSchema.parse('07111234567')).toBe('07111234567');
  expect(nigerianPhoneSchema.parse('07211234567')).toBe('07211234567');
  expect(nigerianPhoneSchema.safeParse('07311234567').success).toBe(false);
  // No "+", spaces or letters; exactly 11 digits; Nigerian mobile prefixes.
  expect(nigerianPhoneSchema.safeParse('+2348031234567').success).toBe(false);
  expect(nigerianPhoneSchema.safeParse('0803 123 4567').success).toBe(false);
  expect(nigerianPhoneSchema.safeParse('0803abc4567').success).toBe(false);
  expect(nigerianPhoneSchema.safeParse('0803123456').success).toBe(false);
  expect(nigerianPhoneSchema.safeParse('080312345678').success).toBe(false);
  expect(nigerianPhoneSchema.safeParse('02012345678').success).toBe(false);
  const base = {
    ...device,
    email: 'phone-check@example.test',
    purpose: 'signup' as const,
    password,
    name: 'GiddyDeal buyer',
  };
  expect(requestCodeSchema.safeParse(base).success).toBe(false);
});
it('stores the sign-up phone on the new account and allows one account per number', async () => {
  const number = phone();
  const first = email();
  const request = await auth.requestCode(
    {
      ...device,
      email: first,
      purpose: 'signup',
      password,
      name: 'Chiamaka Obi',
      phone: number,
    },
    randomUUID(),
  );
  const session = await auth.verifyCode(
    { ...device, challengeId: request.challengeId, code: code(first) },
    randomUUID(),
  );
  const user = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
    select: { phoneHash: true, phoneCiphertext: true },
  });
  expect(user.phoneHash).toBe(hashPii(normalizeNigerianPhone(number), 'phone'));
  expect(decryptPii(Buffer.from(user.phoneCiphertext ?? []), 'phone')).toBe(
    normalizeNigerianPhone(number),
  );
  await expect(
    auth.requestCode(
      {
        ...device,
        email: email(),
        purpose: 'signup',
        password,
        name: 'Someone else',
        phone: number,
      },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 409 });
});
it('rejects signup honeypot submissions without creating accounts, challenges or mail', async () => {
  const address = email();
  const client = createAuthClient(baseUrl, {
    ...device,
    deviceId: randomUUID(),
  });
  await expect(
    client.requestCode(
      address,
      password,
      'signup',
      'Synthetic buyer',
      'https://spam.example',
      false,
      phone(),
    ),
  ).rejects.toMatchObject({ status: 400 });
  expect(inbox.has(address)).toBe(false);
  expect(
    await auth.db.user.count({
      where: { emailHash: hashPii(address, 'email') },
    }),
  ).toBe(0);
  expect(
    await auth.db.authChallenge.count({
      where: { emailHash: hashPii(address, 'email') },
    }),
  ).toBe(0);
});
it('limits signup bot attempts by installation and IP across changing addresses', async () => {
  const deviceId = randomUUID();
  for (let index = 0; index < 5; index++)
    await expect(
      auth.requestCode(
        { ...device, deviceId, email: email(), ...signup, website: 'bot' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 400 });
  await expect(
    auth.requestCode(
      { ...device, deviceId, email: email(), ...signup, website: 'bot' },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 429 });
  const ip = randomUUID();
  for (let index = 0; index < 10; index++)
    await expect(
      auth.requestCode(
        {
          ...device,
          deviceId: randomUUID(),
          email: email(),
          ...signup,
          website: 'bot',
        },
        ip,
      ),
    ).rejects.toMatchObject({ status: 400 });
  await expect(
    auth.requestCode(
      {
        ...device,
        deviceId: randomUUID(),
        email: email(),
        ...signup,
        website: 'bot',
      },
      ip,
    ),
  ).rejects.toMatchObject({ status: 429 });
});
it.each(['missing', 'suspended', 'staff'] as const)(
  'blocks %s recovery emails at the HTTP boundary without issuing a challenge',
  async (state) => {
    const address = email();
    if (state !== 'missing') {
      const { encryptPii } = await import('../apps/api/src/security/pii');
      await auth.db.user.create({
        data: {
          name: 'Recovery fixture',
          emailHash: hashPii(address, 'email'),
          emailCiphertext: encryptPii(address, 'email'),
          role: state === 'staff' ? 'admin' : 'buyer',
          status: state === 'suspended' ? 'suspended' : 'active',
        },
      });
    }
    const client = createAuthClient(baseUrl, {
      ...device,
      deviceId: randomUUID(),
    });
    await expect(
      client.requestCode(address, undefined, 'reset'),
    ).rejects.toMatchObject({ status: 400 });
    expect(inbox.has(address)).toBe(false);
    expect(
      await auth.db.authChallenge.count({
        where: { emailHash: hashPii(address, 'email') },
      }),
    ).toBe(0);
  },
);
it('issues recovery challenges only after an active buyer email passes validation and mail dispatch', async () => {
  const session = await login();
  const client = createAuthClient(baseUrl, device);
  const challenge = await client.requestCode(
    session.user.email,
    undefined,
    'reset',
  );
  expect(challenge.challengeId).toBeTruthy();
  expect(inbox.has(session.user.email)).toBe(true);
  const saved = await auth.db.authChallenge.findUniqueOrThrow({
    where: { id: challenge.challengeId },
  });
  expect(saved.purpose).toBe('reset');
  expect(saved.consumedAt).toBeNull();
  await expect(
    client.requestCode('not-an-email', undefined, 'reset'),
  ).rejects.toThrow();
});

it('sends a new sign-up code without the form, once a minute, and the old code stops working', async () => {
  const address = email();
  const number = phone();
  const first = await auth.requestCode(
    {
      ...device,
      email: address,
      purpose: 'signup',
      password,
      name: 'Ngozi Eze',
      phone: number,
    },
    randomUUID(),
  );
  const oldCode = code(address);
  await expect(
    auth.resendCode(
      { ...device, challengeId: first.challengeId },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 429 });
  now += 61_000;
  inbox.delete(address);
  const second = await auth.resendCode(
    { ...device, challengeId: first.challengeId },
    randomUUID(),
  );
  expect(second.challengeId).not.toBe(first.challengeId);
  const newCode = code(address);
  await expect(
    auth.verifyCode(
      { ...device, challengeId: first.challengeId, code: oldCode },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 401 });
  const session = await auth.verifyCode(
    { ...device, challengeId: second.challengeId, code: newCode },
    randomUUID(),
  );
  // The details from the form carried over to the new code.
  const user = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
    select: { name: true, phoneHash: true, buyerPasswordHash: true },
  });
  expect(user.name).toBe('Ngozi Eze');
  expect(user.phoneHash).toBe(hashPii(normalizeNigerianPhone(number), 'phone'));
  expect(user.buyerPasswordHash).toBeTruthy();
  // A used request can't be renewed.
  now += 61_000;
  inbox.delete(address);
  const dead = await auth.resendCode(
    { ...device, challengeId: second.challengeId },
    randomUUID(),
  );
  expect(inbox.has(address)).toBe(false);
  expect(
    await auth.db.authChallenge.findUnique({ where: { id: dead.challengeId } }),
  ).toBeNull();
});
it('answers a resend for an unknown or other-device request the same way, with no email', async () => {
  const before = inbox.size;
  const unknown = await auth.resendCode(
    { ...device, challengeId: randomUUID() },
    randomUUID(),
  );
  expect(unknown).toMatchObject({ expiresInSeconds: 300 });
  // Someone else's device can't renew a real request.
  const address = email();
  const real = await auth.requestCode(
    { ...device, email: address, ...signup },
    randomUUID(),
  );
  now += 61_000;
  inbox.delete(address);
  await auth.resendCode(
    { client: 'mobile', deviceId: randomUUID(), challengeId: real.challengeId },
    randomUUID(),
  );
  expect(inbox.has(address)).toBe(false);
  expect(inbox.size).toBeLessThanOrEqual(before + 1);
});
it('renews a code only once when resend is pressed twice at the same time', async () => {
  const address = email();
  const first = await auth.requestCode(
    { ...device, email: address, ...signup },
    randomUUID(),
  );
  now += 61_000;
  const results = await Promise.all([
    auth.resendCode(
      { ...device, challengeId: first.challengeId },
      randomUUID(),
    ),
    auth.resendCode(
      { ...device, challengeId: first.challengeId },
      randomUUID(),
    ),
  ]);
  const open = await auth.db.authChallenge.findMany({
    where: { emailHash: hashPii(address, 'email'), consumedAt: null },
  });
  expect(open).toHaveLength(1);
  expect(results.map((r) => r.challengeId)).toContain(open[0]?.id);
});
it('stops renewing a sign-in code once the password has changed', async () => {
  const session = await login();
  const user = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  const address = decryptPii(Buffer.from(user.emailCiphertext ?? []), 'email');
  const request = await auth.requestCode(
    { ...device, email: address, purpose: 'login', password },
    randomUUID(),
  );
  await auth.db.user.update({
    where: { id: user.id },
    data: {
      buyerPasswordHash:
        'scrypt32768r8p3$' + '1'.repeat(32) + '$' + '1'.repeat(64),
    },
  });
  now += 61_000;
  inbox.delete(address);
  await auth.resendCode(
    { ...device, challengeId: request.challengeId },
    randomUUID(),
  );
  expect(inbox.has(address)).toBe(false);
});

it('tells a sign-up straight away when the email already has an account, and sends no code', async () => {
  const session = await login();
  const taken = await auth.db.user.findUniqueOrThrow({
    where: { id: session.user.id },
  });
  const takenEmail = decryptPii(
    Buffer.from(taken.emailCiphertext ?? []),
    'email',
  );
  inbox.delete(takenEmail);
  const before = await auth.db.authChallenge.count({
    where: { emailHash: taken.emailHash ?? '' },
  });
  await expect(
    auth.requestCode({ ...device, email: takenEmail, ...signup }, randomUUID()),
  ).rejects.toMatchObject({
    status: 409,
    response: {
      code: 'FIELD_ERROR',
      field: 'email',
      message:
        'This email already has an account. Sign in or reset your password.',
    },
  });
  expect(inbox.has(takenEmail)).toBe(false);
  expect(
    await auth.db.authChallenge.count({
      where: { emailHash: taken.emailHash ?? '' },
    }),
  ).toBe(before);
  // The typed client hands the message and field to the form.
  const client = createAuthClient(baseUrl, {
    ...device,
    deviceId: randomUUID(),
  });
  await expect(
    client.requestCode(
      takenEmail,
      password,
      'signup',
      'Someone',
      '',
      false,
      phone(),
    ),
  ).rejects.toMatchObject({
    status: 409,
    code: 'FIELD_ERROR',
    field: 'email',
  });
});

it.each([
  ['Kennedy+1@Gmail.com', 'kennedy@gmail.com'],
  ['ken.ne.dy+deals+2@gmail.com', 'kennedy@gmail.com'],
  ['k.e.n.n.e.d.y@googlemail.com', 'kennedy@gmail.com'],
  ['amaka+1@outlook.com', 'amaka@outlook.com'],
  // Dots are different people outside Gmail.
  ['ama.ka+1@icloud.com', 'ama.ka@icloud.com'],
  // Unknown services may treat "+" as part of the name.
  ['tunde+1@example.test', 'tunde+1@example.test'],
  ['tunde.ade@yahoo.com', 'tunde.ade@yahoo.com'],
])('finds the inbox behind %s', (address, expected) => {
  expect(emailInbox(address)).toBe(expected);
});
it('allows one account per Gmail inbox, before any code is sent, on web and mobile', async () => {
  const typed = 'ken.nedy+first@gmail.com';
  const first = await auth.requestCode(
    { ...device, email: typed, ...signup },
    randomUUID(),
  );
  const session = await auth.verifyCode(
    { ...device, challengeId: first.challengeId, code: code(typed) },
    randomUUID(),
  );
  // The buyer keeps the address they typed, for emails and for signing in.
  expect(session.user.email).toBe(typed);
  for (const client of ['web', 'mobile'] as const)
    for (const variant of [
      'kennedy@gmail.com',
      'kennedy+2@gmail.com',
      'k.ennedy@googlemail.com',
    ]) {
      now += 900_001;
      await expect(
        auth.requestCode(
          { client, deviceId: randomUUID(), email: variant, ...signup },
          randomUUID(),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'FIELD_ERROR', field: 'email' },
      });
      expect(inbox.has(variant)).toBe(false);
    }
  now += 900_001;
  await auth.requestCode(
    { ...device, email: typed, purpose: 'login', password },
    randomUUID(),
  );
});
it('lets only one of two simultaneous sign-ups have the inbox', async () => {
  const addresses = ['race.one@gmail.com', 'raceone+2@gmail.com'];
  const requests = [];
  for (const address of addresses)
    requests.push(
      await auth.requestCode(
        { ...device, email: address, ...signup },
        randomUUID(),
      ),
    );
  const results = await Promise.allSettled(
    requests.map((request, i) =>
      auth.verifyCode(
        {
          ...device,
          challengeId: request.challengeId,
          code: code(addresses[i] ?? ''),
        },
        randomUUID(),
      ),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ]);
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { status: 409, response: { field: 'email' } },
  });
});
it('counts code emails per inbox, not per spelling', async () => {
  for (let i = 0; i < 3; i++)
    await auth.requestCode(
      { ...device, email: `flood+${i}@gmail.com`, ...signup },
      randomUUID(),
    );
  await expect(
    auth.requestCode(
      { ...device, email: 'f.lood@gmail.com', ...signup },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 429 });
});
it('gives existing buyers their inbox and leaves older duplicates working', async () => {
  const make = async (address: string, createdAt: Date) =>
    auth.db.user.create({
      data: {
        name: 'Existing buyer',
        emailHash: hashPii(address, 'email'),
        emailCiphertext: encryptPii(address, 'email'),
        emailVerifiedAt: new Date(now),
        createdAt,
      },
    });
  const newer = await make('old.buyer+2@gmail.com', new Date(now - 1000));
  const older = await make('oldbuyer@gmail.com', new Date(now - 2000));
  expect(await fillInboxHashes(auth.db)).toBe(1);
  // Safe to run at every start.
  expect(await fillInboxHashes(auth.db)).toBe(1);
  const saved = await auth.db.user.findMany({
    where: { id: { in: [newer.id, older.id] } },
    select: { id: true, emailInboxHash: true, status: true },
  });
  expect(saved.find((u) => u.id === older.id)?.emailInboxHash).toBe(
    inboxHash('oldbuyer@gmail.com'),
  );
  expect(saved.find((u) => u.id === newer.id)).toMatchObject({
    emailInboxHash: null,
    status: 'active',
  });
});
it('lets a buyer change their phone number but not remove it or take another account’s', async () => {
  const [session, other] = [await login(), await login()];
  const client = createAuthClient(baseUrl, device);
  const name = 'Amina Yusuf';
  for (const empty of [null, '', '  '])
    await expect(
      client.updateProfile(session.accessToken, { name, phone: empty }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'FIELD_ERROR',
      detail: 'You can change your phone number, but not remove it.',
    });
  await expect(
    client.updateProfile(session.accessToken, {
      name,
      phone: other.user.phone,
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: 'FIELD_ERROR',
    detail:
      'This phone number is already on another account. Use a different number.',
  });
  const changed = phone();
  expect(
    (await client.updateProfile(session.accessToken, { name, phone: changed }))
      .phone,
  ).toBe(normalizeNigerianPhone(changed));
  // Saving other details with the same number still works.
  expect(
    (
      await client.updateProfile(session.accessToken, {
        name: 'Amina Bello',
        phone: changed,
      })
    ).name,
  ).toBe('Amina Bello');
});
