import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  ledgerEntrySchema,
  ledgerIntegritySchema,
  ledgerPageSchema,
  ledgerSummarySchema,
  walletFreezeResultSchema,
  walletPageSchema,
  serviceAuthorization,
} from '@auction-ng/shared';
import { seedWalletDemo } from '../prisma/wallet-demo-seed';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { BuyerStatsService } from '../src/buyers/buyer-stats';
import { WalletFrozenError } from '../src/ledger/ledger-errors';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Finance › Wallets and ledger and one buyer's wallet (owner mockups,
// 2026-12-03). Every journal gets a number and the balances after it in the
// same transaction; the hourly checks catch a broken cache or journal.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
let admin: Who, finance: Who, support: Who, manager: Who, intake: Who;
let kelechi: { userId: string; walletId: string };
let other: { userId: string; walletId: string };
const paystackRef = 'T' + randomInt(100_000_000, 999_999_999);

beforeAll(async () => {
  const url = process.env.WALLET_LEDGER_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated wallet ledger database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  admin = await person('admin');
  finance = await person('finance');
  support = await person('support');
  manager = await person('manager');
  intake = await person('intake');
  kelechi = await buyer('Kelechi Uba', 710_021);
  other = await buyer('Adaeze Okafor', 710_022);
  const k = kelechi.walletId;
  await ledger.topup({
    walletId: k,
    amountKobo: 50_000_000n,
    idempotencyKey: topupKey(paystackRef),
    reference: topupKey(paystackRef),
  });
  // Two bid holds (₦90,000 and ₦4,600 max), one released, one withdrawal.
  await ledger.hold({
    ...command(k, `bid:reserve:${randomUUID()}`),
    holdId: randomUUID(),
    amountKobo: 10_483_500n,
  });
  const released = randomUUID();
  await ledger.hold({
    ...command(k, `bid:reserve:${randomUUID()}`),
    holdId: released,
    amountKobo: 1_425_750n,
  });
  await ledger.releaseHold({
    ...command(k, `bid:release:${randomUUID()}`),
    holdId: released,
  });
  await ledger.hold({
    ...command(k, `bid:reserve:${randomUUID()}`),
    holdId: randomUUID(),
    amountKobo: 566_425n,
  });
  await ledger.topup({
    ...command(other.walletId, topupKey('T' + randomInt(1e8, 9e8))),
    amountKobo: 2_000_000n,
  });
}, 60_000);
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

const command = (walletId: string, reference: string) => ({
  walletId,
  idempotencyKey: reference,
  reference,
});

async function buyer(name: string, number: number) {
  const email = `${randomUUID()}@example.test`;
  const user = await ledger.db.user.create({
    data: {
      name,
      buyerNumber: number,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
    },
  });
  return { userId: user.id, walletId: (await ledger.openWallet(user.id)).id };
}

async function person(role: string): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const phone = `+234803${randomInt(1000000, 9999999)}`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: `Test ${role} ${randomUUID().slice(0, 4)}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      phoneHash: hashPii(phone, 'phone'),
      phoneCiphertext: encryptPii(phone, 'phone'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
    },
  });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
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
  await confirmStaffFixture(ledger.db, user.id);
  return { token, device, userId: user.id };
}

async function call(who: Who, path: string, method = 'GET') {
  const response = await fetch(`${base}/admin/finance/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
    },
  });
  return { status: response.status, json: (await response.json()) as unknown };
}
const list = async (who: Who, query = '') => {
  const r = await call(who, `ledger${query ? '?' + query : ''}`);
  expect(r.status).toBe(200);
  return ledgerPageSchema.parse(r.json);
};
const runChecks = async () => {
  const r = await call(admin, 'ledger/integrity/run', 'POST');
  expect(r.status).toBe(200);
  return ledgerIntegritySchema.parse(r.json);
};

describe('journals and cached balances', () => {
  it('records a number, type and the balances after every journal, in step with the entries', async () => {
    const rows = await ledger.db.$queryRaw<
      {
        wallet_id: string;
        kind: string;
        made_by: string;
        available_after: bigint;
        held_after: bigint;
      }[]
    >`SELECT wallet_id::text, kind, made_by, available_after_kobo AS available_after,
        held_after_kobo AS held_after
      FROM ledger_journals WHERE wallet_id = ${kelechi.walletId}::uuid ORDER BY seq`;
    expect(rows.map((r) => [r.kind, r.made_by])).toEqual([
      ['topup', 'paystack'],
      ['hold', 'bid_engine'],
      ['hold', 'bid_engine'],
      ['release', 'bid_engine'],
      ['hold', 'bid_engine'],
    ]);
    const last = rows.at(-1);
    const live = await ledger.balances(kelechi.walletId);
    expect(last?.available_after).toBe(live.availableKobo);
    expect(last?.held_after).toBe(live.heldKobo);
    const [cache] = await ledger.db.$queryRaw<
      { available_kobo: bigint; held_kobo: bigint }[]
    >`SELECT available_kobo, held_kobo FROM wallet_balances WHERE wallet_id = ${kelechi.walletId}::uuid`;
    expect(cache).toEqual({
      available_kobo: live.availableKobo,
      held_kobo: live.heldKobo,
    });
  });

  it('counts a replayed request once and records the replay', async () => {
    const before = await ledger.db.ledgerJournal.count();
    const replays = await ledger.db.ledgerReplay.count();
    await ledger.topup({
      walletId: kelechi.walletId,
      amountKobo: 50_000_000n,
      idempotencyKey: topupKey(paystackRef),
      reference: topupKey(paystackRef),
    });
    expect(await ledger.db.ledgerJournal.count()).toBe(before);
    expect(await ledger.db.ledgerReplay.count()).toBe(replays + 1);
  });

  it('refreshes the float from the cached balances', async () => {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    const r = await fetch(`${base}/internal/finance/ledger/float`, {
      method: 'POST',
      headers: secret
        ? {
            Authorization: await serviceAuthorization(
              secret,
              '/internal/finance/ledger/float',
            ),
          }
        : {},
    });
    if (!secret) {
      expect(r.status).toBe(401);
      return;
    }
    expect(r.status).toBe(200);
    const summary = ledgerSummarySchema.parse(
      (await call(finance, 'ledger/summary')).json,
    );
    const [sum] = await ledger.db.$queryRaw<{ a: bigint; h: bigint }[]>`
      SELECT coalesce(sum(available_kobo), 0)::bigint AS a, coalesce(sum(held_kobo), 0)::bigint AS h
      FROM wallet_balances`;
    expect(BigInt(summary.float.availableKobo)).toBe(sum?.a);
    expect(BigInt(summary.float.heldKobo)).toBe(sum?.h);
  });

  it('refuses the worker calls without the maintenance token', async () => {
    for (const path of ['float', 'integrity'])
      expect(
        (
          await fetch(`${base}/internal/finance/ledger/${path}`, {
            method: 'POST',
            headers: { Authorization: 'Bearer wrong' },
          })
        ).status,
      ).toBe(401);
  });
});

describe('Wallets and ledger page', () => {
  it('shows the cards from the cached balances when no float is saved yet', async () => {
    const r = await call(finance, 'ledger/summary');
    expect(r.status).toBe(200);
    const s = ledgerSummarySchema.parse(r.json);
    expect(s.wallets.withMoney).toBeGreaterThanOrEqual(2);
    expect(s.canRunChecks).toBe(false);
    expect(
      ledgerSummarySchema.parse((await call(admin, 'ledger/summary')).json)
        .canRunChecks,
    ).toBe(true);
  });

  it('lists today’s entries newest first with signed amounts and the balance after', async () => {
    const page = await list(finance);
    expect(page.period).toBe('today');
    expect(page.total).toEqual({ count: 6, capped: false });
    const mine = page.items.filter((i) => i.wallet?.id === kelechi.walletId);
    expect(mine.map((i) => [i.kind, i.amountKobo])).toEqual([
      ['hold', -566_425],
      ['release', 1_425_750],
      ['hold', -1_425_750],
      ['hold', -10_483_500],
      ['topup', 50_000_000],
    ]);
    expect(mine[0]).toMatchObject({
      availableAfterKobo: 50_000_000 - 10_483_500 - 566_425,
      madeBy: { kind: 'bid_engine', label: 'Bid engine' },
      wallet: {
        number: 'W-710021',
        buyer: { name: 'Kelechi Uba', number: 'B-710021' },
      },
    });
    const seqs = page.items.map((i) => Number(i.number.slice(3)));
    expect([...seqs].sort((a, b) => b - a)).toEqual(seqs);
  });

  it('filters by several types, amount range and maker', async () => {
    const holds = await list(finance, 'types=hold,release');
    expect(new Set(holds.items.map((i) => i.kind))).toEqual(
      new Set(['hold', 'release']),
    );
    const big = await list(finance, 'minKobo=1000000&maxKobo=20000000');
    expect(big.items.map((i) => Math.abs(i.amountKobo)).sort()).toEqual(
      [1_425_750, 1_425_750, 10_483_500, 2_000_000].sort(),
    );
    const paystack = await list(finance, 'madeBy=paystack');
    expect(paystack.items.every((i) => i.kind === 'topup')).toBe(true);
    expect(
      (await list(finance, 'period=custom&from=2020-01-01&to=2020-01-31'))
        .items,
    ).toHaveLength(0);
  });

  it('searches a buyer name, buyer or wallet number, entry number, ID and Paystack reference', async () => {
    const byName = await list(finance, 'q=kelechi');
    expect(byName.items).toHaveLength(5);
    expect((await list(finance, 'q=W-710021')).items).toHaveLength(5);
    expect((await list(finance, 'q=B-710022')).items).toHaveLength(1);
    expect((await list(finance, `q=${kelechi.walletId}`)).items.length).toBe(5);
    const first = byName.items[0];
    expect(first).toBeDefined();
    const byNumber = await list(finance, `q=${first?.number ?? ''}`);
    expect(byNumber.items.map((i) => i.id)).toEqual([first?.id]);
    expect((await list(finance, `q=${first?.id ?? ''}`)).items).toHaveLength(1);
    const paid = await list(finance, `q=${paystackRef}`);
    expect(paid.items.map((i) => i.kind)).toEqual(['topup']);
    expect((await list(finance, 'q=nobody-here')).items).toHaveLength(0);
  });

  it('pages with Newer and Older cursors without gaps or repeats', async () => {
    const all = await list(finance, 'period=all');
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(
        finance,
        `period=all${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(...page.items.map((i) => i.id));
      cursor = page.olderCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(all.total.count);
    expect(all.newerCursor).toBeNull();
  });

  it('opens an entry with both sides balanced and the request key', async () => {
    const [row] = (await list(finance, 'types=hold&q=kelechi')).items;
    const r = await call(finance, `ledger/entries/${row?.id ?? ''}`);
    expect(r.status).toBe(200);
    const entry = ledgerEntrySchema.parse(r.json);
    expect(entry.totals.debitKobo).toBe(entry.totals.creditKobo);
    expect(entry.totals.debitKobo).toBe(566_425);
    expect(entry.lines.map((l) => l.account)).toEqual(
      expect.arrayContaining([
        'Kelechi Uba wallet, available (owed to buyer)',
        'Kelechi Uba wallet, held for bids (owed to buyer)',
      ]),
    );
    expect(entry.requestKey).toMatch(/^bid:reserve:/);
    expect((await call(finance, 'ledger/entries/LE-1')).status).toBe(404);
  });

  it('refuses bad filters', async () => {
    expect((await call(finance, 'ledger?colour=red')).status).toBe(400);
    expect((await call(finance, 'ledger?cursor=nonsense')).status).toBe(400);
    expect((await call(finance, 'ledger?types=bonus')).status).toBe(400);
    expect(
      (
        await call(
          finance,
          'ledger?period=custom&from=2024-01-01&to=2026-01-01',
        )
      ).status,
    ).toBe(400);
  });
});

describe('one buyer’s wallet', () => {
  it('shows Kelechi Uba’s balances, holds with the formula total and the 30-day top-ups', async () => {
    const r = await call(finance, `wallets/${kelechi.walletId}`);
    expect(r.status).toBe(200);
    const w = walletPageSchema.parse(r.json);
    expect(w).toMatchObject({
      number: 'W-710021',
      buyer: { name: 'Kelechi Uba', number: 'B-710021' },
      frozen: null,
      availableKobo: 50_000_000 - 10_483_500 - 566_425,
      heldKobo: 11_049_925,
      toppedUp30d: { kobo: 50_000_000, count: 1 },
      can: { freeze: true, unfreeze: false, correct: false },
    });
    expect(w.holds.reduce((a, h) => a + h.amountKobo, 0)).toBe(w.heldKobo);
    // The buyer ID opens the same wallet (link from the buyer page).
    expect(
      walletPageSchema.parse(
        (await call(finance, `wallets/${kelechi.userId}`)).json,
      ).id,
    ).toBe(kelechi.walletId);
    const entries = ledgerPageSchema.parse(
      (await call(finance, `wallets/${kelechi.walletId}/entries`)).json,
    );
    expect(entries.items).toHaveLength(5);
    expect(entries.items.every((i) => i.wallet?.id === kelechi.walletId)).toBe(
      true,
    );
    expect((await call(finance, `wallets/${randomUUID()}`)).status).toBe(404);
  });
});

describe('who can see what', () => {
  it('lets support and ops managers read one wallet but not the ledger', async () => {
    for (const who of [support, manager]) {
      expect((await call(who, `wallets/${kelechi.walletId}`)).status).toBe(200);
      expect(
        (await call(who, `wallets/${kelechi.walletId}/entries`)).status,
      ).toBe(200);
      expect((await call(who, 'ledger')).status).toBe(403);
      expect((await call(who, 'ledger/summary')).status).toBe(403);
      expect((await call(who, 'ledger/integrity/run', 'POST')).status).toBe(
        403,
      );
    }
    const w = walletPageSchema.parse(
      (await call(support, `wallets/${kelechi.walletId}`)).json,
    );
    expect(w.can.export).toBe(false);
  });

  it('keeps intake staff out and only lets an admin run the checks', async () => {
    expect((await call(intake, `wallets/${kelechi.walletId}`)).status).toBe(
      403,
    );
    expect((await call(intake, 'ledger')).status).toBe(403);
    expect((await call(finance, 'ledger/integrity/run', 'POST')).status).toBe(
      403,
    );
  });
});

async function post(who: Who, path: string, body: unknown) {
  const response = await fetch(`${base}/admin/finance/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: (await response.json()) as unknown };
}
const freezeBody = (reason = 'Disputed card top-up under review') => ({
  reason,
  idempotencyKey: randomUUID(),
});
const page = async (who: Who, walletId: string) => {
  const r = await call(who, `wallets/${walletId}`);
  expect(r.status).toBe(200);
  return walletPageSchema.parse(r.json);
};
const holdFor = (
  walletId: string,
  amountKobo: bigint,
  holdId: string = randomUUID(),
) =>
  ledger.hold({
    ...command(walletId, `bid:reserve:${randomUUID()}`),
    holdId,
    amountKobo,
  });

/** A withdrawal waiting for review or queued, with its money held. */
async function pendingWithdrawal(
  who: { userId: string; walletId: string },
  status: 'review' | 'queued',
  totalKobo: bigint,
) {
  const session = await ledger.db.authSession.create({
    data: {
      userId: who.userId,
      client: 'web',
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${randomUUID()}`, 'auth-device'),
      accessHash: hashPii(randomUUID(), 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 3600000),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  const current = await ledger.db.withdrawalBank.findFirst({
    where: { userId: who.userId, isCurrent: true },
  });
  const bank =
    current ??
    (await ledger.db.withdrawalBank.create({
      data: {
        userId: who.userId,
        accountHash: randomBytes(32).toString('hex'),
        detailsCiphertext: encryptPii(
          JSON.stringify({
            bankCode: '058',
            accountNumber: '0123454410',
            accountName: 'TEST BUYER',
            bankName: 'GTBank',
            firstName: 'Test',
            lastName: 'Buyer',
          }),
          'withdrawal-bank',
        ),
        status: 'verified',
        verifiedAt: new Date(),
      },
    }));
  const holdId = randomUUID();
  const id = randomUUID();
  await ledger.hold({
    ...command(who.walletId, `withdraw:hold:${id}`),
    holdId,
    amountKobo: totalKobo,
  });
  return ledger.db.withdrawal.create({
    data: {
      id,
      holdId,
      userId: who.userId,
      walletId: who.walletId,
      bankId: bank.id,
      sessionId: session.id,
      requestKey: randomUUID(),
      requestHash: '0'.repeat(64),
      reference: 'freeze-test-' + randomUUID(),
      amountKobo: totalKobo,
      feeKobo: 0n,
      levyKobo: 0n,
      totalKobo,
      status,
      reviewRequired: status === 'review',
      passwordSnapshot: 'synthetic',
      codeHash: '0'.repeat(64),
      codeCiphertext: encryptPii('synthetic', 'withdrawal-code'),
      expiresAt: new Date(Date.now() + 300_000),
      confirmedAt: new Date(),
    },
  });
}

// Wallets and ledger part 2 (2026-12-04): freezing a wallet stops new holds
// and wallet charges under the wallet lock; money already committed settles.
describe('freezing a wallet', () => {
  let b: { userId: string; walletId: string };
  let existingHold = '';
  let secondHold = '';
  beforeAll(async () => {
    b = await buyer('Tunde Bakare', 710_031);
    await ledger.topup({
      ...command(b.walletId, topupKey('T' + randomInt(1e8, 9e8))),
      amountKobo: 10_000_000n,
    });
    existingHold = randomUUID();
    secondHold = randomUUID();
    await holdFor(b.walletId, 1_000_000n, existingHold);
    await holdFor(b.walletId, 500_000n, secondHold);
  });

  it('lets finance freeze; support, managers and intake can’t', async () => {
    for (const who of [support, manager, intake])
      expect(
        (await post(who, `wallets/${b.walletId}/freeze`, freezeBody())).status,
      ).toBe(403);
    expect((await page(support, b.walletId)).can).toMatchObject({
      freeze: false,
      unfreeze: false,
    });
    const before = await page(finance, b.walletId);
    expect(before.frozen).toBeNull();
    expect(before.can).toMatchObject({ freeze: true, unfreeze: false });
    expect(
      (
        await post(finance, `wallets/${b.walletId}/freeze`, {
          reason: 'short',
          idempotencyKey: randomUUID(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post(finance, `wallets/${b.walletId}/freeze`, {
          ...freezeBody(),
          extra: 1,
        })
      ).status,
    ).toBe(400);
  });

  it('freezes once, replays the same request and refuses a second freeze', async () => {
    const body = freezeBody();
    const first = await post(finance, `wallets/${b.walletId}/freeze`, body);
    expect(first.status).toBe(200);
    const result = walletFreezeResultSchema.parse(first.json);
    const again = await post(finance, `wallets/${b.walletId}/freeze`, body);
    expect(again.status).toBe(200);
    expect(walletFreezeResultSchema.parse(again.json)).toEqual(result);
    expect(
      (await post(admin, `wallets/${b.walletId}/freeze`, freezeBody())).status,
    ).toBe(409);
    // The same key on another wallet is not answered with this result.
    expect(
      (await post(finance, `wallets/${other.walletId}/freeze`, body)).status,
    ).not.toBe(200);
    expect(
      await ledger.db.walletFreeze.count({ where: { walletId: b.walletId } }),
    ).toBe(1);
    const shown = await page(finance, b.walletId);
    expect(shown.frozen).toMatchObject({
      reason: 'Disputed card top-up under review',
    });
    expect(shown.frozen?.by).toMatch(/^Test finance/);
    expect(shown.can).toMatchObject({ freeze: false, unfreeze: true });
    expect(
      await ledger.db.auditLog.count({
        where: {
          action: 'wallet.frozen',
          entityId: result.id,
          actorId: finance.userId,
        },
      }),
    ).toBe(1);
    const emails = await ledger.db.email.findMany({
      where: { userId: b.userId, templateKey: 'wallet-frozen-v1' },
    });
    expect(emails).toHaveLength(1);
    expect(JSON.stringify(emails[0])).not.toContain('Disputed card');
  });

  it('refuses new holds and wallet charges but storage', async () => {
    await expect(holdFor(b.walletId, 100_000n)).rejects.toBeInstanceOf(
      WalletFrozenError,
    );
    // Raising an existing hold is a new commitment too.
    await expect(
      holdFor(b.walletId, 2_000_000n, existingHold),
    ).rejects.toBeInstanceOf(WalletFrozenError);
    await expect(
      ledger.debit({
        ...command(b.walletId, `purchase:debit:${randomUUID()}`),
        amountKobo: 10_000n,
      }),
    ).rejects.toBeInstanceOf(WalletFrozenError);
    await expect(
      ledger.debit({
        ...command(b.walletId, `storage:wallet:${randomUUID()}`),
        amountKobo: 20_000n,
      }),
    ).resolves.toMatchObject({ operation: 'debit' });
  });

  it('still takes top-ups, releases, settles existing holds and records sent transfers', async () => {
    await expect(
      ledger.topup({
        ...command(b.walletId, topupKey('T' + randomInt(1e8, 9e8))),
        amountKobo: 30_000n,
      }),
    ).resolves.toMatchObject({ operation: 'topup' });
    await expect(
      ledger.captureHold({
        ...command(b.walletId, `close:${randomUUID()}`),
        holdId: existingHold,
        amountKobo: 900_000n,
      }),
    ).resolves.toMatchObject({ operation: 'capture' });
    await expect(
      ledger.releaseHold({
        ...command(b.walletId, `bid:release:${randomUUID()}`),
        holdId: secondHold,
      }),
    ).resolves.toMatchObject({ operation: 'release' });
    await expect(
      ledger.payout({
        ...command(b.walletId, `withdraw:pay:${randomUUID()}`),
        amountKobo: 10_000n,
      }),
    ).resolves.toMatchObject({ operation: 'payout' });
  });

  it('unfreezes with a reason, and bidding works again', async () => {
    expect(
      (await post(support, `wallets/${b.walletId}/unfreeze`, freezeBody()))
        .status,
    ).toBe(403);
    const r = await post(
      admin,
      `wallets/${b.walletId}/unfreeze`,
      freezeBody('Card issuer confirmed it'),
    );
    expect(r.status).toBe(200);
    expect(
      (await post(admin, `wallets/${b.walletId}/unfreeze`, freezeBody()))
        .status,
    ).toBe(409);
    const shown = await page(finance, b.walletId);
    expect(shown.frozen).toBeNull();
    expect(shown.can).toMatchObject({ freeze: true, unfreeze: false });
    await expect(holdFor(b.walletId, 100_000n)).resolves.toMatchObject({
      operation: 'hold',
    });
    expect(
      await ledger.db.email.count({
        where: { userId: b.userId, templateKey: 'wallet-unfrozen-v1' },
      }),
    ).toBe(1);
    const row = await ledger.db.walletFreeze.findFirstOrThrow({
      where: { walletId: b.walletId },
    });
    expect(row).toMatchObject({
      unfrozenById: admin.userId,
      unfreezeReason: 'Card issuer confirmed it',
    });
    // History can't be rewritten.
    await expect(
      ledger.db.walletFreeze.update({
        where: { id: row.id },
        data: { reason: 'Something else entirely' },
      }),
    ).rejects.toThrow();
  });

  it('stops withdrawals not yet sent and returns the money; a sent one is left alone', async () => {
    const w = await buyer('Ngozi Eze', 710_032);
    await ledger.topup({
      ...command(w.walletId, topupKey('T' + randomInt(1e8, 9e8))),
      amountKobo: 5_000_000n,
    });
    const review = await pendingWithdrawal(w, 'review', 1_000_000n);
    const queued = await pendingWithdrawal(w, 'queued', 2_000_000n);
    const sent = await pendingWithdrawal(w, 'queued', 500_000n);
    await ledger.db.withdrawal.update({
      where: { id: sent.id },
      data: { status: 'processing', attemptedAt: new Date() },
    });
    const r = await post(finance, `wallets/${w.walletId}/freeze`, freezeBody());
    expect(r.status).toBe(200);
    expect(walletFreezeResultSchema.parse(r.json).message).toMatch(
      /2 withdrawal requests were stopped/,
    );
    for (const id of [review.id, queued.id])
      expect(
        await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({
        status: 'rejected',
        returnedKobo: id === review.id ? 1_000_000n : 2_000_000n,
      });
    expect(
      await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: sent.id } }),
    ).toMatchObject({ status: 'processing' });
    expect(await ledger.balances(w.walletId)).toEqual({
      availableKobo: 4_500_000n,
      heldKobo: 500_000n,
    });
    expect(
      await ledger.db.auditLog.count({
        where: {
          action: 'withdrawal.stopped_by_freeze',
          actorId: finance.userId,
        },
      }),
    ).toBe(2);
  });

  it('serialises a freeze with bids racing it: each bid is either held before it or refused', async () => {
    const race = await buyer('Chidi Obi', 710_033);
    await ledger.topup({
      ...command(race.walletId, topupKey('T' + randomInt(1e8, 9e8))),
      amountKobo: 10_000_000n,
    });
    const bids = Array.from({ length: 12 }, () =>
      holdFor(race.walletId, 100_000n).then(
        () => 'held' as const,
        (e: unknown) =>
          e instanceof WalletFrozenError ? ('frozen' as const) : e,
      ),
    );
    const freeze = post(
      finance,
      `wallets/${race.walletId}/freeze`,
      freezeBody(),
    );
    const outcomes = await Promise.all(bids);
    expect((await freeze).status).toBe(200);
    expect(outcomes.every((o) => o === 'held' || o === 'frozen')).toBe(true);
    const held = outcomes.filter((o) => o === 'held').length;
    expect(
      await ledger.db.walletHold.count({
        where: { walletId: race.walletId, status: 'active' },
      }),
    ).toBe(held);
    expect((await ledger.balances(race.walletId)).heldKobo).toBe(
      BigInt(held) * 100_000n,
    );
    await expect(holdFor(race.walletId, 100_000n)).rejects.toBeInstanceOf(
      WalletFrozenError,
    );
  });
});

describe('integrity checks', () => {
  it('passes on a clean ledger and shows on the summary', async () => {
    const result = await runChecks();
    expect(result.checks.map((c) => [c.key, c.ok])).toEqual([
      ['balances', true],
      ['non_negative', true],
      ['journals', true],
      ['wins_invoiced', true],
      ['duplicates', true],
      ['paystack', true],
    ]);
    const s = ledgerSummarySchema.parse(
      (await call(finance, 'ledger/summary')).json,
    );
    expect(s.integrity?.ok).toBe(true);
  });

  it('fails on a broken cache and an unbalanced journal, and alerts finance', async () => {
    // Test database only: switch off the guards to break the data on purpose.
    const [entry] = await ledger.db.$queryRaw<{ id: string }[]>`
      SELECT e.id::text FROM ledger_entries e
      JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE t.wallet_id = ${other.walletId}::uuid AND e.side = 'credit' LIMIT 1`;
    expect(entry).toBeDefined();
    await ledger.db.$executeRawUnsafe(
      'ALTER TABLE ledger_entries DISABLE TRIGGER USER',
    );
    try {
      await ledger.db.$executeRaw`
        UPDATE ledger_entries SET amount_kobo = amount_kobo + 1 WHERE id = ${entry?.id}::uuid`;
      await ledger.db.$executeRaw`
        UPDATE wallet_balances SET available_kobo = available_kobo + 700
        WHERE wallet_id = ${kelechi.walletId}::uuid`;
      const result = await runChecks();
      expect(result.ok).toBe(false);
      const byKey = Object.fromEntries(result.checks.map((c) => [c.key, c]));
      expect(byKey.balances?.ok).toBe(false);
      expect(byKey.journals?.ok).toBe(false);
      expect(byKey.duplicates?.ok).toBe(true);
      expect(byKey.balances?.failed.join(' ')).toContain('W-710021');
      const s = ledgerSummarySchema.parse(
        (await call(finance, 'ledger/summary')).json,
      );
      expect(s.integrity?.ok).toBe(false);
      const alerts = await ledger.db.staffActivityEvent.findMany({
        where: { kind: 'ledger.integrity' },
      });
      expect(alerts).toHaveLength(1);
      // A second failing run the same day doesn't alert again.
      await runChecks();
      expect(
        await ledger.db.staffActivityEvent.count({
          where: { kind: 'ledger.integrity' },
        }),
      ).toBe(1);
    } finally {
      await ledger.db.$executeRaw`
        UPDATE ledger_entries SET amount_kobo = amount_kobo - 1 WHERE id = ${entry?.id}::uuid`;
      await ledger.db.$executeRaw`
        UPDATE wallet_balances SET available_kobo = available_kobo - 700
        WHERE wallet_id = ${kelechi.walletId}::uuid`;
      await ledger.db.$executeRawUnsafe(
        'ALTER TABLE ledger_entries ENABLE TRIGGER USER',
      );
    }
    expect((await runChecks()).ok).toBe(true);
  });
});

describe('integrity checks: missing entry numbers', () => {
  it('flags a journal posted without its read row', async () => {
    // Test database only: remove one read row the way an old API would leave
    // it, then put it back.
    const [row] = await ledger.db.$queryRaw<{ seq: bigint }[]>`
      SELECT seq FROM ledger_journals WHERE wallet_id = ${other.walletId}::uuid LIMIT 1`;
    expect(row).toBeDefined();
    await ledger.db.$executeRawUnsafe(
      'CREATE TABLE zz_kept_journal AS SELECT * FROM ledger_journals WHERE seq = ' +
        String(row?.seq),
    );
    await ledger.db.$executeRawUnsafe(
      'ALTER TABLE ledger_journals DISABLE TRIGGER USER',
    );
    try {
      await ledger.db
        .$executeRaw`DELETE FROM ledger_journals WHERE seq = ${row?.seq}`;
      const result = await runChecks();
      const journals = result.checks.find((c) => c.key === 'journals');
      expect(journals?.ok).toBe(false);
      expect(journals?.detail).toContain('no entry number');
    } finally {
      await ledger.db.$executeRawUnsafe(
        'INSERT INTO ledger_journals SELECT * FROM zz_kept_journal',
      );
      await ledger.db.$executeRawUnsafe('DROP TABLE zz_kept_journal');
      await ledger.db.$executeRawUnsafe(
        'ALTER TABLE ledger_journals ENABLE TRIGGER USER',
      );
    }
    expect((await runChecks()).ok).toBe(true);
  });
});

describe('wallet demo seed', () => {
  it('leaves Kelechi Uba as in the mockup, once, however often it runs', async () => {
    const id = await seedWalletDemo(ledger);
    const journals = await ledger.db.ledgerJournal.count();
    expect(await seedWalletDemo(ledger)).toBe(id);
    expect(await ledger.db.ledgerJournal.count()).toBe(journals);
    const w = walletPageSchema.parse(
      (await call(finance, `wallets/${id}`)).json,
    );
    expect(w).toMatchObject({
      buyer: { name: 'Kelechi Uba' },
      availableKobo: 26_240_000, // ₦262,400.00
      heldKobo: 11_049_925, // ₦110,499.25
    });
    expect(w.availableKobo + w.heldKobo).toBe(37_289_925); // ₦372,899.25
    expect(w.holds.map((h) => h.amountKobo).sort()).toEqual(
      [10_483_500, 566_425].sort(),
    );
    // The detail panel needs real links: the lot and standing on each hold,
    // and the Paystack reference with how the money came in.
    expect(w.holds.map((h) => [h.lot?.title, h.standing]).sort()).toEqual(
      [
        ['Binatone blender 1.5L', 'leading'],
        ['Tecno Camon 30, 256GB', 'leading'],
      ].sort(),
    );
    const page = ledgerPageSchema.parse(
      (await call(finance, `wallets/${id}/entries`)).json,
    );
    expect(page.items[0]?.reference).toMatchObject({
      text: 'PSK-7Y3A01',
      note: 'bank transfer',
    });
    expect((await runChecks()).ok).toBe(true);
  });
});

// Frozen wallet notices (2026-12-04): buyers learn their wallet is on hold,
// never the staff reason; staff with buyers.read see the sign.
describe('what buyers and staff see while a wallet is frozen', () => {
  async function buyerSession(userId: string) {
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    await ledger.db.authSession.create({
      data: {
        userId,
        client: 'web',
        buyerMfa: true,
        familyId: randomUUID(),
        deviceHash: hashPii(`web:${device}`, 'auth-device'),
        accessHash: hashPii(token, 'auth-token'),
        refreshHash: hashPii(randomUUID(), 'refresh'),
        accessExpiresAt: new Date(Date.now() + 3600000),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    return async () => {
      const response = await fetch(`${base}/wallet/status`, {
        headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': device },
      });
      return {
        status: response.status,
        json: (await response.json()) as unknown,
      };
    };
  }
  async function staffSees(userId: string) {
    const get = async (path: string) => {
      const response = await fetch(`${base}/admin/buyers${path}`, {
        headers: {
          Authorization: `Bearer ${support.token}`,
          'X-Device-Id': support.device,
        },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as Record<string, unknown>;
    };
    const detail = await get(`/${userId}`);
    const list = await get(`?q=${userId}`);
    const items = (list.items ?? []) as { id: string; walletFrozen: boolean }[];
    return {
      detail: detail.walletFrozen,
      row: items.find((item) => item.id === userId)?.walletFrozen,
    };
  }

  it('shows the hold to the buyer and staff, and clears it on unfreeze', async () => {
    const reason = 'Chargeback on card ending 4081 under review';
    const frozenBuyer = await buyer('Halima Yusuf', 710_041);
    const bystander = await buyer('Emeka Obi', 710_042);
    // The staff buyers list reads buyer_stats, filled by the stats worker.
    const stats = new BuyerStatsService(ledger.db);
    while ((await stats.refreshBatch(500)) > 0) {
      // until every marked buyer is recomputed
    }
    const status = await buyerSession(frozenBuyer.userId);
    const otherStatus = await buyerSession(bystander.userId);
    expect(await status()).toEqual({ status: 200, json: { frozen: false } });
    expect(await staffSees(frozenBuyer.userId)).toEqual({
      detail: false,
      row: false,
    });

    expect(
      (
        await post(
          finance,
          `wallets/${frozenBuyer.walletId}/freeze`,
          freezeBody(reason),
        )
      ).status,
    ).toBe(200);
    const shown = await status();
    expect(shown).toEqual({ status: 200, json: { frozen: true } });
    expect(JSON.stringify(shown.json)).not.toContain('4081');
    expect(await otherStatus()).toEqual({
      status: 200,
      json: { frozen: false },
    });
    // Support can read buyers but can't freeze; they still see the sign.
    expect(await staffSees(frozenBuyer.userId)).toEqual({
      detail: true,
      row: true,
    });

    expect(
      (
        await post(
          finance,
          `wallets/${frozenBuyer.walletId}/unfreeze`,
          freezeBody('Card issuer confirmed it'),
        )
      ).status,
    ).toBe(200);
    expect(await status()).toEqual({ status: 200, json: { frozen: false } });
    expect(await staffSees(frozenBuyer.userId)).toEqual({
      detail: false,
      row: false,
    });
  });

  it('refuses the status check without a buyer session', async () => {
    expect((await fetch(`${base}/wallet/status`)).status).toBe(401);
  });
});
