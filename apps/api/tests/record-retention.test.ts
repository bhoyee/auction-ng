import { beforeAll, afterAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { StaffAdminService } from '../src/staff-admin/staff-admin-service';
import { LotsAdminService } from '../src/lots/lots-admin-service';
import { TrashService } from '../src/lot-setup/trash-service';
import { RecordRetentionService } from '../src/records/retention-service';
import { purgeDeletedBatches } from '../src/batches/batch-deletion';
import { encryptPii, hashPii } from '../src/security/pii';
import { profileSchema } from '@auction-ng/shared';

// Deleted items (owner 2026-12-12): restorable for 30 or 60 days, then the
// nightly clean-up removes them for good. Records with history stay.
let ledger: LedgerService, auth: AuthService, staffAdmin: StaffAdminService;
let retention: RecordRetentionService;
let admin: AuthIdentity, manager: AuthIdentity;
let categoryId = '',
  locationId = '';
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const unique = () => randomBytes(4).toString('hex');
const letters = () =>
  Array.from(randomBytes(8), (b) => String.fromCharCode(65 + (b % 26))).join(
    '',
  );

beforeAll(async () => {
  const url = process.env.RECORD_RETENTION_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated record retention database required');
  ledger = new LedgerService(url);
  auth = new AuthService({ databaseUrl: url });
  staffAdmin = new StaffAdminService(ledger, auth, {
    fenceEligibility: async () => {},
  });
  retention = new RecordRetentionService(
    staffAdmin,
    new LotsAdminService(ledger),
    new TrashService(staffAdmin),
  );
  admin = await person('admin');
  manager = await person('manager');
  categoryId = (
    await ledger.db.category.create({
      data: { name: `Phones ${unique()}`, slug: randomUUID() },
    })
  ).id;
  locationId = (await hub()).id;
});
afterAll(async () => {
  await setDays(30);
  await ledger?.close();
  await auth?.close();
});

function hub(archivedAt?: Date) {
  return ledger.db.location.create({
    data: {
      code: letters(),
      name: `Hub ${unique()}`,
      address: 'Synthetic address',
      hours: {},
      capacityPerSlot: 20,
      archivedAt,
    },
  });
}
function lot(deletedAt: Date | null, extra: { supplierId?: string } = {}) {
  return ledger.db.lot.create({
    data: {
      title: `Synthetic lot ${unique()}`,
      description: 'Synthetic',
      condition: 'new',
      retailPriceKobo: 1_000_000n,
      startPriceKobo: 100_000n,
      status: 'draft',
      startAt: new Date(),
      endAt: new Date(Date.now() + DAY),
      categoryId,
      locationId,
      createdById: admin.user.id,
      deletedAt,
      ...(deletedAt && {
        deleteReason: 'Synthetic delete',
        deletedById: admin.user.id,
      }),
      ...extra,
    },
  });
}
const setDays = (days: 30 | 60) =>
  ledger.db.recordRetention.update({
    where: { id: 1 },
    data: { purgeAfterDays: days },
  });

async function person(role: string) {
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
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      staffMfa: true,
      staffAuthenticated: true,
      staffLastActiveAt: new Date(),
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
      role: user.role,
      status: 'active',
      email,
      emailVerified: true,
      phone: null,
      phoneVerified: false,
    }),
  } satisfies AuthIdentity;
}

it('removes items deleted 30 days ago and keeps newer ones and ones with history', async () => {
  await setDays(30);
  const old = await lot(ago(31));
  const recent = await lot(ago(29));
  const live = await lot(null);
  // A lot with a bid is a sale record: never removed.
  const bidOn = await lot(ago(40));
  const bidder = await person('buyer');
  await ledger.db.bid.create({
    data: {
      lotId: bidOn.id,
      userId: bidder.user.id,
      amountKobo: 100_000n,
      maxKobo: 100_000n,
      idempotencyKey: randomUUID(),
    },
  });
  // Lot setup: a supplier that lots came from stays; an unused brand,
  // category, bin and pickup centre go; a fresh brand stays.
  const supplier = await ledger.db.supplier.create({
    data: {
      name: `Supplier ${unique()}`,
      type: 'retailer',
      deletedAt: ago(31),
    },
  });
  await lot(null, { supplierId: supplier.id });
  const brand = await ledger.db.brand.create({
    data: { name: `Brand ${unique()}`, deletedAt: ago(31) },
  });
  const freshBrand = await ledger.db.brand.create({
    data: { name: `Brand ${unique()}`, deletedAt: ago(2) },
  });
  const category = await ledger.db.category.create({
    data: {
      name: `Old ${unique()}`,
      slug: randomUUID(),
      archivedAt: ago(31),
    },
  });
  const bin = await ledger.db.bin.create({
    data: { locationId, code: letters(), deletedAt: ago(31) },
  });
  const closedHub = await hub(ago(31));
  // Roles: an unused archived role goes; one someone still holds stays.
  const role = (name: string) =>
    ledger.db.staffRole.create({
      data: {
        name: name + ' ' + unique(),
        key: 'r-' + unique(),
        permissions: ['inventory.read'],
        archivedAt: ago(31),
      },
    });
  const unusedRole = await role('Old desk');
  const heldRole = await role('Held desk');
  const holder = await person('manager');
  await ledger.db.staffMembership.create({
    data: { userId: holder.user.id, roleId: heldRole.id },
  });

  const result = await retention.purgeExpired();
  expect(result.days).toBe(30);
  expect(result.removed).toBeGreaterThanOrEqual(6);
  const exists = {
    lot: (id: string) => ledger.db.lot.count({ where: { id } }),
    brand: (id: string) => ledger.db.brand.count({ where: { id } }),
  };
  expect(await exists.lot(old.id)).toBe(0);
  expect(await exists.lot(recent.id)).toBe(1);
  expect(await exists.lot(live.id)).toBe(1);
  expect(await exists.lot(bidOn.id)).toBe(1);
  expect(await ledger.db.supplier.count({ where: { id: supplier.id } })).toBe(
    1,
  );
  expect(await exists.brand(brand.id)).toBe(0);
  expect(await exists.brand(freshBrand.id)).toBe(1);
  expect(await ledger.db.category.count({ where: { id: category.id } })).toBe(
    0,
  );
  expect(await ledger.db.bin.count({ where: { id: bin.id } })).toBe(0);
  expect(await ledger.db.location.count({ where: { id: closedHub.id } })).toBe(
    0,
  );
  expect(
    await ledger.db.staffRole.count({ where: { id: unusedRole.id } }),
  ).toBe(0);
  expect(await ledger.db.staffRole.count({ where: { id: heldRole.id } })).toBe(
    1,
  );
  // Each removal is audited as the system, not a person.
  const audits = await ledger.db.auditLog.findMany({
    where: { entityId: { in: [old.id, brand.id, unusedRole.id] } },
  });
  expect(audits.map((a) => a.action).sort()).toEqual([
    'lot_setup.brand.purged',
    'lots.purged',
    'staff.record_purge',
  ]);
  expect(audits.every((a) => a.actorId === null)).toBe(true);
  // Running again (a retry, or two workers) removes nothing more.
  const again = await retention.purgeExpired();
  expect(again.removed).toBe(0);
  expect(await exists.lot(recent.id)).toBe(1);
});

it('waits 60 days when an admin chooses 60', async () => {
  const middle = await lot(ago(45));
  await setDays(60);
  try {
    expect((await retention.purgeExpired()).days).toBe(60);
    expect(await ledger.db.lot.count({ where: { id: middle.id } })).toBe(1);
    await setDays(30);
    await retention.purgeExpired();
    expect(await ledger.db.lot.count({ where: { id: middle.id } })).toBe(0);
  } finally {
    await setDays(30);
  }
});

it('never removes an item restored before its date', async () => {
  const restored = await lot(ago(31));
  await ledger.db.lot.update({
    where: { id: restored.id },
    data: { deletedAt: null },
  });
  await retention.purgeExpired();
  expect(await ledger.db.lot.count({ where: { id: restored.id } })).toBe(1);
});

it('inventory batches follow the same setting', async () => {
  const supplier = await ledger.db.supplier.create({
    data: { name: `Supplier ${unique()}`, type: 'retailer' },
  });
  const batch = await ledger.db.batch.create({
    data: {
      name: 'Synthetic batch',
      supplierId: supplier.id,
      locationId,
      boughtOn: new Date(),
      status: 'arriving',
      itemsExpected: 10,
      costSupplierKobo: 100_000n,
      deletedAt: ago(45),
      deletedById: admin.user.id,
      deleteReason: 'Synthetic delete',
    },
  });
  await setDays(60);
  try {
    await purgeDeletedBatches(ledger.db);
    expect(await ledger.db.batch.count({ where: { id: batch.id } })).toBe(1);
    await setDays(30);
    await purgeDeletedBatches(ledger.db);
    expect(await ledger.db.batch.count({ where: { id: batch.id } })).toBe(0);
  } finally {
    await setDays(30);
  }
});

it('only records.purge changes the days; saved with a reason, once per key', async () => {
  const before = await retention.read(manager);
  expect(before.days).toBe(30);
  const input = {
    days: 60 as const,
    expectedRevision: before.revision,
    reason: 'Owner wants longer to restore',
    idempotencyKey: randomUUID(),
  };
  await expect(retention.update(manager, input)).rejects.toThrow();
  try {
    const saved = await retention.update(admin, input);
    expect(saved).toMatchObject({ days: 60, revision: before.revision + 1 });
    await expect(retention.update(admin, input)).resolves.toEqual(saved);
    expect(
      await ledger.db.auditLog.count({
        where: { actorId: admin.user.id, action: 'records.retention_updated' },
      }),
    ).toBe(1);
    // A stale form and an unsupported number of days are refused.
    await expect(
      retention.update(admin, { ...input, idempotencyKey: randomUUID() }),
    ).rejects.toThrow('Reload');
    await expect(
      retention.update(admin, {
        ...input,
        days: 45,
        expectedRevision: saved.revision,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow();
  } finally {
    await setDays(30);
  }
});
