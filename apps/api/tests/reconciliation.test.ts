import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  lagosDay,
  lagosDayRange,
  quoteCardFunding,
  reconciliationDayDetailSchema,
  reconciliationDaysPageSchema,
  reconciliationResultSchema,
  shiftLagosDay,
} from '@auction-ng/shared';
import { ConflictException } from '@nestjs/common';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import type {
  PaymentProvider,
  VerifiedTransfer,
} from '../src/payments/payment-provider';
import { PaymentService } from '../src/payments/payment-service';
import { ReconciliationService } from '../src/reconciliation/reconciliation-service';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';

// Daily Paystack reconciliation (Finance part 4, owner 2026-12-03): what is
// matched, what is reported, who can act, and that applying a missing
// payment credits once however often or from however many tabs it's pressed.

let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
let admin: Who, admin2: Who, finance: Who, support: Who;

// A fake Paystack: payments and transfers, each on the moment it happened.
const charges = new Map<string, { at: Date; transfer: VerifiedTransfer }>();
const payouts = new Map<
  string,
  {
    at: Date;
    payout: {
      reference: string;
      recipientCode: string;
      amountKobo: number;
      feeKobo: number;
      currency: string;
      domain: string;
      status: string;
    };
  }
>();
let paystackDown = false;
const within = (at: Date, from: Date, to: Date) => at >= from && at < to;
const provider: PaymentProvider = {
  async initializeCard() {
    throw new Error('No checkout in reconciliation tests.');
  },
  verifySignature: () => false,
  async assignAccount() {},
  async getAccount() {
    return null;
  },
  async verifyTransfer(reference) {
    const hit = charges.get(reference);
    if (!hit) throw new Error('Unknown test payment');
    return hit.transfer;
  },
  async findTransfer(reference) {
    return charges.get(reference)?.transfer ?? null;
  },
  async listTransfers(from, to) {
    if (paystackDown) throw new Error('Paystack is down');
    return [...charges]
      .filter(
        ([, c]) => c.transfer.status === 'success' && within(c.at, from, to),
      )
      .map(([ref]) => ref);
  },
  async listPayouts(from, to) {
    if (paystackDown) throw new Error('Paystack is down');
    return [...payouts]
      .filter(([, p]) => within(p.at, from, to))
      .map(([ref]) => ref);
  },
  async verifyPayout(reference) {
    return payouts.get(reference)?.payout ?? null;
  },
};

// Each test uses its own past Lagos day, so days never overlap.
let nextDay = 1;
const freshDay = () => shiftLagosDay(lagosDay(), -nextDay++);
const noon = (day: string) =>
  new Date(lagosDayRange(day).from.getTime() + 12 * 3_600_000);

beforeAll(async () => {
  const url = process.env.RECONCILIATION_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated reconciliation database required.');
  process.env.RECONCILIATION_TOKEN = 'r'.repeat(40);
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
    paymentProvider: provider,
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  admin = await person('admin');
  admin2 = await person('admin');
  finance = await person('finance');
  support = await person('support');
});
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

async function person(role: string): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: `Test ${role} ${randomUUID().slice(0, 4)}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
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
  return { token, device, userId: user.id };
}
async function call(who: Who, path: string, body?: unknown) {
  const response = await fetch(`${base}/admin/finance/reconciliation/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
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
  body?: unknown,
) {
  const r = await call(who, path, body);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return shape.parse(r.json);
}
const check = (day: string, who = admin) =>
  ok(reconciliationResultSchema, who, 'check', {
    idempotencyKey: randomUUID(),
    day,
  });
const detail = (day: string, who = admin) =>
  ok(reconciliationDayDetailSchema, who, `days/${day}`);

/** A buyer with a wallet; their card top-up of ₦10,000 on `day`. */
async function cardTopup(day: string, credited: boolean) {
  const email = `${randomUUID()}@example.test`;
  const user = await ledger.db.user.create({
    data: {
      name: 'Chinedu Eze',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
    },
  });
  const wallet = await ledger.openWallet(user.id);
  const quote = quoteCardFunding(1_000_000, 'local');
  const reference = `auction-card-${randomUUID()}`;
  await ledger.db.payment.create({
    data: {
      userId: user.id,
      walletId: wallet.id,
      provider: 'paystack',
      providerRef: reference,
      amountKobo: 1_000_000n,
      feeKobo: BigInt(quote.feeKobo),
      creditKobo: BigInt(quote.creditKobo),
      fundingMethod: 'card',
      feePolicy: quote.feePolicy,
      cardType: 'local',
      initializationKey: randomUUID(),
      consentedAt: noon(day),
      createdAt: noon(day),
      status: credited ? 'credited' : 'pending',
      verifiedAt: credited ? noon(day) : null,
    },
  });
  if (credited)
    await ledger.topup({
      walletId: wallet.id,
      amountKobo: BigInt(quote.creditKobo),
      idempotencyKey: topupKey(reference),
      reference: topupKey(reference),
    });
  charges.set(reference, {
    at: noon(day),
    transfer: {
      reference,
      customerCode: 'CUS_test',
      amountKobo: 1_000_000,
      feeKobo: quote.feeKobo,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      channel: 'card',
      customerEmail: email,
      cardCountry: 'NG',
    },
  });
  return { user, wallet, reference, creditKobo: BigInt(quote.creditKobo) };
}

describe('checking a day', () => {
  it('a day where everything agrees is matched, with both sides totalled', async () => {
    const day = freshDay();
    await cardTopup(day, true);
    await cardTopup(day, true);
    expect((await check(day)).message).toBe(
      'Everything on this day matches Paystack.',
    );
    const d = await detail(day);
    expect(d.summary).toMatchObject({
      status: 'matched',
      paystackInCount: 2,
      paystackInKobo: 2_000_000,
      oursInKobo: 2_000_000,
      openExceptions: 0,
    });
    expect(d.exceptions).toEqual([]);
  });

  it('reports a credit Paystack has no record of, and an amount that differs', async () => {
    const day = freshDay();
    const ghost = await cardTopup(day, true);
    charges.delete(ghost.reference);
    const changed = await cardTopup(day, true);
    const hit = charges.get(changed.reference);
    if (hit) hit.transfer = { ...hit.transfer, amountKobo: 900_000 };
    await check(day);
    const d = await detail(day);
    expect(
      d.exceptions.map((e) => [e.reference, e.kind, e.canApply]).sort(),
    ).toEqual(
      [
        [ghost.reference, 'missing_paystack', false],
        [changed.reference, 'amount', false],
      ].sort(),
    );
    expect(d.summary?.openExceptions).toBe(2);
    // ₦10,000 in doubt for the ghost, ₦1,000 for the difference.
    expect(d.summary?.openKobo).toBe(1_100_000);
  });

  it('includes Buy Now, storage and withdrawal references Paystack reports', async () => {
    const day = freshDay();
    const base = {
      customerCode: 'CUS_test',
      amountKobo: 500_000,
      feeKobo: 7_500,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      channel: 'card',
    };
    const buy = `auction-buy-${randomUUID()}`;
    const storage = `auction-storage-${randomUUID()}`;
    const wd = 'wd_' + randomUUID().replaceAll('-', '');
    charges.set(buy, { at: noon(day), transfer: { ...base, reference: buy } });
    charges.set(storage, {
      at: noon(day),
      transfer: { ...base, reference: storage },
    });
    payouts.set(wd, {
      at: noon(day),
      payout: {
        reference: wd,
        recipientCode: 'RCP_x',
        amountKobo: 300_000,
        feeKobo: 1_000,
        currency: 'NGN',
        domain: 'test',
        status: 'success',
      },
    });
    await check(day);
    const d = await detail(day);
    expect(
      Object.fromEntries(d.exceptions.map((e) => [e.reference, e.source])),
    ).toEqual({ [buy]: 'buy_now', [storage]: 'storage', [wd]: 'withdrawal' });
    expect(d.summary).toMatchObject({
      paystackOutCount: 1,
      paystackOutKobo: 300_000,
    });
    // Money going out can't be "applied".
    const out = d.exceptions.find((e) => e.reference === wd);
    expect(out?.canApply).toBe(false);
    expect(
      (
        await call(admin, 'apply', {
          idempotencyKey: randomUUID(),
          id: out?.id,
        })
      ).status,
    ).toBe(409);
  });

  it('two checks of one day at once leave one set of rows', async () => {
    const day = freshDay();
    const t = await cardTopup(day, false);
    await Promise.all([check(day), check(day), check(day)]);
    expect(
      await ledger.db.reconciliationException.count({
        where: { reference: t.reference },
      }),
    ).toBe(1);
  });

  it('when Paystack can’t be read nothing changes', async () => {
    const day = freshDay();
    await cardTopup(day, false);
    paystackDown = true;
    try {
      const r = await call(admin, 'check', {
        idempotencyKey: randomUUID(),
        day,
      });
      expect(r.status).toBe(503);
    } finally {
      paystackDown = false;
    }
    expect((await detail(day)).summary).toBeNull();
  });

  it('a later check clears what was fixed meanwhile', async () => {
    const day = freshDay();
    const t = await cardTopup(day, false);
    await check(day);
    expect((await detail(day)).summary?.openExceptions).toBe(1);
    // The webhook arrives late.
    const payment = await ledger.db.payment.findFirstOrThrow({
      where: { providerRef: t.reference },
    });
    await ledger.topup({
      walletId: t.wallet.id,
      amountKobo: t.creditKobo,
      idempotencyKey: topupKey(t.reference),
      reference: topupKey(t.reference),
    });
    await ledger.db.payment.update({
      where: { id: payment.id },
      data: { status: 'credited', verifiedAt: new Date() },
    });
    await check(day);
    const d = await detail(day);
    expect(d.summary?.status).toBe('matched');
    expect(d.exceptions.map((e) => e.status)).toEqual(['cleared']);
  });
});

describe('applying a payment that never arrived', () => {
  it('credits the wallet once, however many tabs press it', async () => {
    const day = freshDay();
    const t = await cardTopup(day, false);
    await check(day);
    const [item] = (await detail(day)).exceptions;
    expect(item).toMatchObject({
      kind: 'missing_ours',
      canApply: true,
      buyer: { id: t.user.id, name: 'Chinedu Eze' },
    });
    // Finance can see it but not apply it.
    expect(
      (
        await call(finance, 'apply', {
          idempotencyKey: randomUUID(),
          id: item?.id,
        })
      ).status,
    ).toBe(403);
    const key = randomUUID();
    const results = await Promise.all([
      call(admin, 'apply', { idempotencyKey: key, id: item?.id }),
      call(admin, 'apply', { idempotencyKey: key, id: item?.id }),
      call(admin, 'apply', { idempotencyKey: randomUUID(), id: item?.id }),
      call(admin2, 'apply', { idempotencyKey: randomUUID(), id: item?.id }),
    ]);
    // Every answer is a success or "already dealt with"; never an error.
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(results.some((r) => r.status === 200)).toBe(true);
    expect(await ledger.balances(t.wallet.id)).toEqual({
      availableKobo: t.creditKobo,
      heldKobo: 0n,
    });
    expect(
      await ledger.db.ledgerTransaction.count({
        where: { walletId: t.wallet.id },
      }),
    ).toBe(1);
    const d = await detail(day);
    expect(d.exceptions[0]).toMatchObject({
      status: 'credited',
      canApply: false,
    });
    expect(d.summary?.status).toBe('matched');
    // Pressing it again later changes nothing.
    await call(admin, 'apply', { idempotencyKey: randomUUID(), id: item?.id });
    expect((await ledger.balances(t.wallet.id)).availableKobo).toBe(
      t.creditKobo,
    );
  });

  it('refuses when Paystack’s record doesn’t match, and credits nothing', async () => {
    const day = freshDay();
    const t = await cardTopup(day, false);
    await check(day);
    const [item] = (await detail(day)).exceptions;
    const hit = charges.get(t.reference);
    if (hit) hit.transfer = { ...hit.transfer, feeKobo: 1 };
    const r = await call(admin, 'apply', {
      idempotencyKey: randomUUID(),
      id: item?.id,
    });
    expect(r.status).toBe(409);
    expect((await ledger.balances(t.wallet.id)).availableKobo).toBe(0n);
    expect((await detail(day)).exceptions[0]?.status).toBe('open');
  });

  it('says so when the money arrived but a later step failed, so nobody pays it twice', async () => {
    const day = freshDay();
    const t = await cardTopup(day, false);
    await check(day);
    const [item] = (await detail(day)).exceptions;
    const service = app.get(ReconciliationService) as unknown as {
      payments: { applyProviderPayment(reference: string): Promise<void> };
    };
    const real = service.payments;
    // The credit lands, then (like a Buy Now whose deal closed) the rest fails.
    service.payments = {
      async applyProviderPayment(reference) {
        await real.applyProviderPayment(reference);
        throw new ConflictException('This deal has closed.');
      },
    };
    try {
      const r = await ok(reconciliationResultSchema, admin, 'apply', {
        idempotencyKey: randomUUID(),
        id: item?.id,
      });
      expect(r.message).toMatch(/money reached the buyer’s wallet/);
      expect(r.message).toMatch(/Don’t pay it again/);
    } finally {
      service.payments = real;
    }
    expect((await ledger.balances(t.wallet.id)).availableKobo).toBe(
      t.creditKobo,
    );
    expect((await detail(day)).exceptions[0]).toMatchObject({
      status: 'open',
      note: expect.stringMatching(/Don’t pay it again/),
    });
    // A repeat of the webhook path keeps the first credit time.
    const before = await ledger.db.payment.findFirstOrThrow({
      where: { providerRef: t.reference },
    });
    await app.get(PaymentService).applyProviderPayment(t.reference);
    const again = await ledger.db.payment.findFirstOrThrow({
      where: { providerRef: t.reference },
    });
    expect(again.verifiedAt).toEqual(before.verifiedAt);
    expect((await ledger.balances(t.wallet.id)).availableKobo).toBe(
      t.creditKobo,
    );
  });
});

describe('explaining and closing', () => {
  it('a day closes only when nothing is open, then stays frozen until an admin reopens it', async () => {
    const day = freshDay();
    const ghost = await cardTopup(day, true);
    charges.delete(ghost.reference);
    await check(day);
    const [item] = (await detail(day)).exceptions;
    const close = (who = admin) =>
      call(who, 'close', { idempotencyKey: randomUUID(), day });
    expect((await close()).status).toBe(409);
    expect(
      (
        await call(admin, 'explain', {
          idempotencyKey: randomUUID(),
          id: item?.id,
          note: 'short',
        })
      ).status,
    ).toBe(400);
    const explain = {
      idempotencyKey: randomUUID(),
      id: item?.id,
      note: 'Paystack test-mode record was purged; bank statement shows it.',
    };
    expect(
      (await ok(reconciliationResultSchema, admin, 'explain', explain)).message,
    ).toBe('Marked as explained.');
    // An exact retry replays; explaining again with a new key is refused.
    expect((await call(admin, 'explain', explain)).status).toBe(200);
    expect(
      (
        await call(admin, 'explain', {
          ...explain,
          idempotencyKey: randomUUID(),
        })
      ).status,
    ).toBe(409);
    // Checking again keeps the explanation.
    await check(day);
    expect((await detail(day)).exceptions[0]).toMatchObject({
      status: 'explained',
      note: explain.note,
    });
    expect((await close(finance)).status).toBe(403);
    expect((await close()).status).toBe(200);
    const closed = await detail(day);
    expect(closed.summary).toMatchObject({
      status: 'closed',
      closedBy: expect.any(String),
    });
    expect(
      (await call(admin, 'check', { idempotencyKey: randomUUID(), day }))
        .status,
    ).toBe(409);
    // The database refuses changes to a closed day too.
    await expect(
      ledger.db.reconciliationException.updateMany({
        where: { day: new Date(day + 'T00:00:00Z') },
        data: { note: 'changed after closing' },
      }),
    ).rejects.toThrow();
    // Nor can a row be moved off the closed day.
    await expect(
      ledger.db.reconciliationException.updateMany({
        where: { day: new Date(day + 'T00:00:00Z') },
        data: { day: new Date(shiftLagosDay(day, -400) + 'T00:00:00Z') },
      }),
    ).rejects.toThrow();
    // The nightly job skips a closed day instead of failing on it.
    const nightly = await fetch(`${base}/payments/reconcile`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'r'.repeat(40)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ day }),
    });
    expect(nightly.status).toBe(200);
    expect(await nightly.json()).toMatchObject({ checkedDays: [] });
    const reopen = {
      idempotencyKey: randomUUID(),
      day,
      reason: 'Closed by mistake before review.',
    };
    expect((await call(finance, 'reopen', reopen)).status).toBe(403);
    expect((await call(admin, 'reopen', reopen)).status).toBe(200);
    expect((await detail(day)).summary?.status).toBe('matched');
  });

  it('an explained item opens again when the problem itself changes', async () => {
    const day = freshDay();
    const t = await cardTopup(day, true);
    const hit = charges.get(t.reference);
    if (hit) hit.transfer = { ...hit.transfer, amountKobo: 900_000 };
    await check(day);
    const [item] = (await detail(day)).exceptions;
    expect(item?.kind).toBe('amount');
    await ok(reconciliationResultSchema, admin, 'explain', {
      idempotencyKey: randomUUID(),
      id: item?.id,
      note: 'Paystack refunded ₦1,000 of this by hand.',
    });
    await check(day);
    expect((await detail(day)).exceptions[0]?.status).toBe('explained');
    if (hit) hit.transfer = { ...hit.transfer, amountKobo: 500_000 };
    await check(day);
    expect((await detail(day)).exceptions[0]).toMatchObject({
      status: 'open',
      reason: expect.stringContaining('₦5,000'),
      note: null,
    });
  });

  it('today can’t be closed, and a day must be checked first', async () => {
    expect(
      (
        await call(admin, 'close', {
          idempotencyKey: randomUUID(),
          day: lagosDay(),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(admin, 'close', {
          idempotencyKey: randomUUID(),
          day: freshDay(),
        })
      ).status,
    ).toBe(409);
  });
});

describe('who can see and do what', () => {
  it('finance sees days but can’t check; support sees nothing', async () => {
    const page = await ok(reconciliationDaysPageSchema, finance, 'days');
    expect(page).toMatchObject({ canManage: false, canReopen: false });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.open.count).toBeGreaterThan(0);
    expect(
      (
        await call(finance, 'check', {
          idempotencyKey: randomUUID(),
          day: freshDay(),
        })
      ).status,
    ).toBe(403);
    expect((await call(support, 'days')).status).toBe(403);
    expect(await ok(reconciliationDaysPageSchema, admin, 'days')).toMatchObject(
      {
        canManage: true,
        canReopen: true,
      },
    );
  });

  it('pages days newest first, 50 at most', async () => {
    const first = await ok(reconciliationDaysPageSchema, admin, 'days?limit=2');
    expect(first.items).toHaveLength(2);
    expect((first.items[0]?.day ?? '') > (first.items[1]?.day ?? '')).toBe(
      true,
    );
    const next = await ok(
      reconciliationDaysPageSchema,
      admin,
      `days?limit=2&cursor=${first.nextCursor}`,
    );
    expect((next.items[0]?.day ?? '') < (first.items[1]?.day ?? '')).toBe(true);
    expect((await call(admin, 'days?limit=51')).status).toBe(400);
  });
});

describe('nightly run', () => {
  it('needs the private token, checks the day and tells admins once', async () => {
    const day = freshDay();
    await cardTopup(day, false);
    const run = (token: string) =>
      fetch(`${base}/payments/reconcile`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ day }),
      });
    expect((await run('wrong')).status).toBe(401);
    const r = await run('r'.repeat(40));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      checkedDays: [day],
      mismatchCount: 1,
    });
    await run('r'.repeat(40));
    const row = await ledger.db.reconciliationDay.findUniqueOrThrow({
      where: { day: new Date(day + 'T00:00:00Z') },
    });
    expect(
      await ledger.db.staffActivityEvent.count({
        where: { kind: 'reconciliation.exceptions', entityId: row.id },
      }),
    ).toBe(1);
  });
});
