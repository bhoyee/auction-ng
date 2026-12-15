import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { LedgerService } from '../src/ledger/ledger-service';
import { BidService, bidStartRetryMs } from '../src/bids/bid-service';
import { BidRuntimeRecovery } from '../src/bids/runtime-recovery';
import { encryptPii, hashPii } from '../src/security/pii';
import { PurchaseService } from '../src/purchases/purchase-service';
import { calculateFixedPrice } from '@auction-ng/shared';

let ledger: LedgerService;
// Offline recovery performs several full receipt audits; this is not the bid hot-path budget.
vi.setConfig({ testTimeout: 60000 });
let redis: ReturnType<typeof createClient>;
const services: BidService[] = [];
beforeAll(async () => {
  const url =
    process.env.BID_RECOVERY_TEST_DATABASE_URL ??
    process.env.BID_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated recovery database required.');
  ledger = new LedgerService(url);
  redis = createClient({
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  });
  await redis.connect();
});
afterAll(async () => {
  for (const service of services) await service.close();
  await redis?.quit();
  await ledger?.close();
});
async function fixture(pending = false, sold = false) {
  const prefix = `test:recovery:${randomUUID()}:`;
  const bids = new BidService(ledger, { prefix, enabled: true });
  services.push(bids);
  await bids.start();
  const category = await ledger.db.category.create({
    data: {
      name: `Recovery test ${randomUUID().slice(0, 8)}`,
      slug: randomUUID(),
    },
  });
  const location = await ledger.db.location.create({
    data: {
      name: `Synthetic collection ${randomUUID().slice(0, 8)}`,
      code: randomUUID().slice(0, 24),
      address: 'Synthetic Lagos location',
      hours: {},
      capacityPerSlot: 20,
    },
  });
  const lot = await ledger.db.lot.create({
    data: {
      title: 'Synthetic recovery item',
      description: 'Not real stock',
      lotNumber: randomUUID(),
      categoryId: category.id,
      locationId: location.id,
      condition: 'open_box',
      retailPriceKobo: 1000000n,
      startPriceKobo: 50000n,
      status: 'open',
      startAt: new Date(Date.now() - 1000),
      endAt: new Date(Date.now() + 600000),
    },
  });
  const owners: { walletId: string }[] = [];
  let lastStream = '';
  let lastIntent = '';
  let lastBuyer: { userId: string; sessionId: string } | undefined;
  for (const amount of pending ? [200000] : [200000, 300000]) {
    const email = `${randomUUID()}@example.test`;
    const user = await ledger.db.user.create({
      data: {
        name: 'Synthetic buyer',
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    });
    const wallet = await ledger.openWallet(user.id);
    await ledger.topup({
      walletId: wallet.id,
      amountKobo: 5000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    });
    owners.push({ walletId: wallet.id });
    const session = await ledger.db.authSession.create({
      data: {
        userId: user.id,
        familyId: randomUUID(),
        deviceHash: '0'.repeat(64),
        client: 'web',
        buyerMfa: true,
        // Confirmed it's the owner (password, email code) for bidding.
        purchaseUnlockedUntil: new Date(Date.now() + 3_600_000),
        accessHash: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        refreshHash: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        accessExpiresAt: new Date(Date.now() + 900000),
        expiresAt: new Date(Date.now() + 900000),
      },
    });
    const key = randomUUID(),
      token = randomUUID(),
      device = randomUUID();
    lastBuyer = { userId: user.id, sessionId: session.id };
    const prepared = await bids.prepare(
      { userId: user.id, sessionId: session.id },
      lot.id,
      { maxKobo: amount, mode: 'direct', idempotencyKey: key },
      token,
      device,
    );
    lastIntent = prepared.preparationId;
    if (!pending) {
      const result = await bids.accept(
        lot.id,
        { preparationId: prepared.preparationId, idempotencyKey: key },
        token,
        device,
      );
      lastStream = result.streamId;
      await bids.persist([result.streamId]);
      await bids.maintain();
    }
  }
  if (!pending) {
    // The bounded rotating maintenance scan may need another pass to release the displaced group.
    await bids.maintain();
    await bids.maintain();
  }
  if (sold) {
    if (!lastBuyer) throw Error('Synthetic buyer missing');
    const price = 1000000;
    await ledger.db.lot.update({
      where: { id: lot.id },
      data: { fixedPriceKobo: BigInt(price) },
    });
    const total = calculateFixedPrice(price);
    await new PurchaseService(ledger, bids).start(lastBuyer, lot.id, {
      idempotencyKey: randomUUID(),
      method: 'wallet',
      acceptedPriceKobo: price,
      acceptedTaxKobo: total.taxKobo,
      acceptedProcessingFeeKobo: 0,
      acceptedTotalKobo: total.totalKobo,
    });
  }
  await bids.close();
  // Simulate an AOF-preserving process restart only inside this isolated fixture.
  const oldId = 'a'.repeat(40);
  const database = (
    await ledger.db.$queryRaw<
      { name: string }[]
    >`SELECT current_database() AS name`
  )[0]?.name;
  await ledger.db.bidEngineRuntime.update({
    where: { namespace: prefix },
    data: { redisRunId: oldId },
  });
  const oldMarker = createHash('sha256')
    .update(JSON.stringify([database, prefix, oldId]))
    .digest('hex');
  await redis.set(prefix + 'runtime', oldMarker);
  const balances = async () => ({
    balances: await Promise.all(
      owners.map((owner) => ledger.balances(owner.walletId)),
    ),
    entries: await ledger.db.ledgerEntry.count({
      where: {
        account: { walletId: { in: owners.map((owner) => owner.walletId) } },
      },
    }),
    transactions: await ledger.db.ledgerTransaction.count({
      where: { walletId: { in: owners.map((owner) => owner.walletId) } },
    }),
  });
  const recovery = (hooks = {}) =>
    new BidRuntimeRecovery(ledger, redis, prefix, {
      assertOffline: async () => {},
      ...hooks,
    });
  const input = (fingerprint: string) => ({
    idempotencyKey: randomUUID(),
    reportFingerprint: fingerprint,
    operator: 'synthetic-operator',
    reason: 'Approved isolated restart recovery test.',
  });
  return {
    prefix,
    lot,
    lastIntent,
    lastStream,
    balances,
    recovery,
    input,
    oldMarker,
  };
}

it('dry-run validates durable events without moving funds or rebinding the runtime', async () => {
  const f = await fixture(),
    before = await f.balances();
  const report = await f.recovery().audit();
  expect(report.acceptedCount).toBe(2);
  expect(report.activeHoldCount).toBe(1);
  expect(report.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
  expect(await f.balances()).toEqual(before);
});
it('resumes exact preserved state once, with an immutable recovery receipt and audit', async () => {
  const f = await fixture(),
    before = await f.balances();
  const recovery = f.recovery(),
    report = await recovery.audit(),
    command = f.input(report.fingerprint);
  await recovery.apply(command);
  await recovery.apply(command);
  expect(await f.balances()).toEqual(before);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(1);
  const resumed = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(resumed);
  await resumed.start();
  expect((await resumed.snapshot(null, f.lot.id)).currentPriceKobo).toBe(
    300000,
  );
});
it('refuses a missing immutable stream event without releasing the winning reservation', async () => {
  const f = await fixture(),
    before = await f.balances();
  await redis.xDel(f.prefix + 'accepted', f.lastStream);
  await expect(f.recovery().audit()).rejects.toThrow();
  expect(await f.balances()).toEqual(before);
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
});
it('refuses a changed funded proof even when stream and receipt counts still match', async () => {
  const f = await fixture(),
    report = await f.recovery().audit(),
    before = await f.balances();
  const raw = await redis.get(f.prefix + 'proof:' + f.lastIntent);
  if (!raw) throw Error('Synthetic proof missing');
  const proof = JSON.parse(raw) as Record<string, unknown>;
  proof.maxKobo = 1;
  await redis.set(f.prefix + 'proof:' + f.lastIntent, JSON.stringify(proof));
  await expect(
    f.recovery().apply(f.input(report.fingerprint)),
  ).rejects.toThrow();
  expect(await f.balances()).toEqual(before);
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
});
it('keeps uncertain prepared funds fenced for separate review', async () => {
  const f = await fixture(true),
    before = await f.balances();
  await expect(f.recovery().audit()).rejects.toThrow();
  expect(await f.balances()).toEqual(before);
});
it('preserves an empty scheduled launch for the normal worker to resume', async () => {
  const f = await fixture();
  const launching = await ledger.db.lot.create({
    data: {
      title: 'Empty launch',
      description: 'Synthetic',
      lotNumber: randomUUID(),
      categoryId: f.lot.categoryId,
      locationId: f.lot.locationId,
      condition: 'open_box',
      retailPriceKobo: 1000000n,
      startPriceKobo: 50000n,
      status: 'scheduled',
      startAt: new Date(Date.now() - 1000),
      endAt: new Date(Date.now() + 600000),
      preBidsLaunching: true,
    },
  });
  const before = await f.balances();
  try {
    const report = await f.recovery().audit();
    await f.recovery().apply(f.input(report.fingerprint));
    expect(await f.balances()).toEqual(before);
    expect(
      (await ledger.db.lot.findUniqueOrThrow({ where: { id: launching.id } }))
        .preBidsLaunching,
    ).toBe(true);
  } finally {
    await ledger.db.lot.update({
      where: { id: launching.id },
      data: { preBidsLaunching: false },
    });
  }
});
it('rejects a launch flag on an already bid auction', async () => {
  const f = await fixture();
  await ledger.db.lot.update({
    where: { id: f.lot.id },
    data: { preBidsLaunching: true },
  });
  try {
    await expect(f.recovery().audit()).rejects.toThrow();
  } finally {
    await ledger.db.lot.update({
      where: { id: f.lot.id },
      data: { preBidsLaunching: false },
    });
  }
});
it('does not recover across an unfinished purchase barrier', async () => {
  const f = await fixture();
  await redis.set(
    f.prefix + 'purchase:' + f.lot.id,
    JSON.stringify({ id: randomUUID() }),
  );
  await expect(f.recovery().audit()).rejects.toThrow();
});
it('preserves a completed Buy Now marker only when its paid invoice, debit and released holds verify', async () => {
  const f = await fixture(false, true),
    before = await f.balances();
  const report = await f.recovery().audit();
  expect(report.activeHoldCount).toBe(0);
  await f.recovery().apply(f.input(report.fingerprint));
  expect(await f.balances()).toEqual(before);
  expect(
    (await ledger.db.lot.findUniqueOrThrow({ where: { id: f.lot.id } })).status,
  ).toBe('closed');
});
it('refuses a sold marker whose durable completion no longer matches', async () => {
  const f = await fixture(false, true),
    before = await f.balances();
  await ledger.db.purchase.updateMany({
    where: { lotId: f.lot.id },
    data: { holdsReleasedAt: null },
  });
  await expect(f.recovery().audit()).rejects.toThrow();
  expect(await f.balances()).toEqual(before);
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
});
it('serializes simultaneous exact operator retries without duplicating the recovery audit', async () => {
  const f = await fixture(),
    report = await f.recovery().audit(),
    command = f.input(report.fingerprint),
    before = await f.balances();
  await Promise.all([f.recovery().apply(command), f.recovery().apply(command)]);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(1);
  expect(await f.balances()).toEqual(before);
});
it('rejects a competing operator key without leaving a new fence after a successful recovery', async () => {
  const f = await fixture(),
    report = await f.recovery().audit();
  const results = await Promise.allSettled([
    f.recovery().apply(f.input(report.fingerprint)),
    f.recovery().apply(f.input(report.fingerprint)),
  ]);
  expect(
    results.filter((result) => result.status === 'fulfilled'),
  ).toHaveLength(1);
  expect(await redis.get(f.prefix + 'recovery')).toBeNull();
  const resumed = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(resumed);
  await resumed.start();
});
it('keeps startup paused after an interrupted Redis commit and safely resumes the same request', async () => {
  const f = await fixture(),
    before = await f.balances();
  const recovery = f.recovery({
    afterMarkerCommitted: async () => {
      throw Error('Synthetic crash');
    },
  });
  const report = await recovery.audit(),
    command = f.input(report.fingerprint);
  await expect(recovery.apply(command)).rejects.toThrow('Synthetic crash');
  const paused = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(paused);
  await expect(paused.start()).rejects.toThrow();
  await f.recovery().apply(command);
  expect(await f.balances()).toEqual(before);
});
it('blocks startup until a committed recovery fence is safely removed on retry', async () => {
  const f = await fixture();
  const recovery = f.recovery({
    afterDatabaseCommitted: async () => {
      throw Error('Synthetic finalisation crash');
    },
  });
  const report = await recovery.audit(),
    command = f.input(report.fingerprint);
  await expect(recovery.apply(command)).rejects.toThrow();
  const paused = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(paused);
  await expect(paused.start()).rejects.toThrow();
  await f.recovery().apply(command);
  const resumed = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(resumed);
  await resumed.start();
});
it('requires confirmed offline services and rejects idempotency-key reuse for another reason', async () => {
  const f = await fixture(),
    report = await f.recovery().audit(),
    command = f.input(report.fingerprint);
  const denied = new BidRuntimeRecovery(ledger, redis, f.prefix, {
    assertOffline: async () => {
      throw Error('Services still running');
    },
  });
  await expect(denied.apply(command)).rejects.toThrow('Services still running');
  await f.recovery().apply(command);
  await expect(
    f.recovery().apply({
      ...command,
      reason: 'Different recovery request must be rejected.',
    }),
  ).rejects.toThrow();
});
it('resumes by itself after a verified restart, once, with an audit and unchanged funds', async () => {
  const f = await fixture(),
    before = await f.balances();
  const started = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(started);
  await started.start();
  expect((await started.snapshot(null, f.lot.id)).currentPriceKobo).toBe(
    300000,
  );
  expect(await f.balances()).toEqual(before);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(1);
  expect(await redis.get(f.prefix + 'recovery')).toBeNull();
  expect(
    await ledger.db.staffActivityEvent.count({
      where: { kind: 'bidding.resumed', sourceKey: { contains: f.prefix } },
    }),
  ).toBe(1);
  // A later start on the same Redis process is an ordinary start.
  const again = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(again);
  await again.start();
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(1);
});
it('stays paused when restart state does not verify, and keeps retrying safely from maintenance', async () => {
  const f = await fixture(),
    before = await f.balances();
  await redis.xDel(f.prefix + 'accepted', f.lastStream);
  const paused = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(paused);
  await expect(paused.start()).rejects.toThrow();
  // A brief pause is not reported; one lasting a minute is, once.
  expect(
    await ledger.db.staffActivityEvent.count({
      where: { kind: 'bidding.paused', sourceKey: { contains: f.prefix } },
    }),
  ).toBe(0);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  try {
    await expect(paused.maintain()).rejects.toThrow();
    await expect(paused.maintain()).rejects.toThrow();
  } finally {
    clock.mockRestore();
  }
  // Admins are told once, not on every retry.
  expect(
    await ledger.db.staffActivityEvent.count({
      where: { kind: 'bidding.paused', sourceKey: { contains: f.prefix } },
    }),
  ).toBe(1);
  expect(await f.balances()).toEqual(before);
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
  expect(
    (
      await ledger.db.bidEngineRuntime.findUniqueOrThrow({
        where: { namespace: f.prefix },
      })
    ).redisRunId,
  ).toBe('a'.repeat(40));
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(0);
});
it('waits longer between repeated failed starts, tells staff, and resumes by itself once the state is correct', async () => {
  expect([0, 1, 2, 3, 4, 5, 6, 50].map(bidStartRetryMs)).toEqual([
    0, 1000, 2000, 4000, 8000, 15000, 15000, 15000,
  ]);
  const f = await fixture(),
    before = await f.balances();
  // An event Redis has and the database does not, as after an incomplete
  // clean-up: the 2026-12-15 outage.
  const extra = await redis.xAdd(f.prefix + 'accepted', '*', {
    intentId: randomUUID(),
  });
  const audits = vi.spyOn(BidRuntimeRecovery.prototype, 'audit');
  const paused = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(paused);
  expect(paused.systemPausedSince()).toBeNull();
  await expect(paused.start()).rejects.toThrow();
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    expect(audits).toHaveBeenCalledTimes(1);
    expect(paused.systemPausedSince()).toBeNull();
    // Pings inside the wait are refused without reading the bid state.
    for (let i = 0; i < 5; i++)
      await expect(paused.maintain()).rejects.toThrow('Bidding is unavailable');
    expect(audits).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(start + 1100);
    await expect(paused.maintain()).rejects.toThrow();
    expect(audits).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(start + 2200);
    await expect(paused.maintain()).rejects.toThrow('Bidding is unavailable');
    expect(audits).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(start + 12_000);
    expect(paused.systemPausedSince()).toBeInstanceOf(Date);
    // A clock set backwards never blocks a retry.
    clock.mockReturnValue(start - 60_000);
    await expect(paused.maintain()).rejects.toThrow();
    expect(audits).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    audits.mockRestore();
  }
  await redis.xDel(f.prefix + 'accepted', extra);
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
  try {
    await paused.maintain();
  } finally {
    later.mockRestore();
  }
  expect(paused.systemPausedSince()).toBeNull();
  expect((await paused.snapshot(null, f.lot.id)).currentPriceKobo).toBe(300000);
  expect(await f.balances()).toEqual(before);
});
it('reports a pause from the moment Redis drops, and clears it only after a complete start', async () => {
  const f = await fixture();
  const engine = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(engine);
  await engine.start();
  const inner = engine as unknown as {
    redis: { destroy(): void };
    loadOpenLots(): Promise<void>;
  };
  inner.redis.destroy();
  const dropped = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(dropped + 11_000);
  const load = vi
    .spyOn(inner, 'loadOpenLots')
    .mockRejectedValueOnce(Error('Synthetic last step failure'));
  try {
    const since = engine.systemPausedSince();
    expect(since).toBeInstanceOf(Date);
    // The last step fails: still the same pause, and the wait applies.
    await expect(engine.maintain()).rejects.toThrow();
    expect(engine.systemPausedSince()).toEqual(since);
    await expect(engine.maintain()).rejects.toThrow('Bidding is unavailable');
    clock.mockReturnValue(dropped + 13_000);
    await engine.maintain();
    expect(engine.systemPausedSince()).toBeNull();
  } finally {
    clock.mockRestore();
    load.mockRestore();
  }
});
it('keeps uncertain prepared funds paused on every maintenance retry', async () => {
  const f = await fixture(true);
  const paused = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(paused);
  // Uncertain prepared funds: refused.
  await expect(paused.start()).rejects.toThrow();
  await expect(paused.maintain()).rejects.toThrow();
  expect(await redis.get(f.prefix + 'runtime')).toBe(f.oldMarker);
});
it('finishes an interrupted automatic recovery on the next start instead of waiting for a person', async () => {
  const f = await fixture(),
    before = await f.balances();
  // The same key the engine derives for this Redis process.
  const runId = /^run_id:(\w+)/m.exec(await redis.info('server'))?.[1];
  const hex = createHash('sha256')
    .update(JSON.stringify(['auto-recovery', f.prefix, runId]))
    .digest('hex');
  const key = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const report = await f.recovery().audit();
  await expect(
    f
      .recovery({
        afterMarkerCommitted: async () => {
          throw Error('Synthetic crash after the fence');
        },
      })
      .apply({
        idempotencyKey: key,
        reportFingerprint: report.fingerprint,
        operator: 'automatic startup check',
        reason:
          'Redis restarted with its durable data intact; the preserved bid state matched the database exactly.',
      }),
  ).rejects.toThrow('Synthetic crash');
  expect(await redis.get(f.prefix + 'recovery')).toBe(key);
  const resumed = new BidService(ledger, { prefix: f.prefix, enabled: true });
  services.push(resumed);
  await resumed.start();
  expect(await redis.get(f.prefix + 'recovery')).toBeNull();
  expect((await resumed.snapshot(null, f.lot.id)).currentPriceKobo).toBe(
    300000,
  );
  expect(await f.balances()).toEqual(before);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: f.prefix, action: 'bid.runtime.recovered' },
    }),
  ).toBe(1);
});
