import { beforeAll, afterAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { StaffAdminService } from '../src/staff-admin/staff-admin-service';
import { StaffSetupService } from '../src/staff-admin/staff-setup-service';
import { LotsAdminService } from '../src/lots/lots-admin-service';
import { BatchService } from '../src/batches/batch-service';
import { LocationService } from '../src/lot-setup/location-service';
import { VisitService } from '../src/pickup/visit-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { profileSchema } from '@auction-ng/shared';

// Staff and roles part 4 (2026-12-12): one person can work at several hubs,
// and a hub-limited person sees only lots, batches, bins and pickups there.
// Admins, and staff with no hubs set, see every hub.
let ledger: LedgerService, auth: AuthService, staffAdmin: StaffAdminService;
let lots: LotsAdminService, batches: BatchService, locations: LocationService;
let visits: VisitService, setup: StaffSetupService;
const fixture = {
  a: '',
  b: '',
  lotA: '',
  lotB: '',
  batchA: '',
  batchB: '',
  visitA: '',
  visitB: '',
};
const unique = () => randomBytes(4).toString('hex');
// Eight letters A-Z, so two test hubs never share a code by chance.
const code = () =>
  Array.from(randomBytes(8), (b) => String.fromCharCode(65 + (b % 26))).join(
    '',
  );
const PERMISSIONS = [
  'inventory.read',
  'inventory.write',
  'batches.read',
  'setup.read',
  'setup.manage',
  'pickup.manage',
  'staff.manage',
];

beforeAll(async () => {
  const url = process.env.STAFF_HUBS_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated staff hubs database required');
  ledger = new LedgerService(url);
  auth = new AuthService({ databaseUrl: url });
  staffAdmin = new StaffAdminService(ledger, auth, {
    fenceEligibility: async () => {},
  });
  lots = new LotsAdminService(ledger);
  batches = new BatchService(staffAdmin);
  locations = new LocationService(staffAdmin);
  visits = new VisitService(ledger);
  setup = new StaffSetupService(staffAdmin);
  const db = ledger.db;
  const hub = (name: string) =>
    db.location.create({
      data: {
        code: code(),
        name: `${name} ${unique()}`,
        address: 'Synthetic address',
        hours: {},
        capacityPerSlot: 20,
      },
    });
  const [a, b] = [await hub('Ikeja hub'), await hub('Lekki hub')];
  fixture.a = a.id;
  fixture.b = b.id;
  const category = await db.category.create({
    data: { name: `Phones ${unique()}`, slug: randomUUID() },
  });
  const supplier = await db.supplier.create({
    data: { name: `Supplier ${unique()}`, type: 'retailer' },
  });
  const batch = (locationId: string) =>
    db.batch.create({
      data: {
        name: 'Synthetic batch',
        supplierId: supplier.id,
        locationId,
        boughtOn: new Date(),
        receivedOn: new Date(),
        status: 'received',
        itemsExpected: 10,
        costSupplierKobo: 100_000n,
      },
    });
  fixture.batchA = (await batch(a.id)).id;
  fixture.batchB = (await batch(b.id)).id;
  const admin = await person('admin');
  const lot = (locationId: string) =>
    db.lot.create({
      data: {
        title: `Synthetic lot ${unique()}`,
        description: 'Synthetic',
        condition: 'new',
        retailPriceKobo: 1_000_000n,
        startPriceKobo: 100_000n,
        status: 'draft',
        startAt: new Date(),
        endAt: new Date(Date.now() + 86_400_000),
        categoryId: category.id,
        locationId,
        createdById: admin.user.id,
      },
    });
  fixture.lotA = (await lot(a.id)).id;
  fixture.lotB = (await lot(b.id)).id;
  const buyer = await person('buyer');
  const visit = (locationId: string) =>
    db.pickupVisit.create({ data: { userId: buyer.user.id, locationId } });
  fixture.visitA = (await visit(a.id)).id;
  fixture.visitB = (await visit(b.id)).id;
});
afterAll(async () => {
  await ledger?.close();
  await auth?.close();
});

async function person(role: string, hubs?: string[]) {
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic ' + role,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      ...(role === 'buyer'
        ? {}
        : {
            staffCredential: {
              create: { passwordHash: 'synthetic-not-a-login-hash' },
            },
          }),
    },
  });
  if (role === 'manager') {
    const r = await ledger.db.staffRole.create({
      data: {
        name: 'Hub desk ' + unique(),
        key: 'hub-desk-' + unique(),
        permissions: PERMISSIONS,
      },
    });
    await ledger.db.staffMembership.create({
      data: { userId: user.id, roleId: r.id },
    });
  }
  if (hubs?.length)
    await ledger.db.locationStaff.createMany({
      data: hubs.map((locationId) => ({ locationId, userId: user.id })),
    });
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      staffMfa: role !== 'buyer',
      staffAuthenticated: role !== 'buyer',
      staffLastActiveAt: new Date(),
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      accessHash: hashPii(randomUUID(), 'access'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const who: AuthIdentity = {
    sessionId: session.id,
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
  return { user, who, session };
}
const command = () => ({
  idempotencyKey: randomUUID(),
  reason: 'Synthetic hub change',
});
const lotIds = async (actorId: string) =>
  (await lots.list(actorId, { tab: 'all', limit: 50 })).items.map((l) => l.id);

it('limits lots to the person’s hubs; admins and staff with no hubs see all', async () => {
  const limited = await person('manager', [fixture.a]);
  const open = await person('manager');
  const admin = await person('admin');
  const mine = await lotIds(limited.user.id);
  expect(mine).toContain(fixture.lotA);
  expect(mine).not.toContain(fixture.lotB);
  // Asking for the other hub by filter still shows nothing from it.
  const filtered = await lots.list(limited.user.id, {
    tab: 'all',
    locationIds: fixture.b,
  });
  expect(filtered.items).toHaveLength(0);
  expect(filtered.total).toBe(0);
  await expect(lots.view(limited.user.id, fixture.lotB)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    lots.editor(limited.user.id, fixture.lotB),
  ).rejects.toMatchObject({ status: 404 });
  await expect(lots.view(limited.user.id, fixture.lotA)).resolves.toBeTruthy();
  for (const p of [open, admin]) {
    const all = await lotIds(p.user.id);
    expect(all).toEqual(expect.arrayContaining([fixture.lotA, fixture.lotB]));
  }
  // Labels skip lots at other hubs.
  const labels = await lots.labels(limited.user.id, {
    ids: [fixture.lotA, fixture.lotB],
  });
  expect(labels.items).toHaveLength(1);
});

it('limits batches, pickup centres and bins', async () => {
  const limited = await person('manager', [fixture.a]);
  const ids = (await batches.list(limited.who, { tab: 'all' })).items.map(
    (b) => b.id,
  );
  expect(ids).toContain(fixture.batchA);
  expect(ids).not.toContain(fixture.batchB);
  await expect(
    batches.detail(limited.who, fixture.batchB),
  ).rejects.toMatchObject({ status: 404 });
  const centres = (await locations.list(limited.who)).items.map((l) => l.id);
  expect(centres).toEqual([fixture.a]);
  await expect(locations.detail(limited.who, fixture.b)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    locations.bins(limited.who, fixture.b, {}),
  ).rejects.toMatchObject({ status: 404 });
  // Hub-wide setup needs all-hub access.
  const b = await ledger.db.location.findUniqueOrThrow({
    where: { id: fixture.b },
  });
  await expect(
    setup.archive(limited.who, {
      ...command(),
      kind: 'location',
      id: b.id,
      expectedUpdatedAt: b.updatedAt.toISOString(),
      operation: 'archive',
    }),
  ).rejects.toMatchObject({ status: 403 });
});

it('limits the pickup desk queue and visits', async () => {
  const limited = await person('manager', [fixture.a]);
  const queue = (await visits.queue(limited.user.id, 50)).items.map(
    (v) => v.id,
  );
  expect(queue).toContain(fixture.visitA);
  expect(queue).not.toContain(fixture.visitB);
  await expect(
    visits.items(limited.user.id, fixture.visitB, 20),
  ).rejects.toMatchObject({ status: 404 });
  const admin = await person('admin');
  const all = (await visits.queue(admin.user.id, 50)).items.map((v) => v.id);
  expect(all).toEqual(expect.arrayContaining([fixture.visitA, fixture.visitB]));
});

it('an admin sets hubs; the person is signed out and the change is audited', async () => {
  const admin = await person('admin');
  const target = await person('manager');
  const input = {
    ...command(),
    id: target.user.id,
    locationIds: [fixture.b, fixture.a],
  };
  const saved = await staffAdmin.memberHubs(admin.who, input);
  expect(saved.message).toMatch(/signed out/);
  // An exact retry returns the original result without changing anything.
  await expect(staffAdmin.memberHubs(admin.who, input)).resolves.toEqual(saved);
  const rows = await ledger.db.locationStaff.findMany({
    where: { userId: target.user.id },
  });
  expect(rows.map((r) => r.locationId).sort()).toEqual(
    [fixture.a, fixture.b].sort(),
  );
  expect(
    await ledger.db.authSession.count({
      where: { userId: target.user.id, revokedAt: null },
    }),
  ).toBe(0);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: target.user.id, action: 'staff.staff_member_hubs' },
    }),
  ).toBe(1);
  const page = await staffAdmin.member(admin.who, target.user.id);
  expect(page.hubs.map((h) => h.id).sort()).toEqual(
    [fixture.a, fixture.b].sort(),
  );
  // Back to every hub.
  await staffAdmin.memberHubs(admin.who, {
    ...command(),
    id: target.user.id,
    locationIds: [],
  });
  expect((await staffAdmin.member(admin.who, target.user.id)).hubs).toEqual([]);
  // Admins always work across all hubs.
  const other = await person('admin');
  await expect(
    staffAdmin.memberHubs(admin.who, {
      ...command(),
      id: other.user.id,
      locationIds: [fixture.a],
    }),
  ).rejects.toMatchObject({ status: 409 });
});

it('a hub-limited manager gives only their own hubs and never every hub', async () => {
  const lead = await person('manager', [fixture.a]);
  const target = await person('manager', [fixture.a]);
  await expect(
    staffAdmin.memberHubs(lead.who, {
      ...command(),
      id: target.user.id,
      locationIds: [fixture.b],
    }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    staffAdmin.memberHubs(lead.who, {
      ...command(),
      id: target.user.id,
      locationIds: [],
    }),
  ).rejects.toMatchObject({ status: 403 });
  const options = await staffAdmin.hubOptions(lead.who);
  expect(options.canGiveAllHubs).toBe(false);
  expect(options.items.map((h) => h.id)).toEqual([fixture.a]);
});

it('invites with hubs, and a hub with staff can’t be deleted for good', async () => {
  const admin = await person('admin');
  const role = await ledger.db.staffRole.findUniqueOrThrow({
    where: { key: 'manager' },
  });
  const invited = await staffAdmin.invite(admin.who, {
    ...command(),
    name: 'Halima Bello',
    email: randomUUID() + '@example.test',
    roleId: role.id,
    locationIds: [fixture.a],
  });
  expect(
    (
      await ledger.db.locationStaff.findMany({ where: { userId: invited.id } })
    ).map((r) => r.locationId),
  ).toEqual([fixture.a]);
  // An archived hub that still has staff refuses permanent deletion.
  const spare = await ledger.db.location.create({
    data: {
      code: code(),
      name: `Spare hub ${unique()}`,
      address: 'Synthetic address',
      hours: {},
      capacityPerSlot: 5,
      archivedAt: new Date(),
    },
  });
  await ledger.db.locationStaff.create({
    data: { locationId: spare.id, userId: invited.id },
  });
  await expect(
    setup.archive(admin.who, {
      ...command(),
      kind: 'location',
      id: spare.id,
      expectedUpdatedAt: spare.updatedAt.toISOString(),
      operation: 'purge',
    }),
  ).rejects.toThrow(/Remove them first/);
});
