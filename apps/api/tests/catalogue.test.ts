import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { categoryPageSchema, staffPermissionsFor } from '@auction-ng/shared';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createApi } from '../src/app';
import { AuthService } from '../src/auth/auth-service';
import { CatalogueService } from '../src/catalogue/catalogue-service';
import type { ImageStore } from '../src/catalogue/image-store';
import { createCatalogueClient } from '../../../packages/api-client/src/catalogue';
import { createAuthClient } from '../../../packages/api-client/src/auth';
import { type CreateLotInput, type ImageUploadInput } from '@auction-ng/shared';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { StaffPolicyService } from '../src/policy/staff-policy-service';
it('returns the configured public warehouse address on lot details', async () => {
  const id = publicIds[0];
  if (!id) throw new Error('Public lot fixture missing.');
  const lot = await service.db.lot.findUniqueOrThrow({ where: { id } });
  const detail = await createCatalogueClient(baseUrl).detail(lot.id);
  expect(detail.location.address).toBe(
    (
      await service.db.location.findUniqueOrThrow({
        where: { id: lot.locationId },
      })
    ).address,
  );
});

let app: Awaited<ReturnType<typeof createApi>>;
let baseUrl: string;
let service: CatalogueService;
let staffId: string;
let otherStaffId: string;
let buyerId: string;
let categoryId: string;
let locationId: string;
let categoryOther: string;
let locationOther: string;
const incoming = new Map<string, Buffer>();
const published = new Map<string, Buffer>();
const store: ImageStore = {
  async presign(key) {
    return `https://uploads.example.test/${key}?signature=synthetic`;
  },
  async read(key) {
    const body = incoming.get(key);
    if (!body) throw new Error('Not uploaded');
    return body;
  },
  async write(key, body) {
    published.set(key, body);
    return `https://photos.example.test/${key}`;
  },
  async readPublic(url) {
    const prefix = 'https://photos.example.test/';
    return url.startsWith(prefix)
      ? (published.get(url.slice(prefix.length)) ?? null)
      : null;
  },
};
const codes = new Map<string, string>();
let publicIds: string[] = [];
let batchId: string;
const start = new Date(Date.now() + 3600000).toISOString();
const end = new Date(Date.now() + 7200000).toISOString();
beforeAll(async () => {
  const databaseUrl = process.env.LEDGER_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !databaseUrl ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(databaseUrl).pathname)
  )
    throw new Error('Isolated catalogue database required.');
  app = await createApi({
    databaseUrl,
    mode: 'local',
    imageStore: store,
    emailProvider: {
      async sendCode(email, code) {
        codes.set(email, code);
      },
    },
  });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  service = app.get(CatalogueService);
  staffId = randomUUID();
  otherStaffId = randomUUID();
  buyerId = randomUUID();
  await service.db.user.createMany({
    data: [
      { id: staffId, name: 'Test intake', role: 'intake' },
      { id: otherStaffId, name: 'Test admin', role: 'admin' },
      { id: buyerId, name: 'Test buyer', role: 'buyer' },
    ].map((user) => ({
      ...user,
      emailCiphertext: encryptPii(`${user.id}@example.test`, 'email'),
      emailHash: hashPii(`${user.id}@example.test`, 'email'),
    })),
  });
  categoryId = randomUUID();
  categoryOther = randomUUID();
  locationId = randomUUID();
  locationOther = randomUUID();
  await service.db.category.createMany({
    data: [
      { id: categoryId, name: 'Phones', slug: `phones-${randomUUID()}` },
      { id: categoryOther, name: 'Kitchen', slug: `kitchen-${randomUUID()}` },
    ],
  });
  await service.db.location.createMany({
    data: [
      {
        id: locationId,
        name: 'Ikeja test hub',
        code: randomUUID().replaceAll('-', ''),
        address: 'Synthetic test location',
        hours: {},
        capacityPerSlot: 20,
      },
      {
        id: locationOther,
        name: 'Lekki test hub',
        code: randomUUID().replaceAll('-', ''),
        address: 'Synthetic test location',
        hours: {},
        capacityPerSlot: 20,
      },
    ],
  });
  const supplier = await service.db.supplier.create({
    data: { name: `Supplier ${randomUUID()}`, type: 'retailer' },
  });
  batchId = (
    await service.db.batch.create({
      data: {
        name: 'Test batch',
        supplierId: supplier.id,
        locationId,
        boughtOn: new Date(),
        itemsExpected: 100,
        costSupplierKobo: 1_000_000n,
      },
    })
  ).id;
  publicIds = Array.from({ length: 125 }, () => randomUUID());
  await service.db.lot.createMany({
    data: publicIds.map((id, index) => ({
      id,
      lotNumber: `CAT-${randomUUID().slice(0, 28)}`,
      title: `Test phone ${index}`,
      description: 'Synthetic catalogue fixture',
      condition: 'open_box',
      retailPriceKobo: 5000000n,
      startPriceKobo: BigInt(50000 + index * 10000),
      categoryId,
      locationId,
      startAt: new Date(Date.now() - 3600000),
      endAt: new Date(end),
      status: 'open',
    })),
  });
  await service.db.lotImage.createMany({
    data: publicIds.map((id) => ({
      lotId: id,
      url: `https://photos.example.test/${id}/960.webp`,
      thumbnailUrl: `https://photos.example.test/${id}/320.webp`,
      sortOrder: 0,
      width: 960,
      height: 640,
      thumbnailBytes: 20000,
    })),
  });
});
afterAll(async () => {
  await app?.close();
});
it('lists paid purchases only, newest first, without private invoice data or cursor overlap', async () => {
  const ids: string[] = [];
  for (const [index, status] of [
    'paid',
    'pending',
    'refunded',
    'cancelled',
    'unsold',
    'paid',
    'paid',
  ].entries()) {
    const lot = await service.db.lot.create({
      data: {
        lotNumber: `PAST-${randomUUID().slice(0, 28)}`,
        title: `Past fixture ${index}`,
        description: 'Synthetic archive fixture',
        condition: 'open_box',
        retailPriceKobo: 500000n,
        startPriceKobo: 50000n,
        categoryId,
        locationId,
        startAt: new Date(Date.now() - 7200000),
        endAt: new Date(Date.now() - 3600000 + index * 1000),
        status: 'closed',
      },
    });
    if (status !== 'unsold')
      await service.db.invoice.create({
        data: {
          userId: buyerId,
          status,
          hammerTotalKobo: 100000n,
          premiumKobo: 0n,
          lotFeeKobo: 0n,
          vatKobo: 0n,
          totalKobo: 100000n,
          lines: {
            create: {
              lotId: lot.id,
              hammerKobo: 100000n,
              premiumKobo: 0n,
              lotFeeKobo: 0n,
              vatKobo: 0n,
              totalKobo: 100000n,
            },
          },
        },
      });
    if (status === 'paid') ids.unshift(lot.id);
  }
  const client = createCatalogueClient(baseUrl);
  const first = await client.pastAuctions({ limit: 2 });
  expect(first.items.map((lot) => lot.id)).toEqual(ids.slice(0, 2));
  expect(first.items[0]?.finalPriceKobo).toBe(100000);
  expect(JSON.stringify(first)).not.toContain(buyerId);
  expect(first.items[0]).not.toHaveProperty('invoice');
  const next = await client.pastAuctions({
    limit: 2,
    cursor: first.nextCursor ?? undefined,
  });
  expect(next.items.map((lot) => lot.id)).toEqual(ids.slice(2));
  expect(next.nextCursor).toBeNull();
  expect((await fetch(`${baseUrl}/past-auctions?limit=51`)).status).toBe(400);
  expect((await fetch(`${baseUrl}/past-auctions?unknown=true`)).status).toBe(
    400,
  );
  expect((await fetch(`${baseUrl}/past-auctions?cursor=bad`)).status).toBe(400);
  const doc = await (await fetch(`${baseUrl}/docs-json`)).json();
  expect(doc.paths).toHaveProperty('/past-auctions');
});
function input(overrides: Partial<CreateLotInput> = {}): CreateLotInput {
  return {
    lotNumber: `CAT-${randomUUID().slice(0, 28)}`,
    title: 'Samsung phone',
    description: 'Screen inspected; charger missing.',
    condition: 'open_box',
    retailPriceKobo: 5000000,
    startPriceKobo: 50000,
    categoryId,
    locationId,
    batchId,
    startsAt: start,
    endsAt: end,
    ...overrides,
  };
}
async function photo(lotId: string, sortOrder = 0) {
  const bytes = await sharp({
    create: { width: 600, height: 400, channels: 3, background: 'white' },
  })
    .jpeg()
    .toBuffer();
  const request: ImageUploadInput = {
    idempotencyKey: randomUUID(),
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    contentType: 'image/jpeg',
    sortOrder,
  };
  const result = await service.beginUpload(staffId, lotId, request);
  const row = await service.db.imageUpload.findUniqueOrThrow({
    where: { id: result.uploadId },
  });
  return { bytes, request, result, row };
}
it('paginates 125 equal-time lots without duplicates and exposes no live maxima or private data', async () => {
  const client = createCatalogueClient(baseUrl);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.list({ categoryId, limit: 50, cursor });
    ids.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor ?? undefined;
    expect(page.items.length).toBeLessThanOrEqual(50);
    for (const item of page.items) {
      expect(item.currentPriceKobo).toBeNull();
      expect(item.priceSource).toBe('unavailable');
      expect(item.thumbnail?.thumbnailBytes).toBeLessThanOrEqual(30000);
      expect(item).not.toHaveProperty('maxKobo');
    }
  } while (cursor);
  expect(new Set(ids).size).toBe(125);
  expect(ids).toEqual([...publicIds].sort());
  expect((await client.detail(ids[0] ?? '')).images).toHaveLength(1);
  const page = await client.list({ limit: 1, categoryId });
  await expect(
    client.list({
      categoryId: categoryOther,
      cursor: page.nextCursor ?? undefined,
    }),
  ).rejects.toMatchObject({ status: 400 });
});
it('filters category, location, starting-price range and one-hour closing window', async () => {
  const client = createCatalogueClient(baseUrl);
  expect(
    (
      await client.list({
        categoryId,
        locationId,
        minPriceKobo: 50000,
        maxPriceKobo: 60000,
      })
    ).items,
  ).toHaveLength(2);
  expect((await client.list({ categoryId: categoryOther })).items).toEqual([]);
  expect((await client.list({ locationId: locationOther })).items).toEqual([]);
  const open = await service.db.lot.create({
    data: {
      ...fieldsFixture(),
      lotNumber: `CAT-${randomUUID().slice(0, 28)}`,
      startAt: new Date(Date.now() - 3600000),
      endAt: new Date(Date.now() + 1800000),
      status: 'open',
    },
  });
  expect(
    (await client.list({ categoryId, endingSoon: true })).items.map(
      (row) => row.id,
    ),
  ).toEqual([open.id]);
  await service.db.lot.update({
    where: { id: open.id },
    data: { status: 'closed' },
  });
  expect((await client.detail(open.id)).status).toBe('closed');
  expect((await client.list({ categoryId, endingSoon: true })).items).toEqual(
    [],
  );
});
function fieldsFixture() {
  return {
    title: 'Synthetic phone',
    description: 'Synthetic fixture',
    condition: 'untested',
    retailPriceKobo: 5000000n,
    startPriceKobo: 50000n,
    categoryId,
    locationId,
  };
}
it('hides drafts/cancelled lots and legacy placeholders; validates public queries and paginated lookups', async () => {
  const client = createCatalogueClient(baseUrl);
  const row = await service.create(staffId, input());
  await expect(client.detail(row.id)).rejects.toMatchObject({ status: 404 });
  await service.db.lot.update({
    where: { id: row.id },
    data: { status: 'cancelled' },
  });
  await expect(client.detail(row.id)).rejects.toMatchObject({ status: 404 });
  for (const query of [
    'limit=51',
    'limit=1&limit=2',
    'status=draft',
    'minPriceKobo=1.5',
    'cursor=not-a-cursor',
    'endingSoon=yes',
  ])
    expect((await fetch(`${baseUrl}/lots?${query}`)).status).toBe(400);
  expect((await fetch(`${baseUrl}/lots/not-a-uuid`)).status).toBe(400);
  const first = await client.categories({ limit: 1 });
  expect(first.nextCursor).not.toBeNull();
  expect(
    (
      await client.categories({
        limit: 1,
        cursor: first.nextCursor ?? undefined,
      })
    ).items[0]?.id,
  ).not.toBe(first.items[0]?.id);
  expect((await client.locations()).items).toHaveLength(2);
  await expect(
    client.locations({ cursor: first.nextCursor ?? undefined }),
  ).rejects.toMatchObject({ status: 400 });
  const legacy = await service.db.lot.create({
    data: {
      ...fieldsFixture(),
      lotNumber: `CAT-${randomUUID().slice(0, 28)}`,
      startAt: new Date(start),
      endAt: new Date(end),
      status: 'scheduled',
    },
  });
  await service.db.lotImage.create({
    data: {
      lotId: legacy.id,
      url: '/placeholders/photo-pending.svg',
      sortOrder: 0,
    },
  });
  expect((await client.detail(legacy.id)).images).toEqual([]);
});
it('restricts edits to active intake/admin, prevents stale concurrent edits and audits before/after', async () => {
  const row = await service.create(staffId, input());
  await expect(service.create(buyerId, input())).rejects.toThrow(
    'does not have permission',
  );
  const results = await Promise.allSettled(
    ['First edit', 'Second edit'].map((title) =>
      service.edit(staffId, row.id, {
        title,
        expectedUpdatedAt: row.updatedAt,
      }),
    ),
  );
  expect(results.filter((value) => value.status === 'fulfilled')).toHaveLength(
    1,
  );
  const logs = await service.db.auditLog.findMany({
    where: { entityId: row.id, action: 'lots.edited' },
  });
  expect(logs).toHaveLength(1);
  expect(
    JSON.parse(
      decryptPii(Buffer.from(logs[0]?.beforeCiphertext ?? []), 'audit'),
    ),
  ).toMatchObject({ title: 'Samsung phone' });
  await expect(
    service.edit(staffId, row.id, {
      startsAt: end,
      expectedUpdatedAt: (await service.getDraft(staffId, row.id)).updatedAt,
    }),
  ).rejects.toThrow('End must follow start');
  await service.db.lot.update({
    where: { id: row.id },
    data: { status: 'open' },
  });
  await expect(
    service.edit(staffId, row.id, {
      title: 'Changed',
      expectedUpdatedAt: row.updatedAt,
    }),
  ).rejects.toThrow('Only draft');
  await expect(
    service.create(staffId, input({ categoryId: randomUUID() })),
  ).rejects.toThrow('existing category');
});
it('allocates a readable unique lot code when staff omit the optional code', async () => {
  const request = input();
  delete request.lotNumber;
  const first = await service.create(staffId, request);
  const second = await service.create(staffId, request);
  expect(first.lotNumber).toMatch(/^LOT-[2-9A-HJ-NP-Z]{8}$/);
  expect(second.lotNumber).not.toBe(first.lotNumber);
  expect(first.id).toMatch(/^[a-f0-9-]{36}$/);
});
it('binds upload intents to file/lot/actor and makes completion idempotent with real WebP derivatives', async () => {
  const lot = await service.create(staffId, input());
  const upload = await photo(lot.id);
  expect(await service.beginUpload(staffId, lot.id, upload.request)).toEqual(
    upload.result,
  );
  await expect(
    service.beginUpload(staffId, lot.id, {
      ...upload.request,
      sha256: 'b'.repeat(64),
    }),
  ).rejects.toThrow('new key');
  await expect(
    service.completeUpload(staffId, lot.id, upload.result.uploadId),
  ).rejects.toThrow('complete photo');
  incoming.set(upload.row.objectKey, Buffer.from('different file'));
  await expect(
    service.completeUpload(staffId, lot.id, upload.result.uploadId),
  ).rejects.toThrow('does not match');
  incoming.set(upload.row.objectKey, upload.bytes);
  await expect(
    service.completeUpload(otherStaffId, lot.id, upload.result.uploadId),
  ).rejects.toThrow('Upload not found');
  const completed = await Promise.all([
    service.completeUpload(staffId, lot.id, upload.result.uploadId),
    service.completeUpload(staffId, lot.id, upload.result.uploadId),
  ]);
  expect(completed[0]).toEqual(completed[1]);
  expect(
    await service.completeUpload(staffId, lot.id, upload.result.uploadId),
  ).toEqual(completed[0]);
  expect(await service.db.lotImage.count({ where: { lotId: lot.id } })).toBe(1);
  expect(
    await service.db.auditLog.count({
      where: { entityId: lot.id, action: 'lots.image_added' },
    }),
  ).toBe(1);
  for (const [key, bytes] of published) {
    expect((await sharp(bytes).metadata()).format).toBe('webp');
    if (key.endsWith('/320.webp'))
      expect(bytes.length).toBeLessThanOrEqual(30000);
  }
  const alternate = await photo(lot.id, 1);
  incoming.set(alternate.row.objectKey, alternate.bytes);
  const alternateImage = await service.completeUpload(
    staffId,
    lot.id,
    alternate.row.id,
  );
  await service.db.lot.update({
    where: { id: lot.id },
    data: { status: 'scheduled' },
  });
  expect((await service.detail(lot.id)).secondaryThumbnailUrl).toBe(
    alternateImage.thumbnailUrl,
  );
  expect(
    (await createCatalogueClient(baseUrl).detail(lot.id)).images[0],
  ).toEqual(completed[0]);
  // Link previews: a cacheable JPEG of the first photo, public lots only.
  const share = await fetch(`${baseUrl}/lots/${lot.id}/share.jpg`);
  expect(share.status).toBe(200);
  expect(share.headers.get('content-type')).toBe('image/jpeg');
  expect(share.headers.get('cache-control')).toBe('public, max-age=86400');
  expect(
    await sharp(Buffer.from(await share.arrayBuffer())).metadata(),
  ).toMatchObject({ format: 'jpeg', width: 1200, height: 630 });
  expect(
    (await fetch(`${baseUrl}/lots/${lot.id}/share.jpg?v=${completed[0].id}`))
      .status,
  ).toBe(200);
  expect(
    (await fetch(`${baseUrl}/lots/${lot.id}/share.jpg?other=1`)).status,
  ).toBe(400);
  const hidden = await service.create(staffId, input());
  expect((await fetch(`${baseUrl}/lots/${hidden.id}/share.jpg`)).status).toBe(
    404,
  );
});
it('rejects duplicate image positions, expired uploads, corrupt photos and unavailable storage', async () => {
  const lot = await service.create(staffId, input());
  const upload = await photo(lot.id);
  await expect(
    service.beginUpload(staffId, lot.id, {
      ...upload.request,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toThrow('unused photo position');
  await service.db.imageUpload.update({
    where: { id: upload.row.id },
    data: {
      createdAt: new Date(Date.now() - 600000),
      expiresAt: new Date(Date.now() - 1000),
    },
  });
  await expect(
    service.completeUpload(staffId, lot.id, upload.row.id),
  ).rejects.toThrow('expired');
  await expect(
    service.beginUpload(staffId, lot.id, upload.request),
  ).rejects.toThrow('expired');
  const corrupt = Buffer.from('Not an image');
  const request: ImageUploadInput = {
    ...upload.request,
    idempotencyKey: randomUUID(),
    sortOrder: 1,
    sizeBytes: corrupt.length,
    sha256: createHash('sha256').update(corrupt).digest('hex'),
  };
  const next = await service.beginUpload(staffId, lot.id, request);
  const row = await service.db.imageUpload.findUniqueOrThrow({
    where: { id: next.uploadId },
  });
  incoming.set(row.objectKey, corrupt);
  await expect(service.completeUpload(staffId, lot.id, row.id)).rejects.toThrow(
    'valid, still',
  );
  expect(await service.db.lotImage.count({ where: { lotId: lot.id } })).toBe(0);
  const disabled = new CatalogueService(process.env.LEDGER_TEST_DATABASE_URL);
  try {
    await expect(
      disabled.beginUpload(staffId, lot.id, upload.request),
    ).rejects.toThrow('not configured');
  } finally {
    await disabled.onModuleDestroy();
  }
});
it('enforces HTTP roles without enabling staff email login, and documents every route', async () => {
  const deviceId = randomUUID();
  const email = `catalogue-${randomUUID()}@example.test`;
  const auth = createAuthClient(baseUrl, { client: 'mobile', deviceId });
  const challenge = await auth.requestCode(
    email,
    'Synthetic fixture password 42',
    'signup',
    'GiddyDeal buyer',
    '',
    false,
    '080' + String(30000000 + Math.floor(Math.random() * 9999999)),
  );
  const code = codes.get(email);
  if (!code) throw new Error('Missing code');
  const session = await auth.verifyCode(challenge.challengeId, code);
  const buyer = createCatalogueClient(baseUrl, {
    accessToken: session.accessToken,
    deviceId,
  });
  await expect(buyer.createDraft(input())).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    createCatalogueClient(baseUrl).createDraft(input()),
  ).rejects.toMatchObject({ status: 401 });
  // Only this test substitutes a verified identity; there is no runtime staff bypass.
  // The substituted identity has no real session for the staff policy to read.
  vi.spyOn(app.get(StaffPolicyService), 'enforce').mockResolvedValue();
  const identity = vi
    .spyOn(app.get(AuthService), 'authenticate')
    .mockResolvedValue({
      permissions: staffPermissionsFor('intake'),
      sessionId: randomUUID(),
      user: {
        id: staffId,
        name: 'Test intake',
        role: 'intake',
        status: 'active',
        phoneVerified: false,
        email: 'staff@example.test',
        emailVerified: true,
        phone: null,
      },
    });
  try {
    const client = createCatalogueClient(baseUrl, {
      accessToken: 'synthetic',
      deviceId,
    });
    const row = await client.createDraft(input());
    expect(await client.getDraft(row.id)).toEqual(row);
    const edited = await client.editDraft(row.id, {
      title: 'Checked phone',
      expectedUpdatedAt: row.updatedAt,
    });
    expect(edited.title).toBe('Checked phone');
    expect(
      (
        await fetch(`${baseUrl}/admin/lots`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...input(), status: 'open' }),
        })
      ).status,
    ).toBe(400);
    const bytes = await sharp({
      create: { width: 20, height: 20, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    const upload = await client.beginUpload(row.id, {
      idempotencyKey: randomUUID(),
      sortOrder: 0,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      contentType: 'image/png',
    });
    const intent = await service.db.imageUpload.findUniqueOrThrow({
      where: { id: upload.uploadId },
    });
    incoming.set(intent.objectKey, bytes);
    expect(
      (await client.completeUpload(row.id, upload.uploadId)).thumbnailBytes,
    ).toBeLessThanOrEqual(30000);
  } finally {
    identity.mockRestore();
  }
  const doc: { paths: Record<string, unknown> } = await (
    await fetch(`${baseUrl}/docs-json`)
  ).json();
  for (const path of [
    '/lots',
    '/lots/{id}',
    '/categories',
    '/locations',
    '/admin/lots',
    '/admin/lots/{id}',
    '/admin/lots/{id}/images/uploads',
    '/admin/lots/{id}/images/uploads/{uploadId}/complete',
  ])
    expect(doc.paths).toHaveProperty(path);
});
it('adds category icons only when asked, so installed apps see the list unchanged', async () => {
  const category = await service.db.category.create({
    data: {
      name: `Icon fixture ${randomUUID().slice(0, 8)}`,
      slug: `aaa-icon-${randomUUID()}`,
      icon: 'bike',
    },
  });
  const plain = await (await fetch(`${baseUrl}/categories?limit=50`)).json();
  // The installed app parses this strictly: its shape must not change.
  expect(categoryPageSchema.parse(plain).items.length).toBeGreaterThan(0);
  for (const item of plain.items as Record<string, unknown>[])
    expect(item).not.toHaveProperty('icon');
  const withIcons = await (
    await fetch(`${baseUrl}/categories?limit=50&icons=1`)
  ).json();
  expect(
    categoryPageSchema
      .parse(withIcons)
      .items.find((item) => item.id === category.id)?.icon,
  ).toBe('bike');
  expect((await fetch(`${baseUrl}/categories?icons=2`)).status).toBe(400);
});
it('lists a main category with its sub-categories, and a sub-category on its own', async () => {
  const parent = await service.db.category.create({
    data: { name: `Parent ${randomUUID().slice(0, 8)}`, slug: randomUUID() },
  });
  const child = await service.db.category.create({
    data: {
      name: `Child ${randomUUID().slice(0, 8)}`,
      slug: randomUUID(),
      parentId: parent.id,
    },
  });
  const now = Date.now();
  const [inParent, inChild] = await Promise.all(
    [parent.id, child.id].map((categoryId) =>
      service.db.lot.create({
        data: {
          lotNumber: randomUUID(),
          title: 'Category tree fixture',
          description: 'Synthetic test',
          condition: 'new',
          startPriceKobo: 50000n,
          retailPriceKobo: 500000n,
          status: 'open',
          categoryId,
          locationId,
          startAt: new Date(now - 60000),
          endAt: new Date(now + 3600000),
        },
      }),
    ),
  );
  const previous = service.readDealStates;
  service.readDealStates = async (ids) => ({
    states: ids.map(() => ({
      open: true,
      startPriceKobo: 50000,
      currentPriceKobo: 50000,
      endsAt: now + 3600000,
    })),
    serverTime: new Date(now).toISOString(),
  });
  try {
    const ids = async (categoryId: string) =>
      (
        (await (
          await fetch(`${baseUrl}/browse-lots?categoryId=${categoryId}`)
        ).json()) as { items: { id: string }[] }
      ).items
        .map((item) => item.id)
        .sort();
    expect(await ids(parent.id)).toEqual([inParent?.id, inChild?.id].sort());
    expect(await ids(child.id)).toEqual([inChild?.id]);
  } finally {
    service.readDealStates = previous;
  }
});
it('filters deals using live prices and extensions, combines checkbox groups, and scopes cursors', async () => {
  const category = await service.db.category.create({
    data: {
      name: `Deal filter fixture ${randomUUID().slice(0, 8)}`,
      slug: randomUUID(),
    },
  });
  const now = Date.now();
  const rows = await Promise.all(
    ['new', 'open_box', 'damaged'].map((condition, index) =>
      service.db.lot.create({
        data: {
          lotNumber: randomUUID(),
          title: 'Read-only deals fixture',
          description: 'Synthetic test',
          condition,
          startPriceKobo: 50000n,
          retailPriceKobo: 50000000n,
          status: 'open',
          categoryId: category.id,
          locationId,
          startAt: new Date(now - 60000),
          endAt: new Date(now + (index + 1) * 60000),
          isTopDeal: true,
        },
      }),
    ),
  );
  const previous = service.readDealStates;
  const prices = [4000000, 7000000, 30000000],
    windows = [300000, 21600000, 345600000];
  const states = new Map(
    rows.map((row, index) => [
      row.id,
      {
        open: true,
        startPriceKobo: 50000,
        currentPriceKobo: prices[index] ?? 0,
        endsAt: now + (windows[index] ?? 0),
      },
    ]),
  );
  service.readDealStates = async (ids) => ({
    states: ids.map((id) => states.get(id) ?? null),
    serverTime: new Date(now).toISOString(),
  });
  try {
    const read = async (query: string) => {
      const response = await fetch(
        `${baseUrl}/browse-lots?categoryId=${category.id}&${query}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      return response.json() as Promise<{
        items: { id: string; currentPriceKobo: null }[];
        nextCursor: string | null;
        unavailableLiveCount: number;
      }>;
    };
    expect((await read('prices=under-30000')).items).toEqual([]);
    expect((await read('conditions=')).items).toEqual([]);
    expect(
      (
        await read('prices=under-100000,100000-plus&conditions=new,open_box')
      ).items.map((row) => row.id),
    ).toEqual(rows.slice(0, 2).map((row) => row.id));
    expect((await read('ends=under-1h')).items.map((row) => row.id)).toEqual([
      rows[0]?.id,
    ]);
    expect(
      (await read('section=top-deals')).items.map((row) => row.id),
    ).toEqual(expect.arrayContaining(rows.slice(1).map((row) => row.id)));
    const first = await read('limit=1');
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const next = await read(`limit=1&cursor=${first.nextCursor}`);
    expect(next.items[0]?.id).not.toBe(first.items[0]?.id);
    expect(
      (
        await fetch(
          `${baseUrl}/browse-lots?categoryId=${category.id}&conditions=damaged&cursor=${first.nextCursor}`,
        )
      ).status,
    ).toBe(400);
    for (const query of [
      'conditions=invalid',
      'prices=invalid',
      'locationId=x',
      'limit=51',
    ])
      expect((await fetch(`${baseUrl}/browse-lots?${query}`)).status).toBe(400);
    expect(JSON.stringify(first)).not.toMatch(
      /maxKobo|leader|bidderId|groupId/,
    );
    service.readDealStates = async (ids) => ({
      states: ids.map(() => null),
      serverTime: new Date(now).toISOString(),
    });
    const missing = await read('prices=under-30000');
    expect(missing.items).toEqual([]);
    expect(missing.unavailableLiveCount).toBe(3);
  } finally {
    service.readDealStates = previous;
  }
});
it('serves a public outcome without live Redis state, private bidder data or money writes', async () => {
  const client = createCatalogueClient(baseUrl);
  const ledgerBefore = await service.db.ledgerEntry.count();
  const make = (status: string) =>
    service.db.lot.create({
      data: {
        lotNumber: `RESULT-${randomUUID().slice(0, 24)}`,
        title: 'Outcome fixture',
        description: 'Synthetic read-only fixture',
        condition: 'open_box',
        retailPriceKobo: 100000n,
        startPriceKobo: 50000n,
        categoryId,
        locationId,
        startAt: new Date(Date.now() - 3600000),
        endAt: new Date(Date.now() - 1000),
        status,
      },
    });
  const sold = await make('closed');
  const invoice = await service.db.invoice.create({
    data: {
      userId: buyerId,
      status: 'paid',
      hammerTotalKobo: 85000n,
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: 85000n,
      lines: {
        create: {
          lotId: sold.id,
          hammerKobo: 85000n,
          premiumKobo: 0n,
          lotFeeKobo: 0n,
          vatKobo: 0n,
          totalKobo: 85000n,
        },
      },
    },
  });
  const value = await client.result(sold.id);
  expect(value).toMatchObject({
    lotId: sold.id,
    state: 'sold',
    finalPriceKobo: 85000,
  });
  expect(JSON.stringify(value)).not.toMatch(
    /winnerId|maxKobo|snapshot|userId|invoiceId/,
  );
  expect(JSON.stringify(value)).not.toContain(invoice.id);
  const response = await fetch(`${baseUrl}/lots/${sold.id}/result`);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const closing = await make('closing');
  expect((await client.result(closing.id)).state).toBe('closing');
  const active = await make('open');
  expect((await client.result(active.id)).state).toBe('open');
  const unsold = await make('closed');
  const runtime = await service.db.bidEngineRuntime.create({
    data: { namespace: randomUUID(), redisRunId: randomUUID() },
  });
  await service.db.lotSettlement.create({
    data: {
      lotId: unsold.id,
      namespace: runtime.namespace,
      feeVersion: (
        await service.db.auctionFeeControls.findUniqueOrThrow({
          where: { id: 1 },
        })
      ).currentVersion,
      streamId: '1-0',
      barrierId: '1-0',
      endAt: unsold.endAt,
      closedAt: new Date(),
      snapshot: {},
      status: 'unsold',
    },
  });
  expect(await client.result(unsold.id)).toMatchObject({
    state: 'unsold',
    finalPriceKobo: null,
  });
  expect(await service.db.ledgerEntry.count()).toBe(ledgerBefore);
});
it('rejects hidden or malformed public outcome requests and never treats an unpaid invoice as sold', async () => {
  const client = createCatalogueClient(baseUrl);
  const lot = await service.db.lot.create({
    data: {
      lotNumber: `RESULT-${randomUUID().slice(0, 24)}`,
      title: 'Unpaid result fixture',
      description: 'Synthetic fixture',
      condition: 'open_box',
      retailPriceKobo: 100000n,
      startPriceKobo: 50000n,
      categoryId,
      locationId,
      startAt: new Date(Date.now() - 3600000),
      endAt: new Date(Date.now() - 1000),
      status: 'closed',
    },
  });
  await service.db.invoice.create({
    data: {
      userId: buyerId,
      status: 'pending',
      hammerTotalKobo: 85000n,
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: 85000n,
      lines: {
        create: {
          lotId: lot.id,
          hammerKobo: 85000n,
          premiumKobo: 0n,
          lotFeeKobo: 0n,
          vatKobo: 0n,
          totalKobo: 85000n,
        },
      },
    },
  });
  expect(await client.result(lot.id)).toMatchObject({
    state: 'closed',
    finalPriceKobo: null,
  });
  expect(
    (await fetch(`${baseUrl}/lots/${lot.id}/result?private=true`)).status,
  ).toBe(400);
  expect((await fetch(`${baseUrl}/lots/invalid/result`)).status).toBe(400);
  expect((await fetch(`${baseUrl}/lots/${randomUUID()}/result`)).status).toBe(
    404,
  );
  const hidden = await service.db.lot.create({
    data: {
      lotNumber: `HIDDEN-${randomUUID().slice(0, 24)}`,
      title: 'Hidden fixture',
      description: 'Synthetic fixture',
      condition: 'open_box',
      retailPriceKobo: 100000n,
      startPriceKobo: 50000n,
      categoryId,
      locationId,
      startAt: new Date(),
      endAt: new Date(Date.now() + 3600000),
      status: 'draft',
    },
  });
  expect((await fetch(`${baseUrl}/lots/${hidden.id}/result`)).status).toBe(404);
});
it('lists only open Buy Now lots in the Instant Win section, soonest closing first', async () => {
  const category = await service.db.category.create({
    data: { name: 'Instant Win fixture', slug: randomUUID() },
  });
  const now = Date.now();
  const lot = (
    minutes: number,
    fixedPriceKobo: bigint | null,
    status = 'open',
  ) =>
    service.db.lot.create({
      data: {
        lotNumber: randomUUID(),
        title: 'Instant Win fixture',
        description: 'Synthetic test',
        condition: 'new',
        startPriceKobo: 50000n,
        retailPriceKobo: 5000000n,
        status,
        categoryId: category.id,
        locationId,
        startAt: new Date(now - 60000),
        endAt: new Date(now + minutes * 60000),
        fixedPriceKobo,
      },
    });
  const later = await lot(30, 2500000n);
  const sooner = await lot(10, 1500000n);
  // Buy Now ₦150,000 while the live bid is only ₦500.
  const premium = await lot(40, 15000000n);
  await lot(20, null);
  await lot(5, 900000n, 'closed');
  const previous = service.readDealStates;
  service.readDealStates = async (ids) => {
    const rows = await service.db.lot.findMany({ where: { id: { in: ids } } });
    const ends = new Map(rows.map((row) => [row.id, row.endAt.getTime()]));
    return {
      states: ids.map((id) => ({
        open: true,
        startPriceKobo: 50000,
        currentPriceKobo: 50000,
        endsAt: ends.get(id) ?? now,
      })),
      serverTime: new Date(now).toISOString(),
    };
  };
  try {
    const response = await fetch(
      `${baseUrl}/browse-lots?categoryId=${category.id}&section=instant-win`,
    );
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      items: { id: string; fixedPriceKobo: number | null }[];
    };
    expect(page.items.map((item) => item.id)).toEqual([
      sooner.id,
      later.id,
      premium.id,
    ]);
    expect(page.items.map((item) => item.fixedPriceKobo)).toEqual([
      1500000, 2500000, 15000000,
    ]);
    // Price bands use the Buy Now price on this page, not the live bid.
    const bands = (await (
      await fetch(
        `${baseUrl}/browse-lots?categoryId=${category.id}&section=instant-win&prices=100000-plus`,
      )
    ).json()) as { items: { id: string }[] };
    expect(bands.items.map((item) => item.id)).toEqual([premium.id]);
    expect(
      (await fetch(`${baseUrl}/browse-lots?section=instant-wins`)).status,
    ).toBe(400);
  } finally {
    service.readDealStates = previous;
  }
});
