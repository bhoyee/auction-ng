import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  buyerListPageSchema,
  buyerOverviewSchema,
  buyerSegment,
  maskBuyerPhone,
  parseBuyerNumber,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { BuyerStatsService } from '../src/buyers/buyer-stats';
import { LedgerService } from '../src/ledger/ledger-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Buyers list (owner decisions 2026-12-01): figures, segments, tabs,
// search, paging and who may see or export what.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
let stats: BuyerStatsService;
type Who = { token: string; device: string; userId: string };
let admin: Who, support: Who, warehouse: Who, exporter: Who;
let locationId = '';
const unique = () => randomUUID().slice(0, 8);
const DAY = 86_400_000;

beforeAll(async () => {
  const url = process.env.BUYERS_ADMIN_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated buyers database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  stats = new BuyerStatsService(ledger.db);
  admin = await person('admin');
  support = await person('support');
  warehouse = await person('warehouse');
  exporter = await person('support');
  const role = await ledger.db.staffRole.create({
    data: {
      name: `Exports ${unique()}`,
      key: randomUUID(),
      permissions: ['buyers.read', 'buyers.export'],
    },
  });
  await ledger.db.staffMembership.create({
    data: { userId: exporter.userId, roleId: role.id },
  });
  locationId = (
    await ledger.db.location.create({
      data: {
        code: randomUUID().slice(0, 30),
        name: 'Ikeja hub',
        address: '14 Oba Akran Avenue',
        hours: {},
        capacityPerSlot: 20,
      },
    })
  ).id;
});
afterAll(async () => {
  await app?.close();
  await ledger?.db.$disconnect();
});

async function person(
  role: string,
  options: { name?: string; createdAt?: Date } = {},
) {
  const email = `${randomUUID()}@example.test`;
  const phone = `+234803${randomInt(1000000, 9999999)}`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: options.name ?? `Test ${role}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      phoneHash: hashPii(phone, 'phone'),
      phoneCiphertext: encryptPii(phone, 'phone'),
      emailVerifiedAt: new Date(),
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
      ...(role === 'buyer'
        ? {}
        : {
            staffCredential: {
              create: { passwordHash: 'synthetic-not-a-login' },
            },
          }),
    },
  });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      ...(role === 'buyer' ? { buyerMfa: true } : { staffAuthenticated: true }),
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 3600000),
      expiresAt: new Date(Date.now() + 3600000),
      ...(options.createdAt ? { buyerLastActiveAt: options.createdAt } : {}),
    },
  });
  await confirmStaffFixture(ledger.db, user.id);
  return { token, device, userId: user.id, email, phone };
}
async function call(who: Who, path: string) {
  const response = await fetch(`${base}/${path}`, {
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
    },
  });
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON.
  }
  return { status: response.status, json, text };
}
async function list(query = '') {
  const r = await call(admin, 'admin/buyers' + (query ? '?' + query : ''));
  if (r.status !== 200) throw new Error(r.text);
  return buyerListPageSchema.parse(r.json);
}
async function win(userId: string, totalKobo: number, at = new Date()) {
  const invoice = await ledger.db.invoice.create({
    data: {
      userId,
      hammerTotalKobo: BigInt(totalKobo),
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: BigInt(totalKobo),
      status: 'paid',
      paidAt: at,
      createdAt: at,
    },
  });
  await ledger.db.fulfilment.create({
    data: { invoiceId: invoice.id, userId, locationId },
  });
  return invoice;
}
const drain = async () => {
  while ((await stats.refreshBatch(500)) > 0) {
    // keep going until every marked buyer is recomputed
  }
};

describe('segment rules', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  it('reseller beats new, new is under 30 days, everyone else is regular', () => {
    expect(
      buyerSegment({
        joinedAt: new Date(now.getTime() - DAY),
        wins30d: 10,
        now,
      }),
    ).toBe('reseller');
    expect(
      buyerSegment({
        joinedAt: new Date(now.getTime() - DAY),
        wins30d: 9,
        now,
      }),
    ).toBe('new');
    expect(
      buyerSegment({
        joinedAt: new Date(now.getTime() - 31 * DAY),
        wins30d: 0,
        now,
      }),
    ).toBe('regular');
    expect(
      buyerSegment({
        joinedAt: new Date(now.getTime() - 31 * DAY),
        wins30d: 3,
        now,
        resellerWins: 3,
      }),
    ).toBe('reseller');
  });
  it('reads buyer IDs and masks phones', () => {
    expect(parseBuyerNumber('B-10021')).toBe(10021);
    expect(parseBuyerNumber('b10021')).toBe(10021);
    expect(parseBuyerNumber('Chiamaka')).toBeUndefined();
    expect(maskBuyerPhone('+2348034417123')).toBe('0803 ••• 7123');
  });
});

describe('figures and list', () => {
  let reseller: Awaited<ReturnType<typeof person>>;
  let regular: Awaited<ReturnType<typeof person>>;
  let fresh: Awaited<ReturnType<typeof person>>;
  beforeAll(async () => {
    reseller = await person('buyer', {
      name: 'Kelechi Uba',
      createdAt: new Date(Date.now() - 200 * DAY),
    });
    regular = await person('buyer', {
      name: 'Aisha Lawal',
      createdAt: new Date(Date.now() - 100 * DAY),
    });
    fresh = await person('buyer', { name: 'Blessing George' });
    for (let i = 0; i < 10; i++) await win(reseller.userId, 1_000_000);
    await win(regular.userId, 500_000, new Date(Date.now() - 60 * DAY));
    await ledger.db.strike.create({
      data: {
        userId: regular.userId,
        reference: randomUUID(),
        reason: 'Abusive to staff',
      },
    });
    await drain();
  });

  it('works out spend, wins, strikes, hub and segment from the source tables', async () => {
    const row = await ledger.db.buyerStats.findUniqueOrThrow({
      where: { userId: reseller.userId },
    });
    expect(row).toMatchObject({
      lotsWon: 10,
      totalSpentKobo: 10_000_000n,
      wins30d: 10,
      segment: 'reseller',
      usualLocationId: locationId,
      pickupsDue: 0,
    });
    const other = await ledger.db.buyerStats.findUniqueOrThrow({
      where: { userId: regular.userId },
    });
    expect(other).toMatchObject({
      lotsWon: 1,
      activeStrikes: 1,
      segment: 'regular',
      pickupsDue: 1,
      pickupsOnTime: 0,
    });
    expect(
      (
        await ledger.db.buyerStats.findUniqueOrThrow({
          where: { userId: fresh.userId },
        })
      ).segment,
    ).toBe('new');
  });

  it('marks a buyer for refresh when their records change', async () => {
    await win(fresh.userId, 250_000);
    expect(
      await ledger.db.buyerStatsDirty.findUnique({
        where: { userId: fresh.userId },
      }),
    ).not.toBeNull();
    await drain();
    expect(
      (
        await ledger.db.buyerStats.findUniqueOrThrow({
          where: { userId: fresh.userId },
        })
      ).totalSpentKobo,
    ).toBe(250_000n);
  });

  it('sorts by total spent, masks phones and gives buyer IDs', async () => {
    const page = await list();
    expect(page.items[0]?.id).toBe(reseller.userId);
    const first = page.items[0];
    expect(first?.buyerNumber).toMatch(/^B-\d{5,}$/);
    expect(first?.phone).toMatch(/^0803 ••• \d{4}$/);
    expect(first?.phone).not.toContain(reseller.phone.slice(-7, -4));
    expect(first?.hub).toBe('Ikeja hub');
    expect(first?.segment).toBe('reseller');
    expect(first?.verified).toBe('email');
    expect(page.counts.all).toBe(3);
    expect(page.counts.resellers).toBe(1);
    expect(page.counts.not_verified).toBe(3);
  });

  it('finds a buyer by part of a name, full email, full phone or buyer ID', async () => {
    expect((await list('q=aisha')).items.map((r) => r.id)).toEqual([
      regular.userId,
    ]);
    expect(
      (await list('q=' + encodeURIComponent(regular.email))).items.map(
        (r) => r.id,
      ),
    ).toEqual([regular.userId]);
    const local = '0' + regular.phone.slice(4);
    expect((await list('q=' + local)).items.map((r) => r.id)).toEqual([
      regular.userId,
    ]);
    const number = (await list('q=aisha')).items[0]?.buyerNumber ?? '';
    expect((await list('q=' + number)).items.map((r) => r.id)).toEqual([
      regular.userId,
    ]);
  });

  it('filters by tab, strikes, spend band and hub, and pages with a cursor', async () => {
    expect((await list('tab=resellers')).items.map((r) => r.id)).toEqual([
      reseller.userId,
    ]);
    expect((await list('tab=new')).items.map((r) => r.id)).toEqual([
      fresh.userId,
    ]);
    expect((await list('strikes=1')).items.map((r) => r.id)).toEqual([
      regular.userId,
    ]);
    expect((await list('spent=50k_500k')).items.map((r) => r.id)).toEqual([
      reseller.userId,
    ]);
    expect((await list('locationId=' + locationId)).items).toHaveLength(3);
    const one = await list('limit=1');
    expect(one.nextCursor).not.toBeNull();
    const two = await list('limit=1&cursor=' + one.nextCursor);
    expect(two.items[0]?.id).not.toBe(one.items[0]?.id);
    const won = await list('sort=won&limit=1');
    expect(won.items[0]?.id).toBe(reseller.userId);
    expect((await call(admin, 'admin/buyers?bogus=1')).status).toBe(400);
  });

  it('shows suspended and flagged buyers in their own tabs', async () => {
    await ledger.db.user.update({
      where: { id: fresh.userId },
      data: { status: 'suspended' },
    });
    const page = await list('tab=suspended');
    expect(page.items.map((r) => r.id)).toEqual([fresh.userId]);
    expect(page.items[0]?.status).toBe('suspended');
  });

  it('gives the overview cards', async () => {
    const r = await call(admin, 'admin/buyers/overview');
    const o = buyerOverviewSchema.parse(r.json);
    expect(o.registered).toBe(3);
    expect(o.resellers).toBe(1);
    expect(o.resellerWins).toBe(10);
    expect(o.suspended).toBe(1);
  });
});

describe('permissions', () => {
  it('needs buyers.read; warehouse staff get no money figures', async () => {
    expect((await call(warehouse, 'admin/buyers')).status).toBe(403);
    expect((await call(warehouse, 'admin/buyers/overview')).status).toBe(403);
    expect((await call(support, 'admin/buyers')).status).toBe(200);
  });

  it('exports only with buyers.export, with contacts only for buyers.contact, and logs it', async () => {
    expect((await call(support, 'admin/buyers/export')).status).toBe(403);
    const masked = await call(exporter, 'admin/buyers/export');
    expect(masked.status).toBe(200);
    const csv = String(masked.json.csv);
    expect(csv).toContain('Phone (masked)');
    expect(csv).not.toContain('@example.test');
    const full = await call(admin, 'admin/buyers/export');
    expect(String(full.json.csv)).toContain('@example.test');
    const logs = await ledger.db.auditLog.findMany({
      where: { action: 'buyers.exported' },
    });
    expect(logs.length).toBeGreaterThanOrEqual(2);
    const after = JSON.parse(
      decryptPii(Buffer.from(logs[0]?.afterCiphertext ?? []), 'audit'),
    ) as { rows: number };
    expect(after.rows).toBeGreaterThan(0);
  });

  it('saves hidden columns per staff member', async () => {
    const r = await fetch(`${base}/admin/buyers/preferences`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${support.token}`,
        'X-Device-Id': support.device,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ hidden: ['joined', 'wallet'] }),
    });
    expect(r.status).toBe(200);
    expect((await call(support, 'admin/buyers/preferences')).json).toEqual({
      hidden: ['joined', 'wallet'],
    });
    expect((await call(admin, 'admin/buyers/preferences')).json).toEqual({
      hidden: [],
    });
  });
});
