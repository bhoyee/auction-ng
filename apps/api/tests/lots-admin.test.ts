import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { createApi } from '../src/app';
import { encryptPii, hashPii } from '../src/security/pii';
import { LedgerService } from '../src/ledger/ledger-service';
import {
  LotsAdminService,
  supplierLabelConflicts,
} from '../src/lots/lots-admin-service';
import {
  lotBulkResultSchema,
  lotCsvCheckSchema,
  lotCsvHeaders,
  lotCsvImportSchema,
  lotDuplicateResultSchema,
  lotEditorSchema,
  lotListPageSchema,
  lotListSetupSchema,
  lotSavedViewSchema,
} from '@auction-ng/shared';
import { confirmStaffFixture } from './confirmed-staff';

// Lots inventory API (T15e): each role, tab counts, filters, delete/restore,
// edit locks, duplicate, bulk and CSV import.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
const roles = [
  'admin',
  'manager',
  'intake',
  'warehouse',
  'finance',
  'support',
] as const;
const people = {} as Record<(typeof roles)[number], Who>;
let categoryId = '';
let otherCategoryId = '';
let locationId = '';
let locationCode = '';
let binId = '';
let batchId = '';
let batchCode = '';
let namespace = '';
let buyerId = '';

beforeAll(async () => {
  const url = process.env.LOTS_ADMIN_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated lots database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  for (const role of roles) people[role] = await staff(role);
  const db = ledger.db;
  categoryId = (
    await db.category.create({
      data: { name: `Phones ${unique()}`, slug: randomUUID() },
    })
  ).id;
  otherCategoryId = (
    await db.category.create({
      data: { name: `Kitchen ${unique()}`, slug: randomUUID() },
    })
  ).id;
  await db.categoryField.create({
    data: {
      categoryId,
      name: 'Storage',
      key: 'storage',
      type: 'list',
      options: ['128GB', '256GB'],
      required: true,
      sortOrder: 0,
    },
  });
  await db.category.update({
    where: { id: categoryId },
    data: { fieldsInherited: false },
  });
  locationCode = randomBytes(3)
    .toString('hex')
    .replace(/[^a-z]/g, 'q')
    .slice(0, 3)
    .toUpperCase()
    .padEnd(3, 'Q');
  const location = await db.location.create({
    data: {
      code: locationCode,
      name: `Ikeja hub ${unique()}`,
      address: 'Synthetic',
      hours: {},
      capacityPerSlot: 20,
    },
  });
  locationId = location.id;
  const supplier = await db.supplier.create({
    data: { name: `Supplier ${unique()}`, type: 'retailer' },
  });
  batchId = (
    await db.batch.create({
      data: {
        name: 'Test batch',
        supplierId: supplier.id,
        locationId,
        boughtOn: new Date(),
        receivedOn: new Date(),
        status: 'received',
        itemsExpected: 1000,
        costSupplierKobo: 1_000_000n,
      },
    })
  ).id;
  batchCode = (await db.batch.findUniqueOrThrow({ where: { id: batchId } }))
    .code;
  binId = (await db.bin.create({ data: { locationId, code: 'S-01' } })).id;
  namespace = `test:lots:${randomUUID()}:`;
  await db.$executeRaw`INSERT INTO bid_engine_runtime(namespace, redis_run_id) VALUES (${namespace}, 'test')`;
  buyerId = (await person('buyer')).userId;
});
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

function unique() {
  return randomUUID().slice(0, 8);
}
async function person(role: string) {
  const email = `${randomUUID()}@example.test`;
  const user = await ledger.db.user.create({
    data: {
      name: `Chinedu Okafor ${role}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      ...(role === 'buyer'
        ? {}
        : {
            staffCredential: {
              create: { passwordHash: 'synthetic-not-a-login' },
            },
          }),
    },
  });
  return { userId: user.id };
}
async function staff(role: string): Promise<Who> {
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const { userId } = await person(role);
  await ledger.db.authSession.create({
    data: {
      userId,
      client: 'web',
      staffAuthenticated: true,
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 3600000),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  await confirmStaffFixture(ledger.db, userId);
  return { token, device, userId };
}
async function call(who: Who, path: string, method = 'GET', body?: unknown) {
  const response = await fetch(`${base}/admin/inventory/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    json: (await response.json().catch(() => ({}))) as Record<string, unknown>,
  };
}
async function ok<T>(
  shape: { parse(value: unknown): T },
  who: Who,
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const r = await call(who, path, method, body);
  if (r.status !== 200)
    throw new Error(
      `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`,
    );
  // Parsing with the shared schema also checks the API's response shape.
  return shape.parse(r.json);
}
const anything = { parse: (value: unknown) => value };
const form = (extra: Record<string, unknown> = {}) => ({
  title: `Tecno Camon 30 ${unique()}`,
  description: 'Returned unused. Powers on.',
  condition: 'open_box',
  categoryId,
  locationId,
  binId: null,
  brandId: null,
  supplierId: null,
  batchId,
  startPriceKobo: 500_000,
  retailPriceKobo: 21_500_000,
  runTimeMinutes: 1440,
  details: { storage: '256GB' },
  included: ['Phone', 'Charger'],
  defects: ['Box dented'],
  ...extra,
});
async function create(who: Who, extra: Record<string, unknown> = {}) {
  return ok(lotEditorSchema, who, 'lots', 'POST', {
    lot: form(extra),
    expectedUpdatedAt: null,
    idempotencyKey: randomUUID(),
  });
}
/** A lot in any stage, straight in the database. */
async function seed(
  stage: 'draft' | 'scheduled' | 'live' | 'ending' | 'sold' | 'unsold',
  extra: Record<string, unknown> = {},
) {
  const now = Date.now();
  const status = {
    draft: 'draft',
    scheduled: 'scheduled',
    live: 'open',
    ending: 'open',
    sold: 'closed',
    unsold: 'closed',
  }[stage];
  const startAt = new Date(
    stage === 'scheduled' ? now + 86_400_000 : now - 3_600_000,
  );
  const endAt = new Date(
    stage === 'ending'
      ? now + 3_600_000
      : stage === 'live'
        ? now + 3 * 86_400_000
        : stage === 'sold' || stage === 'unsold'
          ? now - 60_000
          : startAt.getTime() + 86_400_000,
  );
  const lot = await ledger.db.lot.create({
    data: {
      title: `Seed ${stage} ${unique()}`,
      description: 'Synthetic',
      condition: 'new',
      retailPriceKobo: 1_000_000n,
      startPriceKobo: 100_000n,
      status,
      startAt,
      endAt,
      categoryId,
      locationId,
      createdById: people.intake.userId,
      ...extra,
    },
  });
  if (stage === 'sold' || stage === 'unsold') {
    await ledger.db
      .$executeRaw`INSERT INTO lot_settlements(lot_id, namespace, winner_id, group_id, hammer_kobo, fee_version, stream_id, barrier_id, end_at, closed_at, snapshot, status)
      VALUES (${lot.id}::uuid, ${namespace}, ${stage === 'sold' ? buyerId : null}::uuid, ${stage === 'sold' ? randomUUID() : null}::uuid, ${stage === 'sold' ? 300_000n : null}::bigint,
        (SELECT version FROM auction_fee_policies ORDER BY version LIMIT 1), '0-0', '0-0', ${endAt}, ${new Date(endAt.getTime() + 1000)}, '{}'::jsonb, ${stage === 'sold' ? 'frozen' : 'unsold'})`;
  }
  return lot;
}
async function bid(lotId: string) {
  await ledger.db.bid.create({
    data: {
      lotId,
      userId: buyerId,
      amountKobo: 200_000n,
      maxKobo: 200_000n,
      idempotencyKey: randomUUID(),
    },
  });
}

describe('permissions', () => {
  it('lets only inventory roles read and create lots', async () => {
    for (const role of roles) {
      const list = await call(people[role], 'lots');
      expect(list.status, role).toBe(
        ['admin', 'manager', 'intake'].includes(role) ? 200 : 403,
      );
      const created = await call(people[role], 'lots', 'POST', {
        lot: form(),
        expectedUpdatedAt: null,
        idempotencyKey: randomUUID(),
      });
      expect(created.status, role).toBe(
        ['admin', 'manager', 'intake'].includes(role) ? 200 : 403,
      );
    }
  });

  it('archives with records.archive and restores with admin only', async () => {
    const draft = await seed('draft');
    const archive = (who: Who) =>
      call(who, `lots/${draft.id}/archive`, 'POST', {
        expectedUpdatedAt: draft.updatedAt.toISOString(),
      });
    expect((await archive(people.intake)).status).toBe(403);
    expect((await archive(people.manager)).status).toBe(200);
    const doomed = await seed('draft');
    await ok(anything, people.manager, `lots/${doomed.id}/delete`, 'POST', {
      reason: 'Duplicate of another lot',
      freeBin: true,
      expectedUpdatedAt: doomed.updatedAt.toISOString(),
    });
    const deleted = await ledger.db.lot.findUniqueOrThrow({
      where: { id: doomed.id },
    });
    expect(
      (
        await call(people.manager, `lots/${doomed.id}/restore`, 'POST', {
          expectedUpdatedAt: deleted.updatedAt.toISOString(),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(people.admin, `lots/${doomed.id}/restore`, 'POST', {
          expectedUpdatedAt: deleted.updatedAt.toISOString(),
        })
      ).status,
    ).toBe(200);
    expect(
      await ledger.db.auditLog.count({
        where: {
          entityId: doomed.id,
          action: { in: ['lots.deleted', 'lots.restored'] },
        },
      }),
    ).toBe(2);
  });

  it('only shows the Deleted tab to admins', async () => {
    expect((await call(people.manager, 'lots?tab=deleted')).status).toBe(403);
    expect((await call(people.admin, 'lots?tab=deleted')).status).toBe(200);
  });
});

describe('list', () => {
  it('counts every tab and combines filters', async () => {
    const tag = unique();
    const made = {
      draft: await seed('draft', { title: `Tab ${tag} draft` }),
      scheduled: await seed('scheduled', { title: `Tab ${tag} scheduled` }),
      live: await seed('live', { title: `Tab ${tag} live` }),
      ending: await seed('ending', { title: `Tab ${tag} ending` }),
      sold: await seed('sold', { title: `Tab ${tag} sold` }),
      unsold: await seed('unsold', { title: `Tab ${tag} unsold` }),
      archived: await seed('draft', {
        title: `Tab ${tag} archived`,
        archivedAt: new Date(),
      }),
      other: await seed('draft', {
        title: `Tab ${tag} kitchen`,
        categoryId: otherCategoryId,
        condition: 'damaged',
      }),
    };
    const page = await ok(
      lotListPageSchema,
      people.admin,
      `lots?search=${encodeURIComponent(`Tab ${tag}`)}`,
    );
    expect(page.counts).toMatchObject({
      all: 7,
      drafts: 2,
      scheduled: 1,
      live: 2,
      ending: 1,
      sold: 1,
      unsold: 1,
      archived: 1,
      deleted: 0,
    });
    expect(page.items).toHaveLength(7);
    // Live lots first, soonest ending first.
    expect(page.items[0]?.id).toBe(made.ending.id);
    const filtered = await ok(
      lotListPageSchema,
      people.admin,
      `lots?search=${encodeURIComponent(`Tab ${tag}`)}&categoryIds=${otherCategoryId}&conditions=damaged`,
    );
    expect(filtered.items.map((r: { id: string }) => r.id)).toEqual([
      made.other.id,
    ]);
    const none = await ok(
      lotListPageSchema,
      people.admin,
      `lots?search=${encodeURIComponent(`Tab ${tag}`)}&categoryIds=${otherCategoryId}&conditions=new`,
    );
    expect(none.items).toEqual([]);
    const sold = await ok(
      lotListPageSchema,
      people.admin,
      `lots?tab=sold&search=${encodeURIComponent(`Tab ${tag}`)}`,
    );
    expect(sold.items[0]).toMatchObject({
      stage: 'sold',
      currentPriceKobo: 300_000,
      winnerName: expect.stringMatching(/^Chinedu O\./),
    });
    expect(typeof page.summary.inStock).toBe('number');
  });

  it('pages 50 at a time with a cursor', async () => {
    const tag = unique();
    for (let i = 0; i < 55; i += 1)
      await seed('draft', { title: `Page ${tag} ${i}` });
    const first = await ok(
      lotListPageSchema,
      people.admin,
      `lots?tab=drafts&sort=newest&search=${encodeURIComponent(`Page ${tag}`)}`,
    );
    expect(first.items).toHaveLength(50);
    expect(first.total).toBe(55);
    const second = await ok(
      lotListPageSchema,
      people.admin,
      `lots?tab=drafts&sort=newest&search=${encodeURIComponent(`Page ${tag}`)}&cursor=${first.nextCursor}`,
    );
    expect(second.items).toHaveLength(5);
    expect(
      new Set(
        [...first.items, ...second.items].map((r: { id: string }) => r.id),
      ).size,
    ).toBe(55);
  });
});

describe('create, edit and locks', () => {
  it('creates a draft with the person who added it and saves views', async () => {
    const editor = await create(people.intake);
    expect(editor).toMatchObject({
      stage: 'draft',
      lot: { included: ['Phone', 'Charger'], defects: ['Box dented'] },
    });
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: editor.id } }))
        .createdById,
    ).toBe(people.intake.userId);
    const view = await ok(lotSavedViewSchema, people.intake, 'views', 'POST', {
      name: `Needs photos ${unique()}`,
      query: { tab: 'drafts' },
    });
    expect(
      (await ok(lotListSetupSchema, people.intake, 'setup')).views.map(
        (v: { id: string }) => v.id,
      ),
    ).toContain(view.id);
  });

  it('replays an autosave retry instead of creating a second draft', async () => {
    const key = randomUUID();
    const body = { lot: form(), expectedUpdatedAt: null, idempotencyKey: key };
    const a = await ok(lotEditorSchema, people.intake, 'lots', 'POST', body);
    const b = await ok(lotEditorSchema, people.intake, 'lots', 'POST', body);
    expect(b.id).toBe(a.id);
  });

  it('locks price and run time once live and tells bidders about other changes', async () => {
    const live = await seed('live');
    await bid(live.id);
    const editor = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${live.id}/editor`,
    );
    expect(editor.locks).toMatchObject({
      priceLocked: true,
      runTimeLocked: true,
      editable: true,
    });
    const priceChange = await call(people.manager, `lots/${live.id}`, 'PATCH', {
      lot: { ...editor.lot, startPriceKobo: 1 },
      expectedUpdatedAt: editor.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(priceChange.status).toBe(409);
    expect(priceChange.json).toMatchObject({ field: 'startPriceKobo' });
    await ok(anything, people.manager, `lots/${live.id}`, 'PATCH', {
      lot: {
        ...editor.lot,
        description: 'Updated description with the box photo.',
      },
      expectedUpdatedAt: editor.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(
      await ledger.db.lotBidderMessage.count({ where: { lotId: live.id } }),
    ).toBe(1);
  });

  it('refuses a stale edit', async () => {
    const editor = await create(people.manager);
    const stale = await call(people.manager, `lots/${editor.id}`, 'PATCH', {
      lot: { ...editor.lot, title: 'Changed' },
      expectedUpdatedAt: new Date(0).toISOString(),
      idempotencyKey: randomUUID(),
    });
    expect(stale.status).toBe(409);
  });

  it('sets an optional Buy now price on create and edit for staff who manage auctions', async () => {
    // Empty means auction only.
    const plain = await create(people.manager);
    expect(plain.lot.fixedPriceKobo).toBeNull();
    const priced = await create(people.manager, { fixedPriceKobo: 1_500_000 });
    expect(priced.lot.fixedPriceKobo).toBe(1_500_000);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: priced.id } }))
        .fixedPriceKobo,
    ).toBe(1_500_000n);
    // Changing and removing it.
    const changed = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${priced.id}`,
      'PATCH',
      {
        lot: { ...priced.lot, fixedPriceKobo: 1_200_000 },
        expectedUpdatedAt: priced.updatedAt,
        idempotencyKey: randomUUID(),
      },
    );
    expect(changed.lot.fixedPriceKobo).toBe(1_200_000);
    const removed = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${priced.id}`,
      'PATCH',
      {
        lot: { ...changed.lot, fixedPriceKobo: null },
        expectedUpdatedAt: changed.updatedAt,
        idempotencyKey: randomUUID(),
      },
    );
    expect(removed.lot.fixedPriceKobo).toBeNull();
    // Buyers see it once the lot is public.
    await ledger.db.lot.update({
      where: { id: plain.id },
      data: {
        fixedPriceKobo: 900_000n,
        status: 'scheduled',
        startAt: new Date(Date.now() + 86_400_000),
        endAt: new Date(Date.now() + 2 * 86_400_000),
      },
    });
    const { CatalogueService } =
      await import('../src/catalogue/catalogue-service');
    const catalogue = new CatalogueService(
      process.env.LOTS_ADMIN_TEST_DATABASE_URL,
    );
    try {
      expect((await catalogue.detail(plain.id)).fixedPriceKobo).toBe(900_000);
    } finally {
      await catalogue.onModuleDestroy();
    }
  });

  it('refuses a Buy now price from intake staff and while prices are locked', async () => {
    const denied = await call(people.intake, 'lots', 'POST', {
      lot: form({ fixedPriceKobo: 1_000_000 }),
      expectedUpdatedAt: null,
      idempotencyKey: randomUUID(),
    });
    expect(denied.status).toBe(409);
    expect(denied.json).toMatchObject({ field: 'fixedPriceKobo' });
    // Intake can still edit a lot that already has one, leaving it as is.
    const priced = await create(people.manager, { fixedPriceKobo: 1_000_000 });
    await ok(lotEditorSchema, people.intake, `lots/${priced.id}`, 'PATCH', {
      lot: { ...priced.lot, title: 'Tecno Camon 30, boxed' },
      expectedUpdatedAt: priced.updatedAt,
      idempotencyKey: randomUUID(),
    });
    const live = await seed('live');
    const editor = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${live.id}/editor`,
    );
    const locked = await call(people.manager, `lots/${live.id}`, 'PATCH', {
      lot: { ...editor.lot, fixedPriceKobo: 2_000_000 },
      expectedUpdatedAt: editor.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(locked.status).toBe(409);
    expect(locked.json).toMatchObject({ field: 'fixedPriceKobo' });
  });
});

describe('supplier label (staff only, 2026-11-28)', () => {
  const label = () => `SUP-${unique()}`.toUpperCase().slice(0, 40);
  // Their own account, so these saves don't use up the shared rate limit.
  let manager: Who;
  beforeAll(async () => {
    manager = await staff('manager');
  });
  it('saves, changes and clears a supplier label and finds the lot by it', async () => {
    const code = label();
    const editor = await create(manager, { supplierLabel: ` ${code} ` });
    expect(editor.lot.supplierLabel).toBe(code);
    const page = await ok(
      lotListPageSchema,
      manager,
      `lots?search=${encodeURIComponent(code.toLowerCase())}`,
    );
    expect(page.items.map((r: { id: string }) => r.id)).toEqual([editor.id]);
    expect(page.items[0]?.supplierLabel).toBe(code);
    const cleared = await ok(
      lotEditorSchema,
      manager,
      `lots/${editor.id}`,
      'PATCH',
      {
        lot: { ...editor.lot, supplierLabel: '' },
        expectedUpdatedAt: editor.updatedAt,
        idempotencyKey: randomUUID(),
      },
    );
    expect(cleared.lot.supplierLabel).toBeNull();
    const bad = await call(manager, 'lots', 'POST', {
      lot: form({ supplierLabel: 'ABC<script>' }),
      expectedUpdatedAt: null,
      idempotencyKey: randomUUID(),
    });
    // A plain field error the form shows next to the field, not a 500.
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({
      code: 'FIELD_ERROR',
      field: 'supplierLabel',
      message: 'Use letters, numbers, spaces, dashes, dots or slashes.',
    });
    const noTitle = await call(manager, 'lots', 'POST', {
      lot: form({ title: '' }),
      expectedUpdatedAt: null,
      idempotencyKey: randomUUID(),
    });
    expect(noTitle.status).toBe(400);
    expect(noTitle.json).toMatchObject({ field: 'title' });
    const badDelete = await call(manager, `lots/${editor.id}/delete`, 'POST', {
      reason: 'x',
    });
    expect(badDelete.status).toBe(400);
  });

  it('refuses a second active lot with the same label from the same supplier', async () => {
    const code = label();
    const first = await create(manager, { supplierLabel: code });
    const clash = await call(manager, 'lots', 'POST', {
      lot: form({ supplierLabel: code.toLowerCase() }),
      expectedUpdatedAt: null,
      idempotencyKey: randomUUID(),
    });
    expect(clash.status).toBe(409);
    expect(clash.json).toMatchObject({ field: 'supplierLabel' });
    expect(JSON.stringify(clash.json)).toContain(first.lotNumber);
    // Editing another lot onto the same label is refused too.
    const other = await create(manager);
    const edit = await call(manager, `lots/${other.id}`, 'PATCH', {
      lot: { ...other.lot, supplierLabel: code },
      expectedUpdatedAt: other.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(edit.status).toBe(409);
    // Two racing saves: the database index lets only one through.
    const racing = label();
    const results = await Promise.all(
      [0, 1].map(() =>
        call(manager, 'lots', 'POST', {
          lot: form({ supplierLabel: racing }),
          expectedUpdatedAt: null,
          idempotencyKey: randomUUID(),
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('refuses a code used on any other item, whatever its supplier or stage, but frees it once that item is deleted', async () => {
    // One code, one item (owner decision 2026-12-01). Called on the service
    // with its own staff account, so the shared HTTP rate limit isn't used.
    const service = new LotsAdminService(ledger);
    const own = await staff('manager');
    const save = (lot: Record<string, unknown>) =>
      service.save(own.userId, null, {
        lot: form(lot),
        expectedUpdatedAt: null,
        idempotencyKey: randomUUID(),
      });
    const { supplierId } = await ledger.db.batch.findUniqueOrThrow({
      where: { id: batchId },
    });
    const endedCode = label();
    const ended = await seed('unsold', {
      supplierLabel: endedCode,
      supplierId,
    });
    await expect(save({ supplierLabel: endedCode })).rejects.toThrow(
      ended.lotNumber,
    );
    // Another supplier may not reuse it either.
    const supplier = await ledger.db.supplier.create({
      data: { name: `Other supplier ${unique()}`, type: 'retailer' },
    });
    const otherBatch = await ledger.db.batch.create({
      data: {
        name: 'Other batch',
        supplierId: supplier.id,
        locationId,
        boughtOn: new Date(),
        receivedOn: new Date(),
        status: 'received',
        itemsExpected: 10,
        costSupplierKobo: 100_000n,
      },
    });
    await expect(
      save({ supplierLabel: endedCode, batchId: otherBatch.id }),
    ).rejects.toMatchObject({ status: 409 });
    // A deleted item no longer holds its code; restoring it then clashes.
    const code = label();
    const deleted = await seed('draft', {
      supplierLabel: code,
      supplierId,
      deletedAt: new Date(),
      deleteReason: 'Test',
      deletedById: people.admin.userId,
    });
    const fresh = await save({ supplierLabel: code });
    expect(fresh.lot.supplierLabel).toBe(code);
    await expect(
      service.restore(people.admin.userId, deleted.id, {
        expectedUpdatedAt: deleted.updatedAt.toISOString(),
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('shows staff which items already use a code as they leave the field, ignoring the lot itself and its relists', async () => {
    const service = new LotsAdminService(ledger);
    const own = await staff('intake');
    const code = label();
    const { supplierId } = await ledger.db.batch.findUniqueOrThrow({
      where: { id: batchId },
    });
    const original = await seed('unsold', { supplierLabel: code, supplierId });
    const check = await service.supplierLabelCheck(own.userId, {
      label: code.toLowerCase(),
    });
    expect(check.conflicts.map((c) => c.lotNumber)).toEqual([
      original.lotNumber,
    ]);
    expect(check.conflicts[0]?.stage).toBe('unsold');
    // Its own lot is not a conflict.
    const self = await service.supplierLabelCheck(own.userId, {
      label: code,
      lotId: original.id,
    });
    expect(self.conflicts).toEqual([]);
    // A relist of the same item carries the same sticker.
    const relisted = await seed('draft', { supplierLabel: code, supplierId });
    await ledger.db.unsoldRelist.create({
      data: {
        lotId: original.id,
        relistLotId: relisted.id,
        actorId: people.admin.userId,
      },
    });
    expect(await supplierLabelConflicts(ledger.db, code, relisted.id)).toEqual(
      [],
    );
    expect((await supplierLabelConflicts(ledger.db, code, null)).length).toBe(
      2,
    );
  });

  it('never copies the label when duplicating, never tells buyers and never shows it publicly', async () => {
    const code = label();
    const live = await seed('live', { supplierLabel: null });
    const editor = await ok(lotEditorSchema, manager, `lots/${live.id}/editor`);
    await ok(anything, manager, `lots/${live.id}`, 'PATCH', {
      lot: { ...editor.lot, supplierLabel: code },
      expectedUpdatedAt: editor.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(
      await ledger.db.lotBidderMessage.count({ where: { lotId: live.id } }),
    ).toBe(0);
    const labelled = await create(manager, { supplierLabel: label() });
    const { id } = await ok(
      lotDuplicateResultSchema,
      manager,
      `lots/${labelled.id}/duplicate`,
      'POST',
      { idempotencyKey: randomUUID() },
    );
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id } })).supplierLabel,
    ).toBeNull();
    const { CatalogueService } =
      await import('../src/catalogue/catalogue-service');
    const catalogue = new CatalogueService(
      process.env.LOTS_ADMIN_TEST_DATABASE_URL,
    );
    try {
      const publicLot = await catalogue.detail(live.id);
      expect(JSON.stringify(publicLot)).not.toContain(code);
    } finally {
      await catalogue.onModuleDestroy();
    }
  });
});

describe('delete permanently (2026-11-29)', () => {
  // Its own admin account, so these calls don't use up the shared rate limit.
  let admin: Who;
  beforeAll(async () => {
    admin = await staff('admin');
  });
  const deleted = (extra: Record<string, unknown> = {}) =>
    seed('draft', {
      deletedAt: new Date(),
      deleteReason: 'Entered by mistake',
      deletedById: people.admin.userId,
      ...extra,
    });
  it('removes a deleted lot without sale records, its leftovers, and keeps one audit note', async () => {
    const lot = await deleted();
    await ledger.db.lotImage.create({
      data: { lotId: lot.id, url: 'https://example.test/x.webp', sortOrder: 0 },
    });
    await ledger.db.watchlist.create({
      data: { lotId: lot.id, userId: buyerId },
    });
    // Without the typed confirmation nothing is removed.
    await expect(
      new LotsAdminService(ledger).purge(admin.userId, lot.id, {
        expectedUpdatedAt: lot.updatedAt.toISOString(),
      }),
    ).rejects.toThrow();
    const done = await call(admin, `lots/${lot.id}/purge`, 'POST', {
      expectedUpdatedAt: lot.updatedAt.toISOString(),
      confirmation: 'DELETE',
    });
    expect(done.status).toBe(200);
    expect(
      await ledger.db.lot.findUnique({ where: { id: lot.id } }),
    ).toBeNull();
    expect(await ledger.db.lotImage.count({ where: { lotId: lot.id } })).toBe(
      0,
    );
    expect(await ledger.db.watchlist.count({ where: { lotId: lot.id } })).toBe(
      0,
    );
    expect(
      await ledger.db.auditLog.count({
        where: { entityId: lot.id, action: 'lots.purged' },
      }),
    ).toBe(1);
  });

  // The rules below call the service directly: the whole file shares one
  // per-address API rate limit.
  it('keeps lots with sale records, lots not deleted, and refuses non-admins', async () => {
    const service = new LotsAdminService(ledger);
    const purge = (who: string, lot: { id: string; updatedAt: Date }) =>
      service.purge(who, lot.id, {
        expectedUpdatedAt: lot.updatedAt.toISOString(),
        confirmation: 'DELETE',
      });
    const withBid = await deleted();
    await bid(withBid.id);
    await expect(purge(admin.userId, withBid)).rejects.toMatchObject({
      response: expect.objectContaining({ field: 'purge.records' }),
    });
    expect(
      await ledger.db.lot.findUnique({ where: { id: withBid.id } }),
    ).not.toBeNull();
    await expect(purge(admin.userId, await seed('draft'))).rejects.toThrow();
    await expect(purge(people.manager.userId, await deleted())).rejects.toThrow(
      'permission',
    );
  });

  it('restores or permanently deletes many deleted lots, listing each one left and why', async () => {
    const service = new LotsAdminService(ledger);
    const plain = await deleted();
    const withBid = await deleted();
    await bid(withBid.id);
    const purged = await service.bulk(admin.userId, {
      ids: [plain.id, withBid.id],
      action: 'purge',
      confirmation: 'DELETE',
      idempotencyKey: randomUUID(),
    });
    expect(purged.done).toBe(1);
    expect(purged.skipped).toEqual([
      expect.objectContaining({
        lotNumber: withBid.lotNumber,
        reason: expect.stringContaining('sale or money records'),
      }),
    ]);
    const restoreMe = await deleted();
    const restored = await service.bulk(admin.userId, {
      ids: [restoreMe.id, withBid.id],
      action: 'restore',
      idempotencyKey: randomUUID(),
    });
    expect(restored.done).toBe(1);
    expect(restored.skipped[0]?.reason).toContain('bid history');
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: restoreMe.id } }))
        .deletedAt,
    ).toBeNull();
    // Without the typed confirmation nothing is removed.
    await expect(
      service.bulk(admin.userId, {
        ids: [restoreMe.id],
        action: 'purge',
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow();
  });
});

describe('duplicate and delete', () => {
  it('duplicates without photos, bin or history', async () => {
    const source = await create(people.manager, { binId });
    await ledger.db.lotImage.create({
      data: {
        lotId: source.id,
        url: 'https://example.test/a.webp',
        sortOrder: 0,
      },
    });
    const { id } = await ok(
      lotDuplicateResultSchema,
      people.manager,
      `lots/${source.id}/duplicate`,
      'POST',
      { idempotencyKey: randomUUID() },
    );
    const copy = await ledger.db.lot.findUniqueOrThrow({
      where: { id },
      include: { images: true },
    });
    expect(copy).toMatchObject({
      status: 'draft',
      binId: null,
      title: source.lot.title,
      included: ['Phone', 'Charger'],
    });
    expect(copy.images).toEqual([]);
    expect(copy.lotNumber).not.toBe(source.lotNumber);
  });

  it('applies the delete rules for every stage', async () => {
    const del = (who: Who, lot: { id: string; updatedAt: Date }) =>
      call(who, `lots/${lot.id}/delete`, 'POST', {
        reason: 'Test delete',
        freeBin: false,
        expectedUpdatedAt: lot.updatedAt.toISOString(),
      });
    const liveWithBids = await seed('live');
    await bid(liveWithBids.id);
    const blocked = await del(people.admin, liveWithBids);
    expect(blocked.status).toBe(409);
    expect(blocked.json).toMatchObject({ field: 'delete.never' });
    // A live lot without bids goes through the fenced bid-engine control
    // (covered with real Redis in live-monitor-database.test.ts). With the
    // engine off it is refused, never deleted by a plain row update.
    const liveNoBids = await seed('live');
    expect((await del(people.admin, liveNoBids)).status).toBe(503);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: liveNoBids.id } }))
        .deletedAt,
    ).toBeNull();
    expect((await del(people.intake, liveNoBids)).json).toMatchObject({
      field: 'delete.permission',
    });
    expect((await del(people.admin, await seed('sold'))).json).toMatchObject({
      field: 'delete.archiveonly',
    });
    // Intake: own drafts only.
    const own = await seed('draft', { createdById: people.intake.userId });
    const someoneElses = await seed('draft', {
      createdById: people.manager.userId,
    });
    expect((await del(people.intake, own)).status).toBe(200);
    expect((await del(people.intake, someoneElses)).json).toMatchObject({
      field: 'delete.permission',
    });
    // Scheduled: the schedule is cancelled in the same step.
    const scheduled = await seed('scheduled');
    expect((await del(people.manager, scheduled)).status).toBe(200);
    expect(
      await ledger.db.lot.findUniqueOrThrow({ where: { id: scheduled.id } }),
    ).toMatchObject({ status: 'cancelled', deleteReason: 'Test delete' });
  });

  it('skips lots a bulk change can’t apply to and says why', async () => {
    const draft = await seed('draft');
    const live = await seed('live');
    const result = await ok(
      lotBulkResultSchema,
      people.manager,
      'bulk',
      'POST',
      {
        ids: [draft.id, live.id],
        action: 'edit',
        changes: { startPriceKobo: 250_000 },
        idempotencyKey: randomUUID(),
      },
    );
    expect(result.done).toBe(1);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        id: live.id,
        reason: expect.stringMatching(/locked/),
      }),
    ]);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: draft.id } }))
        .startPriceKobo,
    ).toBe(250_000n);
  });
});

describe('CSV import', () => {
  it('imports 18 good rows of 20 and reports the 2 bad ones', async () => {
    const header = lotCsvHeaders([{ key: 'storage' }]).join(',');
    const rows = Array.from({ length: 20 }, (_, i) =>
      i === 4
        ? `,No title,Open box,5000,215000,24,${locationCode},,${batchCode},,,,256GB`
        : i === 11
          ? `Tecno ${i},Works,Open box,5000,215000,24,${locationCode},,${batchCode},,,,512GB`
          : `Tecno Camon ${i},Works,Open box,"₦5,000",215000,24,${locationCode},S-01,${batchCode},,Phone|Charger,,256GB`,
    );
    const csv = `${header}\n${rows.join('\n')}\n`;
    const check = await ok(
      lotCsvCheckSchema,
      people.intake,
      'csv-check',
      'POST',
      {
        categoryId,
        csv,
      },
    );
    expect(check).toMatchObject({ rows: 20, good: 18 });
    expect(
      check.problems.map((p: { row: number; field: string }) => [
        p.row,
        p.field,
      ]),
    ).toEqual([
      [6, 'title'],
      [13, 'detail:storage'],
    ]);
    const key = randomUUID();
    const imported = await ok(
      lotCsvImportSchema,
      people.intake,
      'csv-import',
      'POST',
      {
        categoryId,
        csv,
        idempotencyKey: key,
      },
    );
    expect(imported).toMatchObject({ imported: 18, problems: 2 });
    const again = await ok(
      lotCsvImportSchema,
      people.intake,
      'csv-import',
      'POST',
      {
        categoryId,
        csv,
        idempotencyKey: key,
      },
    );
    expect(again.ids).toEqual(imported.ids);
    expect(
      await ledger.db.lot.count({
        where: { id: { in: imported.ids }, status: 'draft', binId },
      }),
    ).toBe(18);
  });
});

describe('summary cards', () => {
  it('counts sold, unsold-to-relist and stock from the database', async () => {
    const { summary, clearSummaryCache } =
      await import('../src/lots/lots-query');
    clearSummaryCache();
    const before = await ledger.db.$transaction((tx) => summary(tx));
    await seed('sold');
    await seed('unsold');
    await seed('draft');
    clearSummaryCache();
    const after = await ledger.db.$transaction((tx) => summary(tx));
    expect(after.sold30d - before.sold30d).toBe(1);
    expect(after.sold30dHammerKobo - before.sold30dHammerKobo).toBe(300_000);
    expect(after.unsoldToRelist - before.unsoldToRelist).toBe(1);
    expect(after.drafts - before.drafts).toBe(1);
    // A draft and an unsold item waiting to relist are both in stock.
    expect(after.inStock - before.inStock).toBe(2);
  });
});

describe('safety review fixes', () => {
  it('keeps a scheduled lot’s real end time when only its description changes', async () => {
    const start = new Date(Date.now() + 86_400_000);
    const end = new Date(start.getTime() + 48 * 3_600_000);
    const lot = await seed('scheduled', {
      startAt: start,
      endAt: end,
      runTimeMinutes: 1440, // stale draft value from before scheduling
    });
    const editor = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${lot.id}/editor`,
    );
    expect(editor.lot.runTimeMinutes).toBe(48 * 60);
    await ok(anything, people.manager, `lots/${lot.id}`, 'PATCH', {
      lot: { ...editor.lot, description: 'Fixed a typo.' },
      expectedUpdatedAt: editor.updatedAt,
      idempotencyKey: randomUUID(),
    });
    const after = await ledger.db.lot.findUniqueOrThrow({
      where: { id: lot.id },
    });
    expect(after.endAt.getTime()).toBe(end.getTime());
    expect(after.scheduleVersion).toBe(lot.scheduleVersion);
  });

  it('treats a lot whose pre-bids are launching as live', async () => {
    const lot = await seed('scheduled', { preBidsLaunching: true });
    const editor = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${lot.id}/editor`,
    );
    expect(editor.stage).toBe('live');
    expect(editor.locks.priceLocked).toBe(true);
    const del = await call(people.admin, `lots/${lot.id}/delete`, 'POST', {
      reason: 'Test delete',
      freeBin: false,
      expectedUpdatedAt: lot.updatedAt.toISOString(),
    });
    // Treated as live: only the fenced control may delete it (engine off here).
    expect(del.status).toBe(503);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: lot.id } }))
        .deletedAt,
    ).toBeNull();
  });

  it('never deletes a cancelled lot; archive only', async () => {
    const lot = await seed('draft', { status: 'cancelled' });
    const del = await call(people.admin, `lots/${lot.id}/delete`, 'POST', {
      reason: 'Test delete',
      freeBin: false,
      expectedUpdatedAt: lot.updatedAt.toISOString(),
    });
    expect(del.json).toMatchObject({ field: 'delete.archiveonly' });
  });

  it('hides a deleted lot’s records from non-admins', async () => {
    const lot = await seed('draft');
    await ok(anything, people.manager, `lots/${lot.id}/delete`, 'POST', {
      reason: 'Entered by mistake',
      freeBin: false,
      expectedUpdatedAt: lot.updatedAt.toISOString(),
    });
    for (const tab of ['bids', 'watchers', 'activity', 'invoice']) {
      expect(
        (await call(people.manager, `lots/${lot.id}/${tab}`)).status,
        tab,
      ).toBe(404);
      expect(
        (await call(people.admin, `lots/${lot.id}/${tab}`)).status,
        tab,
      ).toBe(200);
    }
  });

  it('masks winners’ names for roles below manager', async () => {
    const tag = unique();
    await seed('sold', { title: `Mask ${tag}` });
    const q = `lots?tab=sold&search=${encodeURIComponent(`Mask ${tag}`)}`;
    expect(
      (await ok(lotListPageSchema, people.intake, q)).items[0]?.winnerName,
    ).toMatch(/\*\*\*/);
    expect(
      (await ok(lotListPageSchema, people.manager, q)).items[0]?.winnerName,
    ).toMatch(/^Chinedu O\./);
  });

  it('imports each CSV row once, even when the stored result was lost', async () => {
    const header = lotCsvHeaders([{ key: 'storage' }]).join(',');
    const rows = Array.from(
      { length: 3 },
      (_, i) =>
        `Retry ${i},Works,Open box,5000,215000,24,${locationCode},,${batchCode},,,,256GB`,
    );
    const csv = `${header}\n${rows.join('\n')}\n`;
    const key = randomUUID();
    const first = await ok(
      lotCsvImportSchema,
      people.intake,
      'csv-import',
      'POST',
      { categoryId, csv, idempotencyKey: key },
    );
    // As if the process died before the result was stored.
    await ledger.db.idempotencyKey.deleteMany({
      where: { scope: 'lots-import', key: `${people.intake.userId}:${key}` },
    });
    const again = await ok(
      lotCsvImportSchema,
      people.intake,
      'csv-import',
      'POST',
      { categoryId, csv, idempotencyKey: key },
    );
    expect(again.ids).toEqual(first.ids);
    expect(
      await ledger.db.lot.count({ where: { id: { in: first.ids } } }),
    ).toBe(3);
  });

  it('returns the first result to a twin create request', async () => {
    const body = {
      lot: form(),
      expectedUpdatedAt: null,
      idempotencyKey: randomUUID(),
    };
    const [a, b] = await Promise.all([
      call(people.manager, 'lots', 'POST', body),
      call(people.manager, 'lots', 'POST', body),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.json.id).toBe(b.json.id);
  });
});

describe('coming soon, date to be announced (2026-11-14)', () => {
  async function buyerSession(): Promise<Who> {
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    await ledger.db.authSession.create({
      data: {
        userId: buyerId,
        client: 'web',
        buyerMfa: true,
        // Confirmed it's the owner (password, email code) for bidding.
        purchaseUnlockedUntil: new Date(Date.now() + 3_600_000),
        familyId: randomUUID(),
        deviceHash: hashPii(`web:${device}`, 'auth-device'),
        accessHash: hashPii(token, 'auth-token'),
        refreshHash: hashPii(randomUUID(), 'refresh'),
        accessExpiresAt: new Date(Date.now() + 3600000),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    return { token, device, userId: buyerId };
  }
  async function publicCall(path: string, who?: Who, body?: unknown) {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(who
          ? { Authorization: `Bearer ${who.token}`, 'X-Device-Id': who.device }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      json: (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >,
    };
  }
  /** A draft that meets every publish rule (photos, details, bin). */
  async function readyDraft() {
    const lot = await create(people.manager, { binId });
    for (const sortOrder of [0, 1, 2])
      await ledger.db.lotImage.create({
        data: {
          lotId: lot.id,
          url: `https://example.test/${randomUUID()}.webp`,
          sortOrder,
        },
      });
    return ok(lotEditorSchema, people.manager, `lots/${lot.id}/editor`);
  }
  const toggle = (who: Who, id: string, body: Record<string, unknown>) =>
    call(who, `lots/${id}/coming-soon`, 'POST', body);

  it('needs auctions.manage, a finished draft and the current version', async () => {
    const draft = await readyDraft();
    const body = {
      comingSoon: true,
      expectedUpdatedAt: draft.updatedAt,
      idempotencyKey: randomUUID(),
    };
    expect((await toggle(people.intake, draft.id, body)).status).toBe(403);
    expect((await toggle(people.support, draft.id, body)).status).toBe(403);

    const on = await toggle(people.manager, draft.id, body);
    expect(on.status).toBe(200);
    const editor = lotEditorSchema.parse(on.json);
    expect(editor.comingSoon).toBe(true);
    // The same request again returns the same answer, not a conflict.
    const again = await toggle(people.manager, draft.id, body);
    expect(again.status).toBe(200);
    expect(lotEditorSchema.parse(again.json).updatedAt).toBe(editor.updatedAt);
    // A new request on the old version is refused.
    const stale = await toggle(people.manager, draft.id, {
      ...body,
      comingSoon: false,
      idempotencyKey: randomUUID(),
    });
    expect(stale.status).toBe(409);
    const audits = await ledger.db.auditLog.count({
      where: { entityId: draft.id, action: 'lots.coming_soon_updated' },
    });
    expect(audits).toBe(1);
  });

  it('refuses a draft that fails the publish rules, and non-drafts', async () => {
    const bare = await create(people.manager); // no photos, no bin
    const refused = await toggle(people.manager, bare.id, {
      comingSoon: true,
      expectedUpdatedAt: bare.updatedAt,
      idempotencyKey: randomUUID(),
    });
    expect(refused.status).toBe(400);
    const scheduled = await seed('scheduled');
    const notDraft = await toggle(people.manager, scheduled.id, {
      comingSoon: true,
      expectedUpdatedAt: scheduled.updatedAt.toISOString(),
      idempotencyKey: randomUUID(),
    });
    expect(notDraft.status).toBe(409);
  });

  it('is public and watchable, never pre-biddable, and leaves the list when scheduled', async () => {
    const draft = await readyDraft();
    // A plain draft is not public.
    expect((await publicCall(`/lots/${draft.id}`)).status).toBe(404);
    const on = lotEditorSchema.parse(
      (
        await toggle(people.manager, draft.id, {
          comingSoon: true,
          expectedUpdatedAt: draft.updatedAt,
          idempotencyKey: randomUUID(),
        })
      ).json,
    );
    const detail = await publicCall(`/lots/${draft.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.comingSoon).toBe(true);
    const soon = await publicCall('/coming-soon-lots?limit=50');
    const ids = (soon.json.items as { id: string }[]).map((l) => l.id);
    expect(ids).toContain(draft.id);
    // Paging one at a time gives the same daily order, with no repeats.
    const paged: string[] = [];
    let next: string | null = null;
    for (let i = 0; i < 60; i++) {
      const page = await publicCall(
        '/coming-soon-lots?limit=1' +
          (next ? '&cursor=' + encodeURIComponent(next) : ''),
      );
      paged.push(...(page.json.items as { id: string }[]).map((l) => l.id));
      next = page.json.nextCursor as string | null;
      if (!next) break;
    }
    expect(paged).toEqual(ids);
    // Upcoming search (2026-12-13): by lot number, any letter case; a word
    // that isn't in the item finds nothing.
    const found = await publicCall(
      '/coming-soon-lots?limit=50&q=' +
        encodeURIComponent(on.lotNumber.toLowerCase()),
    );
    expect((found.json.items as { id: string }[]).map((l) => l.id)).toEqual([
      draft.id,
    ]);
    const none = await publicCall('/coming-soon-lots?limit=50&q=zzqxnothing');
    expect(none.json.items).toEqual([]);
    const scheduledLot = await seed('scheduled');
    const word = scheduledLot.title.split(' ').at(-1) ?? '';
    const matched = await publicCall(
      '/upcoming-lots?limit=50&q=' + encodeURIComponent('SEED ' + word),
    );
    expect((matched.json.items as { id: string }[]).map((l) => l.id)).toEqual([
      scheduledLot.id,
    ]);
    expect(
      (
        await publicCall(
          '/upcoming-lots?limit=50&q=' + encodeURIComponent(word + ' zzqx'),
        )
      ).json.items,
    ).toEqual([]);
    expect((await publicCall('/upcoming-lots?limit=50&q=')).status).toBe(200);
    const upcoming = await publicCall('/upcoming-lots?limit=50');
    expect(
      (upcoming.json.items as { id: string }[]).map((l) => l.id),
    ).not.toContain(draft.id);

    const buyer = await buyerSession();
    const watched = await publicCall(`/buyers/watchlist/${draft.id}`, buyer, {
      watching: true,
    });
    expect(watched.status).toBe(200);
    // No pre-bid: no money can be held for a lot without a date.
    const fees = await ledger.db.auctionFeePolicy.findFirstOrThrow({
      orderBy: { revision: 'desc' },
    });
    const preBid = await publicCall(`/lots/${draft.id}/prebid`, buyer, {
      maxKobo: 600_000,
      feeVersion: fees.version,
      expectedRevision: 0,
      idempotencyKey: randomUUID(),
    });
    expect(preBid.status).not.toBe(200);
    expect(await ledger.db.preBid.count({ where: { lotId: draft.id } })).toBe(
      0,
    );

    // Scheduling it (the real step) takes it out of the coming-soon list
    // and clears the flag, so a later return to draft is never public.
    const current = await ledger.db.lot.findUniqueOrThrow({
      where: { id: draft.id },
    });
    const starts = Date.now() + 3_600_000;
    const scheduled = await publicCall(
      `/admin/lots/${draft.id}/schedule`,
      people.manager,
      {
        action: 'schedule',
        startsAt: new Date(starts).toISOString(),
        endsAt: new Date(starts + 86_400_000).toISOString(),
        expectedUpdatedAt: current.updatedAt.toISOString(),
        idempotencyKey: randomUUID(),
        reason: 'Published from the lot form',
      },
    );
    expect(scheduled.status).toBe(200);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: draft.id } }))
        .comingSoonAt,
    ).toBeNull();
    const after = await publicCall('/coming-soon-lots?limit=50');
    expect(
      (after.json.items as { id: string }[]).map((l) => l.id),
    ).not.toContain(draft.id);
    expect(on.comingSoon).toBe(true);
  });

  it('hides an archived or deleted coming-soon draft from buyers', async () => {
    const draft = await readyDraft();
    await toggle(people.manager, draft.id, {
      comingSoon: true,
      expectedUpdatedAt: draft.updatedAt,
      idempotencyKey: randomUUID(),
    });
    await ledger.db.lot.update({
      where: { id: draft.id },
      data: { archivedAt: new Date() },
    });
    expect((await publicCall(`/lots/${draft.id}`)).status).toBe(404);
  });

  it('never comes back by unarchiving, and leaves when an edit breaks the rules', async () => {
    const draft = await readyDraft();
    const on = lotEditorSchema.parse(
      (
        await toggle(people.manager, draft.id, {
          comingSoon: true,
          expectedUpdatedAt: draft.updatedAt,
          idempotencyKey: randomUUID(),
        })
      ).json,
    );
    // Archive, then unarchive: it is a plain draft again, not public.
    const archived = await call(
      people.admin,
      `lots/${draft.id}/archive`,
      'POST',
      {
        expectedUpdatedAt: on.updatedAt,
      },
    );
    expect(archived.status).toBe(200);
    const mid = await ledger.db.lot.findUniqueOrThrow({
      where: { id: draft.id },
    });
    await call(people.admin, `lots/${draft.id}/unarchive`, 'POST', {
      expectedUpdatedAt: mid.updatedAt.toISOString(),
    });
    expect((await publicCall(`/lots/${draft.id}`)).status).toBe(404);

    // An edit that clears a required item detail takes it out.
    const again = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${draft.id}/editor`,
    );
    const shown = lotEditorSchema.parse(
      (
        await toggle(people.manager, draft.id, {
          comingSoon: true,
          expectedUpdatedAt: again.updatedAt,
          idempotencyKey: randomUUID(),
        })
      ).json,
    );
    expect(shown.comingSoon).toBe(true);
    const edited = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${draft.id}`,
      'PATCH',
      {
        lot: { ...shown.lot, details: {} },
        expectedUpdatedAt: shown.updatedAt,
        idempotencyKey: randomUUID(),
      },
    );
    expect(edited.comingSoon).toBe(false);
    expect((await publicCall(`/lots/${draft.id}`)).status).toBe(404);
  });

  it('features an old draft in Top deals (its end time is only a placeholder)', async () => {
    const old = await seed('draft', {
      startAt: new Date(Date.now() - 5 * 86_400_000),
      endAt: new Date(Date.now() - 4 * 86_400_000),
    });
    const response = await fetch(`${base}/admin/lots/${old.id}/top-deal`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${people.manager.token}`,
        'X-Device-Id': people.manager.device,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        isTopDeal: true,
        topDealOrder: 1,
        expectedUpdatedAt: old.updatedAt.toISOString(),
      }),
    });
    expect(response.status).toBe(200);
  });

  it('shows buyers what is included, defects and only buyer-visible details', async () => {
    // A staff-only field: its value must never reach buyers.
    await ledger.db.categoryField.create({
      data: {
        categoryId,
        name: 'IMEI checked',
        key: `imei_${unique()}`,
        type: 'text',
        required: false,
        showToBuyers: false,
        sortOrder: 9,
      },
    });
    const hidden = await ledger.db.categoryField.findFirstOrThrow({
      where: { categoryId, showToBuyers: false },
      orderBy: { createdAt: 'desc' },
    });
    const draft = await readyDraft();
    await ledger.db.lot.update({
      where: { id: draft.id },
      data: { details: { storage: '256GB', [hidden.key]: '356789012345678' } },
    });
    const fresh = await ok(
      lotEditorSchema,
      people.manager,
      `lots/${draft.id}/editor`,
    );
    await toggle(people.manager, draft.id, {
      comingSoon: true,
      expectedUpdatedAt: fresh.updatedAt,
      idempotencyKey: randomUUID(),
    });
    const detail = await publicCall(`/lots/${draft.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.included).toEqual(['Phone', 'Charger']);
    expect(detail.json.defects).toEqual(['Box dented']);
    expect(detail.json.details).toEqual([{ name: 'Storage', value: '256GB' }]);
    expect(JSON.stringify(detail.json)).not.toContain('356789012345678');

    // The same lot by its code (readable addresses), same visibility.
    const byNumber = await publicCall(`/lot-numbers/${draft.lotNumber}`);
    expect(byNumber.status).toBe(200);
    expect(byNumber.json.id).toBe(draft.id);
    const plain = await create(people.manager);
    expect((await publicCall(`/lot-numbers/${plain.lotNumber}`)).status).toBe(
      404,
    );
    expect((await publicCall('/lot-numbers/not-a-lot')).status).toBe(400);
  });
});
