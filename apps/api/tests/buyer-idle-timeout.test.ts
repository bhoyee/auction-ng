import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AuthService } from '../src/auth/auth-service';
import { createApi } from '../src/app';
import { sessionRefreshLimits } from '@auction-ng/shared';
import { hashPii } from '../src/security/pii';

let clock = Date.now();
let auth: AuthService;
let app: Awaited<ReturnType<typeof createApi>>;
let base: string;
const inbox = new Map<string, string>();
beforeAll(async () => {
  const databaseUrl = process.env.BUYER_IDLE_TEST_DATABASE_URL;
  if (
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw Error('Isolated buyer session database required');
  const options = {
    databaseUrl,
    mode: 'local',
    now: () => clock,
    emailProvider: {
      async sendCode(email: string, code: string) {
        inbox.set(email, code);
      },
    },
  };
  auth = new AuthService(options);
  auth.beforeSessionRevocation = async () => {};
  await auth.db.bidEngineRuntime.create({
    data: {
      namespace: `test:buyer-idle:${randomUUID()}:`,
      redisRunId: 'synthetic',
    },
  });
  app = await createApi(options);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
  await auth?.close();
});
async function account(client: 'web' | 'mobile' = 'web') {
  const email = randomUUID() + '@example.test',
    deviceId = randomUUID();
  const requested = await auth.requestCode(
    {
      purpose: 'signup',
      phone: '080' + String(30000000 + Math.floor(Math.random() * 9999999)),
      email,
      name: 'Synthetic buyer',
      password: 'Synthetic buyer session password 42',
      client,
      deviceId,
    },
    randomUUID(),
  );
  const tokens = await auth.verifyCode(
    {
      challengeId: requested.challengeId,
      code: inbox.get(email) ?? '',
      deviceId,
      client,
    },
    randomUUID(),
  );
  return {
    tokens,
    identity: await auth.authenticate(tokens.accessToken, deviceId),
    deviceId,
    client,
  };
}
it('expires buyers at fifteen minutes despite polling, sockets and refresh, and preserves the deadline across rotation', async () => {
  const f = await account(),
    started = clock;
  const purchaseUnlockedUntil = new Date(started + 30 * 60_000);
  await auth.db.authSession.update({
    where: { id: f.identity.sessionId },
    data: { purchaseUnlockedUntil },
  });
  clock += 14 * 60_000;
  expect(Date.parse((await auth.buyerSession(f.identity)).idleExpiresAt)).toBe(
    started + 15 * 60_000,
  );
  const next = await auth.refresh(
    f.client === 'mobile'
      ? {
          deviceId: f.deviceId,
          client: 'mobile',
          refreshToken: f.tokens.refreshToken,
        }
      : { deviceId: f.deviceId, client: 'web' },
    f.tokens.refreshToken,
    randomUUID(),
  );
  const identity = await auth.authenticate(next.accessToken, f.deviceId);
  expect(
    (
      await auth.db.authSession.findUniqueOrThrow({
        where: { id: identity.sessionId },
      })
    ).purchaseUnlockedUntil,
  ).toEqual(purchaseUnlockedUntil);
  expect(next.sessionState?.idleExpiresAt).toBe(
    new Date(started + 15 * 60_000).toISOString(),
  );
  expect(Date.parse((await auth.realtimeSession(identity)).expiresAt)).toBe(
    started + 15 * 60_000,
  );
  clock = started + 15 * 60_000;
  await expect(
    auth.authenticate(next.accessToken, f.deviceId),
  ).rejects.toMatchObject({ status: 401 });
  await expect(auth.buyerSession(identity, true)).rejects.toMatchObject({
    status: 401,
  });
  await expect(
    auth.refresh(
      f.client === 'mobile'
        ? {
            deviceId: f.deviceId,
            client: 'mobile',
            refreshToken: f.tokens.refreshToken,
          }
        : { deviceId: f.deviceId, client: 'web' },
      next.refreshToken,
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 401 });
});
it('counts only accepted activity and cannot revive an expired or revoked buyer session', async () => {
  const f = await account('web'),
    started = clock;
  const originalExpiry = (await auth.buyerSession(f.identity)).expiresAt;
  clock += 13 * 60_000;
  const active = await auth.buyerSession(f.identity, true);
  expect(Date.parse(active.idleExpiresAt)).toBe(started + 28 * 60_000);
  const next = await auth.refresh(
    f.client === 'mobile'
      ? {
          deviceId: f.deviceId,
          client: 'mobile',
          refreshToken: f.tokens.refreshToken,
        }
      : { deviceId: f.deviceId, client: 'web' },
    f.tokens.refreshToken,
    randomUUID(),
  );
  const identity = await auth.authenticate(next.accessToken, f.deviceId);
  expect((await auth.buyerSession(identity)).expiresAt).toBe(originalExpiry);
  expect((await auth.buyerSession(identity)).idleExpiresAt).toBe(
    active.idleExpiresAt,
  );
  await expect(auth.buyerSession(f.identity, true)).rejects.toMatchObject({
    status: 401,
  });
  clock = started + 28 * 60_000;
  await expect(auth.buyerSession(identity, true)).rejects.toMatchObject({
    status: 401,
  });
});
it('keeps app sign-ins without an idle limit for 90 days from the latest renewal; the website keeps 15 minutes', async () => {
  const day = 24 * 60 * 60_000;
  const f = await account('mobile'),
    web = await account('web'),
    started = clock;
  expect(f.tokens.sessionState?.expiresAt).toBe(
    new Date(started + 90 * day).toISOString(),
  );
  expect(f.tokens.sessionState?.idleExpiresAt).toBe(
    f.tokens.sessionState?.expiresAt,
  );
  clock += 3 * 60 * 60_000;
  // Three idle hours: the website has signed out, the app renews below.
  await expect(
    auth.refresh(
      { deviceId: web.deviceId, client: 'web' },
      web.tokens.refreshToken,
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 401 });
  const renew = (refreshToken: string) =>
    auth.refresh(
      { deviceId: f.deviceId, client: 'mobile', refreshToken },
      refreshToken,
      randomUUID(),
    );
  const first = await renew(f.tokens.refreshToken);
  const identity = await auth.authenticate(first.accessToken, f.deviceId);
  expect(Date.parse((await auth.buyerSession(identity)).expiresAt)).toBe(
    clock + 90 * day,
  );
  expect(Date.parse((await auth.realtimeSession(identity)).expiresAt)).toBe(
    clock + 15 * 60_000,
  );
  // Opened again 80 days later: renewal moves the end to 90 days from now.
  clock += 80 * day;
  const second = await renew(first.refreshToken);
  expect(second.sessionState?.expiresAt).toBe(
    new Date(clock + 90 * day).toISOString(),
  );
  // Left unopened for 90 days: the sign-in has ended.
  clock += 90 * day;
  await expect(renew(second.refreshToken)).rejects.toMatchObject({
    status: 401,
  });
});
it('rate limits activity independently of sign-in and rejects refreshing after the original absolute deadline', async () => {
  const f = await account();
  const ip = randomUUID();
  for (let i = 0; i < 60; i++)
    await auth.buyerSessionRate(f.identity.user.id, ip);
  await expect(
    auth.buyerSessionRate(f.identity.user.id, ip),
  ).rejects.toMatchObject({ status: 429 });
  await auth.db.authSession.update({
    where: { id: f.identity.sessionId },
    data: { expiresAt: new Date(clock + 60_000) },
  });
  expect(
    Date.parse((await auth.buyerSession(f.identity, true)).idleExpiresAt),
  ).toBe(clock + 60_000);
  clock += 60_000;
  await expect(
    auth.refresh(
      f.client === 'mobile'
        ? {
            deviceId: f.deviceId,
            client: 'mobile',
            refreshToken: f.tokens.refreshToken,
          }
        : { deviceId: f.deviceId, client: 'web' },
      f.tokens.refreshToken,
      randomUUID(),
    ),
  ).rejects.toMatchObject({ status: 401 });
});
it('limits session renewal per sign-in without affecting neighbours on one address, and never counts signed-out visitors', async () => {
  const ip = randomUUID();
  const [busy, neighbour] = [await account(), await account()];
  const renew = (f: Awaited<ReturnType<typeof account>>, token: string) =>
    auth.refresh({ deviceId: f.deviceId, client: 'web' }, token, ip);
  // Guests on the same network ask on every page load.
  for (const token of [undefined, 'not-a-session-token'])
    for (let i = 0; i < 100; i++)
      await expect(
        auth.refresh({ deviceId: busy.deviceId, client: 'web' }, token, ip),
      ).rejects.toMatchObject({ status: 401 });
  expect(
    await auth.db.authRateLimit.count({
      where: { key: hashPii(`refresh-ip:${ip}`, 'auth-rate') },
    }),
  ).toBe(0);
  let token = busy.tokens.refreshToken ?? '';
  for (let i = 0; i < sessionRefreshLimits.session; i++)
    token = (await renew(busy, token)).refreshToken ?? '';
  await expect(renew(busy, token)).rejects.toMatchObject({ status: 429 });
  // A neighbour on the same address is unaffected.
  expect(
    (await renew(neighbour, neighbour.tokens.refreshToken ?? '')).user.id,
  ).toBe(neighbour.identity.user.id);
  // Being limited is not being signed out: the same sign-in works again later.
  // Stay active meanwhile, because 15 idle minutes end a session by design.
  await auth.db.authSession.updateMany({
    where: { userId: busy.identity.user.id, revokedAt: null },
    data: { buyerLastActiveAt: new Date(clock + 15 * 60_000) },
  });
  clock += 15 * 60_000 + 1;
  expect((await renew(busy, token)).user.id).toBe(busy.identity.user.id);
}, 60_000);
it('lets many buyers on one address stay active', async () => {
  const ip = randomUUID();
  for (let buyer = 0; buyer < 10; buyer++) {
    const id = randomUUID();
    for (let i = 0; i < 60; i++) await auth.buyerSessionRate(id, ip);
  }
}, 60_000);
it('serializes activity and token rotation without losing an accepted update', async () => {
  const f = await account(),
    started = clock;
  clock += 13 * 60_000;
  const [activity, rotation] = await Promise.allSettled([
    auth.buyerSession(f.identity, true),
    auth.refresh(
      f.client === 'mobile'
        ? {
            deviceId: f.deviceId,
            client: 'mobile',
            refreshToken: f.tokens.refreshToken,
          }
        : { deviceId: f.deviceId, client: 'web' },
      f.tokens.refreshToken,
      randomUUID(),
    ),
  ]);
  expect(rotation.status).toBe('fulfilled');
  if (rotation.status !== 'fulfilled') throw Error('Rotation failed');
  const identity = await auth.authenticate(
    rotation.value.accessToken,
    f.deviceId,
  );
  expect(Date.parse((await auth.buyerSession(identity)).idleExpiresAt)).toBe(
    started + (activity.status === 'fulfilled' ? 28 : 15) * 60_000,
  );
});
it('checks buyer role, web origin, device and strict server-timed HTTP activity; supports mobile', async () => {
  const f = await account();
  const headers = {
    Authorization: `Bearer ${f.tokens.accessToken}`,
    'X-Device-Id': f.deviceId,
    'X-Auction-Client': 'web',
    Origin: auth.origins[0] ?? 'http://localhost:3300',
    'Content-Type': 'application/json',
  };
  const send = (body: unknown, extra = {}) =>
    fetch(base + '/auth/activity', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  expect(
    (await send({}, { Origin: 'https://untrusted.example.test' })).status,
  ).toBe(403);
  expect((await send({ lastActiveAt: '2099-01-01' })).status).toBe(400);
  expect((await send({}, { 'X-Device-Id': randomUUID() })).status).toBe(401);
  const result = await send({});
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect((await result.json()).serverTime).toBe(new Date(clock).toISOString());
  expect((await fetch(base + '/auth/session', { headers })).status).toBe(200);
  await expect(
    auth.buyerSession(
      { ...f.identity, user: { ...f.identity.user, role: 'admin' } },
      true,
    ),
  ).rejects.toMatchObject({ status: 403 });
  const mobile = await account('mobile');
  expect(
    (
      await fetch(base + '/auth/activity', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mobile.tokens.accessToken}`,
          'X-Device-Id': mobile.deviceId,
          'Content-Type': 'application/json',
        },
        body: '{}',
      })
    ).status,
  ).toBe(200);
});
