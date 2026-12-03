import { beforeAll, it, expect } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { profileSchema } from '@auction-ng/shared';
import { LedgerService } from '../src/ledger/ledger-service';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { StaffAdminService } from '../src/staff-admin/staff-admin-service';
import { RiskService } from '../src/risk/risk-service';
import { RiskScanService } from '../src/risk/risk-scan';

// Fraud and risk, part 2 (owner decisions 2026-11-30): the minute-by-minute
// scan over sign-ins, bids, cancellations, refund requests and disputes.
let ledger: LedgerService, scanner: RiskScanService, risk: RiskService;
const fenced: string[] = [];
beforeAll(async () => {
  const url = process.env.RISK_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated database required');
  ledger = new LedgerService(url);
  const auth = new AuthService({ databaseUrl: url, mode: 'local' });
  const fence = async (_tx: unknown, userId: string) => {
    fenced.push(userId);
  };
  scanner = new RiskScanService(ledger, fence, {
    sessions: 0,
    bids: 0,
    cancellations: 0,
    refunds: 0,
    disputes: 0,
  });
  risk = new RiskService(
    ledger,
    new StaffAdminService(ledger, auth, { fenceEligibility: async () => {} }),
    fence,
  );
});

async function buyer(status = 'active') {
  const email = randomUUID() + '@example.test';
  return ledger.db.user.create({
    data: {
      name: 'Synthetic buyer',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      status,
    },
  });
}
async function signIn(userId: string, deviceHash: string) {
  return ledger.db.authSession.create({
    data: {
      userId,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash,
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
}
const device = () => randomBytes(32).toString('hex');
async function lot() {
  const category = await ledger.db.category.create({
    data: { name: 'Scan ' + randomUUID().slice(0, 8), slug: randomUUID() },
  });
  const location = await ledger.db.location.create({
    data: {
      name: 'Scan centre ' + randomUUID().slice(0, 8),
      code: randomUUID().slice(0, 30),
      address: 'Synthetic',
      hours: {},
      capacityPerSlot: 5,
    },
  });
  return ledger.db.lot.create({
    data: {
      title: 'Synthetic blender',
      description: 'Synthetic',
      condition: 'open_box',
      retailPriceKobo: 900000n,
      startPriceKobo: 50000n,
      startAt: new Date(),
      endAt: new Date(Date.now() + 3600000),
      categoryId: category.id,
      locationId: location.id,
      status: 'open',
    },
  });
}
const flags = (userId: string) =>
  ledger.db.riskFlag.findMany({ where: { userId } });

it('suspends a buyer who signs in on a suspended buyer’s device, once, and holds their queued withdrawals', async () => {
  const banned = await buyer('suspended');
  const shared = device();
  await signIn(banned.id, shared);
  const comeback = await buyer();
  await signIn(comeback.id, shared);
  await scanner.scan();
  await scanner.scan();
  const [flag, ...rest] = await flags(comeback.id);
  expect(rest).toHaveLength(0);
  expect(flag).toMatchObject({
    ruleKey: 'linked_suspended',
    autoAction: 'suspended',
    relatedUserIds: [banned.id],
  });
  const user = await ledger.db.user.findUniqueOrThrow({
    where: { id: comeback.id },
  });
  expect(user.status).toBe('suspended');
  expect(fenced).toContain(comeback.id);
  expect(
    (
      await ledger.db.riskAccountState.findUniqueOrThrow({
        where: { userId: comeback.id },
      })
    ).suspendedByRule,
  ).toBe('linked_suspended');
  expect(
    await ledger.db.authSession.count({
      where: { userId: comeback.id, revokedAt: null },
    }),
  ).toBe(0);
  expect(
    await ledger.db.staffActivityEvent.count({
      where: { kind: 'risk.flag', entityId: flag?.id },
    }),
  ).toBe(1);
});

it('flags three buyer accounts on one device without acting, and only once per account count', async () => {
  const shared = device();
  const users = [await buyer(), await buyer(), await buyer()];
  for (const u of users) await signIn(u.id, shared);
  await scanner.scan();
  const raised = await ledger.db.riskFlag.findMany({
    where: {
      ruleKey: 'many_accounts_device',
      userId: { in: users.map((u) => u.id) },
    },
  });
  expect(raised).toHaveLength(1);
  expect(raised[0]).toMatchObject({ severity: 'medium', autoAction: 'none' });
  for (const u of users)
    expect(
      (await ledger.db.user.findUniqueOrThrow({ where: { id: u.id } })).status,
    ).toBe('active');
});

it('flags accounts sharing a device that bid on the same lot, flag only by default', async () => {
  const shared = device();
  const [a, b] = [await buyer(), await buyer()];
  await signIn(a.id, shared);
  await signIn(b.id, shared);
  const item = await lot();
  for (const u of [a, b])
    await ledger.db.bid.create({
      data: {
        userId: u.id,
        lotId: item.id,
        amountKobo: 50000n,
        maxKobo: 50000n,
        idempotencyKey: randomUUID(),
      },
    });
  await scanner.scan();
  await scanner.scan();
  const raised = await ledger.db.riskFlag.findMany({
    where: { ruleKey: 'linked_same_lot', userId: { in: [a.id, b.id] } },
  });
  expect(raised).toHaveLength(1);
  expect(raised[0]?.autoAction).toBe('none');
  expect(raised[0]?.severity).toBe('high');
  expect(
    (await ledger.db.user.findUniqueOrThrow({ where: { id: a.id } })).status,
  ).toBe('active');
});

it('flags more than three refund requests or disputes in 30 days', async () => {
  const u = await buyer();
  const staffEmail = randomUUID() + '@example.test';
  const staff = await ledger.db.user.create({
    data: {
      name: 'Synthetic support',
      role: 'support',
      emailHash: hashPii(staffEmail, 'email'),
      emailCiphertext: encryptPii(staffEmail, 'email'),
    },
  });
  for (let i = 0; i < 4; i++) {
    const invoice = await ledger.db.invoice.create({
      data: {
        userId: u.id,
        hammerTotalKobo: 50000n,
        premiumKobo: 0n,
        lotFeeKobo: 0n,
        vatKobo: 0n,
        totalKobo: 50000n,
        status: 'paid',
        paidAt: new Date(),
      },
    });
    await ledger.db.refundRequest.create({
      data: {
        id: randomUUID(),
        invoiceId: invoice.id,
        requestedById: staff.id,
        reason: 'damaged',
        amountKobo: 50000n,
      },
    });
  }
  await scanner.scan();
  const [flag] = await flags(u.id);
  expect(flag).toMatchObject({
    ruleKey: 'refunds_disputes',
    severity: 'low',
    autoAction: 'none',
  });
});

it('revokes a strike once, through the bid eligibility fence', async () => {
  const u = await buyer();
  const strike = await ledger.db.strike.create({
    data: {
      userId: u.id,
      reference: 'test:' + randomUUID(),
      reason: encryptPii('Synthetic', 'audit').toString('base64'),
    },
  });
  const admin = await identity();
  const input = {
    id: strike.id,
    note: 'Issued by mistake',
    idempotencyKey: randomUUID(),
  };
  await risk.revokeStrike(admin, input);
  await risk.revokeStrike(admin, input);
  await expect(
    risk.revokeStrike(admin, { ...input, idempotencyKey: randomUUID() }),
  ).rejects.toThrow('already revoked');
  expect(
    (await ledger.db.strike.findUniqueOrThrow({ where: { id: strike.id } }))
      .revokedAt,
  ).not.toBeNull();
  expect(fenced).toContain(u.id);
});

async function identity(): Promise<AuthIdentity> {
  const email = 'risk-' + randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic admin',
      role: 'admin',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
    },
  });
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      staffAuthenticated: true,
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      accessHash: hashPii(randomUUID(), 'access'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  return {
    sessionId: session.id,
    user: profileSchema.parse({
      id: user.id,
      name: user.name,
      email,
      phone: null,
      phoneVerified: false,
      emailVerified: true,
      role: 'admin',
      status: 'active',
    }),
  };
}

it('waits for late-saved rows and never moves its position backwards', async () => {
  const patient = new RiskScanService(ledger, async () => {});
  const banned = await buyer('suspended');
  const shared = device();
  await signIn(banned.id, shared);
  const fresh = await buyer();
  await signIn(fresh.id, shared);
  // Production settle time: a brand-new sign-in is left for a later run.
  await patient.scan();
  expect(await flags(fresh.id)).toHaveLength(0);
  const before = await ledger.db.riskScanCursor.findUniqueOrThrow({
    where: { source: 'sessions' },
  });
  await scanner.scan();
  expect(await flags(fresh.id)).toHaveLength(1);
  const after = await ledger.db.riskScanCursor.findUniqueOrThrow({
    where: { source: 'sessions' },
  });
  expect(after.lastAt.getTime()).toBeGreaterThanOrEqual(
    before.lastAt.getTime(),
  );
});

it('links active buyers already on a device when a suspended buyer signs in on it', async () => {
  const shared = device();
  const family = await buyer();
  await signIn(family.id, shared);
  await scanner.scan();
  const banned = await buyer('suspended');
  await signIn(banned.id, shared);
  await scanner.scan();
  const [flag] = await flags(family.id);
  expect(flag).toMatchObject({
    ruleKey: 'linked_suspended',
    relatedUserIds: [banned.id],
  });
});
