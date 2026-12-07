import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { NativePushService } from '../src/native-push/native-push-service';
import { encryptPii, hashPii } from '../src/security/pii';
import type { AuthIdentity } from '../src/auth/auth-service';
let ledger: LedgerService, service: NativePushService;
const send = vi.fn(async () => ({ id: randomUUID(), status: 'ok' as const }));
beforeAll(() => {
  const url =
    process.env.NATIVE_PUSH_TEST_DATABASE_URL ??
    process.env.AUTH_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated native push test database required.');
  ledger = new LedgerService(url);
  service = new NativePushService(ledger, send);
});
afterAll(async () => ledger?.close());
async function buyer(client = 'mobile') {
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic mobile buyer',
      emailVerifiedAt: new Date(),
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
    },
  });
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      client,
      buyerMfa: true,
      accessHash: randomUUID().padEnd(64, '0'),
      refreshHash: randomUUID().padEnd(64, '0'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const identity = {
    user: { id: user.id, role: 'buyer', status: 'active', emailVerified: true },
    sessionId: session.id,
  } as AuthIdentity;
  return { identity, user, session };
}
async function notify(userId: string) {
  return ledger.db.notification.create({
    data: {
      userId,
      channel: 'email',
      template: 'outbid-v1',
      payloadCiphertext: encryptPii('{}', 'notification'),
    },
  });
}
it('registers only active mobile buyer sessions and encrypts tokens', async () => {
  const a = await buyer(),
    web = await buyer('web');
  const token = 'ExponentPushToken[' + randomUUID() + ']';
  await expect(
    service.register(web.identity, { token, platform: 'android' }),
  ).rejects.toMatchObject({ status: 403 });
  await service.register(a.identity, { token, platform: 'android' });
  const row = await ledger.db.nativePushDevice.findUniqueOrThrow({
    where: { tokenHash: hashPii(token, 'native-push-token') },
  });
  expect(row.userId).toBe(a.user.id);
  expect(Buffer.from(row.tokenCiphertext).toString()).not.toContain(token);
  expect(await service.disable(a.identity)).toEqual({ enabled: false });
});
it('requires the server push switch before registering a real-provider device', async () => {
  const a = await buyer();
  const input = {
    token: 'ExponentPushToken[' + randomUUID() + ']',
    platform: 'android' as const,
  };
  const configured = new NativePushService(ledger);
  try {
    vi.stubEnv('EXPO_PUSH_ENABLED', 'false');
    await expect(configured.register(a.identity, input)).rejects.toMatchObject({
      status: 503,
    });
    vi.stubEnv('EXPO_PUSH_ENABLED', 'true');
    await expect(configured.register(a.identity, input)).resolves.toEqual({
      enabled: true,
    });
    await configured.disable(a.identity);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('delivers a notification once across concurrent delivery attempts and stops after revocation', async () => {
  const a = await buyer();
  await service.register(a.identity, {
    token: 'ExponentPushToken[' + randomUUID() + ']',
    platform: 'android',
  });
  await notify(a.user.id);
  send.mockClear();
  await Promise.all([service.deliver(), service.deliver(), service.deliver()]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]).toBeDefined();
  await ledger.db.authSession.update({
    where: { id: a.session.id },
    data: { revokedAt: new Date() },
  });
  await notify(a.user.id);
  await service.deliver();
  expect(send).toHaveBeenCalledTimes(1);
});
it('does not replay older account notifications to a newly registered shared phone', async () => {
  const a = await buyer(),
    b = await buyer();
  const token = 'ExponentPushToken[' + randomUUID() + ']';
  await notify(b.user.id);
  await service.register(a.identity, { token, platform: 'android' });
  await service.register(b.identity, { token, platform: 'android' });
  send.mockClear();
  await service.deliver();
  expect(send).not.toHaveBeenCalled();
  await notify(b.user.id);
  await service.deliver();
  expect(send).toHaveBeenCalledTimes(1);
});
it('pushes one ending-soon reminder per check, with its own text, and not the bell-only item notices', async () => {
  const a = await buyer();
  await service.register(a.identity, {
    token: 'ExponentPushToken[' + randomUUID() + ']',
    platform: 'android',
  });
  for (const template of ['watch-ending-item-v1', 'watch-ending-item-v1'])
    await ledger.db.notification.create({
      data: {
        userId: a.user.id,
        channel: 'in_app',
        status: 'sent',
        template,
        payloadCiphertext: encryptPii('{}', 'notification'),
      },
    });
  await ledger.db.notification.create({
    data: {
      userId: a.user.id,
      channel: 'email',
      template: 'watch-ending-v1',
      payloadCiphertext: encryptPii('{}', 'notification'),
    },
  });
  send.mockClear();
  await service.deliver();
  await service.deliver();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]).toEqual([
    expect.objectContaining({
      body: 'Items you watched end within the hour. Open GiddyDeal to bid.',
    }),
  ]);
});
// 2026-12-07: support replies wait a moment and skip ones read in the chat.
it('pushes a support reply only if it is still unread after a short wait', async () => {
  const a = await buyer();
  await service.register(a.identity, {
    token: 'ExponentPushToken[' + randomUUID() + ']',
    platform: 'android',
  });
  await ledger.db.nativePushDevice.updateMany({
    where: { userId: a.user.id },
    data: { enabledAt: new Date(Date.now() - 60_000) },
  });
  const support = (createdAt: Date, readAt: Date | null = null) =>
    ledger.db.notification.create({
      data: {
        userId: a.user.id,
        channel: 'in_app',
        status: 'sent',
        template: 'support-v1',
        reference: `support:${randomUUID()}:${randomUUID()}`,
        payloadCiphertext: encryptPii('{}', 'notification'),
        createdAt,
        readAt,
      },
    });
  send.mockClear();
  await support(new Date());
  await support(new Date(Date.now() - 30_000), new Date());
  await service.deliver();
  expect(send).not.toHaveBeenCalled();
  await support(new Date(Date.now() - 30_000));
  await service.deliver();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]).toEqual([
    expect.objectContaining({
      body: 'GiddyDeal support replied. Open the app to read it.',
    }),
  ]);
});
