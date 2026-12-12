import { beforeAll, afterAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { StaffAdminService } from '../src/staff-admin/staff-admin-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { profileSchema } from '@auction-ng/shared';

// Part 3b: staff member page, Active sessions, unlock, admin-sent reset
// link and deactivation handing work back to the queue.
let ledger: LedgerService, auth: AuthService, service: StaffAdminService;
beforeAll(() => {
  const url = process.env.STAFF_MEMBERS_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated staff admin database required');
  ledger = new LedgerService(url);
  auth = new AuthService({ databaseUrl: url });
  service = new StaffAdminService(ledger, auth, {
    fenceEligibility: async () => {},
  });
});
afterAll(async () => {
  await ledger?.close();
  await auth?.close();
});
async function session(userId: string, active = new Date()) {
  return ledger.db.authSession.create({
    data: {
      userId,
      client: 'web',
      staffMfa: true,
      staffAuthenticated: true,
      staffLastActiveAt: active,
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      accessHash: hashPii(randomUUID(), 'access'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
}
async function staff(role = 'admin', permissions?: string[]) {
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic ' + role,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      staffCredential: {
        create: { passwordHash: 'synthetic-not-a-login-hash' },
      },
    },
  });
  if (permissions) {
    const r = await ledger.db.staffRole.create({
      data: {
        name: 'Synthetic ' + randomUUID().slice(0, 8),
        key: 'synthetic-' + randomUUID().slice(0, 8),
        permissions,
      },
    });
    await ledger.db.staffMembership.create({
      data: { userId: user.id, roleId: r.id },
    });
  }
  const s = await session(user.id);
  const who: AuthIdentity = {
    sessionId: s.id,
    user: profileSchema.parse({
      id: user.id,
      name: user.name,
      email,
      phone: null,
      phoneVerified: false,
      emailVerified: true,
      role,
      status: 'active',
    }),
  };
  return { user, who, session: s, email };
}
const command = () => ({
  idempotencyKey: randomUUID(),
  reason: 'Synthetic reviewed action',
});

it('shows a member with sign-ins, live devices, activity and who can manage them', async () => {
  const a = await staff();
  const m = await staff('manager', ['pickup.manage']);
  const extra = await session(m.user.id);
  await ledger.db.staffSignIn.create({
    data: {
      familyId: extra.familyId,
      userId: m.user.id,
      deviceHash: '1'.repeat(64),
      deviceLabel: 'Chrome on Windows',
      ipMasked: '102.89.x.x',
      method: 'password',
      newDevice: true,
    },
  });
  // A stale (idle) session is not "signed in now".
  await session(m.user.id, new Date(Date.now() - 24 * 3600_000));
  await ledger.db.auditLog.create({
    data: {
      actorId: m.user.id,
      action: 'pickup.released',
      entityType: 'pickup',
      entityId: randomUUID(),
    },
  });
  const view = await service.member(a.who, m.user.id);
  expect(view).toMatchObject({
    id: m.user.id,
    email: m.email,
    status: 'active',
    twoFactor: false,
    lockedUntil: null,
    lastSignIn: { device: 'Chrome on Windows', address: '102.89.x.x' },
    handback: { supportChats: 0, storageJobs: 0 },
    canManage: true,
  });
  expect(view.sessions).toHaveLength(2);
  expect(view.sessions.map((s) => s.device)).toContain('Chrome on Windows');
  expect(view.activity[0]?.action).toBe('pickup.released');
  // A delegated manager can view an admin but not act on them.
  const lead = await staff('manager', ['staff.manage']);
  await expect(service.member(lead.who, a.user.id)).resolves.toMatchObject({
    canManage: false,
  });
  await expect(
    service.memberAction(lead.who, {
      ...command(),
      id: a.user.id,
      action: 'sign-out',
    }),
  ).rejects.toMatchObject({ status: 403 });
  // Without staff.manage nobody sees the page.
  await expect(service.member(m.who, a.user.id)).rejects.toMatchObject({
    status: 403,
  });
});

it('lists live staff sessions and signs out one device or everywhere', async () => {
  const a = await staff();
  const m = await staff('manager', ['pickup.manage']);
  const second = await session(m.user.id);
  const page = await service.staffSessions(a.who, {});
  const mine = page.items.filter((s) => s.userId === m.user.id);
  expect(mine).toHaveLength(2);
  expect(page.items.find((s) => s.id === a.session.familyId)?.current).toBe(
    true,
  );
  const one = await service.memberAction(a.who, {
    ...command(),
    id: m.user.id,
    action: 'sign-out',
    sessionId: second.familyId,
  });
  expect(one.message).toBe('Signed out on that device.');
  expect(
    (
      await ledger.db.authSession.findUniqueOrThrow({
        where: { id: second.id },
      })
    ).revokedAt,
  ).not.toBeNull();
  expect(
    (
      await ledger.db.authSession.findUniqueOrThrow({
        where: { id: m.session.id },
      })
    ).revokedAt,
  ).toBeNull();
  const all = await service.memberAction(a.who, {
    ...command(),
    id: m.user.id,
    action: 'sign-out',
  });
  expect(all.message).toBe('Signed out everywhere (1 session).');
  expect(
    await ledger.db.authSession.count({
      where: { userId: m.user.id, revokedAt: null },
    }),
  ).toBe(0);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: m.user.id, action: 'staff.staff_member_sign_out' },
    }),
  ).toBe(2);
});

it('unlocks a locked account and sends an admin reset link', async () => {
  const a = await staff();
  const m = await staff('manager', ['pickup.manage']);
  await ledger.db.staffCredential.update({
    where: { userId: m.user.id },
    data: {
      failedAttempts: 5,
      lockedUntil: new Date(Date.now() + 15 * 60_000),
    },
  });
  expect((await service.member(a.who, m.user.id)).lockedUntil).not.toBeNull();
  await expect(
    service.memberAction(a.who, {
      ...command(),
      id: m.user.id,
      action: 'unlock',
    }),
  ).resolves.toMatchObject({ message: 'Account unlocked.' });
  const cred = await ledger.db.staffCredential.findUniqueOrThrow({
    where: { userId: m.user.id },
  });
  expect(cred).toMatchObject({ failedAttempts: 0, lockedUntil: null });
  await expect(
    service.memberAction(a.who, {
      ...command(),
      id: m.user.id,
      action: 'password-reset',
    }),
  ).resolves.toMatchObject({
    message: 'Reset link sent. It works once, for 30 minutes.',
  });
  const reset = await ledger.db.staffPasswordReset.findFirstOrThrow({
    where: { userId: m.user.id },
  });
  expect(reset.requestedById).toBe(a.user.id);
  expect(reset.usedAt).toBeNull();
  // A session id only makes sense for signing out.
  await expect(
    service.memberAction(a.who, {
      ...command(),
      id: m.user.id,
      action: 'unlock',
      sessionId: randomUUID(),
    }),
  ).rejects.toThrow();
});

it('deactivating hands open support chats back to the queue', async () => {
  const a = await staff();
  const m = await staff('support', ['support.manage']);
  const buyerEmail = randomUUID() + '@example.test';
  const buyer = await ledger.db.user.create({
    data: {
      name: 'Synthetic buyer',
      role: 'buyer',
      emailHash: hashPii(buyerEmail, 'email'),
      emailCiphertext: encryptPii(buyerEmail, 'email'),
    },
  });
  const chat = await ledger.db.supportConversation.create({
    data: {
      number: 'SUP-' + randomUUID().slice(0, 8).toUpperCase(),
      buyerId: buyer.id,
      createdById: buyer.id,
      createKey: randomUUID(),
      requestHash: '0'.repeat(64),
      subjectCiphertext: encryptPii('Pickup time', 'support-text'),
      referenceCiphertext: encryptPii('INV', 'support-text'),
      topic: 'bidding',
      mode: 'human',
      status: 'in_progress',
      state: 'open',
      assigneeId: m.user.id,
    },
  });
  expect((await service.member(a.who, m.user.id)).handback).toEqual({
    supportChats: 1,
    storageJobs: 0,
  });
  const fresh = await ledger.db.user.findUniqueOrThrow({
    where: { id: m.user.id },
  });
  const result = await service.archive(a.who, {
    ...command(),
    entity: 'user',
    id: m.user.id,
    operation: 'archive',
    expectedUpdatedAt: fresh.updatedAt.toISOString(),
  });
  expect(result.message).toBe(
    'Deactivated. 1 support chat went back to the queue.',
  );
  expect(
    await ledger.db.supportConversation.findUniqueOrThrow({
      where: { id: chat.id },
    }),
  ).toMatchObject({ assigneeId: null, state: 'waiting' });
  await expect(service.member(a.who, m.user.id)).resolves.toMatchObject({
    status: 'deactivated',
  });
});
