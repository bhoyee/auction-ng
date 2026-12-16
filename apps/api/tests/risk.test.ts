import { beforeAll, it, expect, vi } from 'vitest';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { profileSchema } from '@auction-ng/shared';
import { LedgerService } from '../src/ledger/ledger-service';
import { WithdrawalService } from '../src/withdrawals/withdrawal-service';
import { AuthService, type AuthIdentity } from '../src/auth/auth-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { runInRequestContext } from '../src/security/request-context';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import type { PaymentProvider } from '../src/payments/payment-provider';
import { StaffAdminService } from '../src/staff-admin/staff-admin-service';
import { RiskService } from '../src/risk/risk-service';
import * as engine from '../src/risk/risk-engine';

// Fraud and risk (owner decisions 2026-11-30): withdrawal checks run the
// moment the buyer confirms; holds use the existing review state.
const failRisk = vi.hoisted(() => ({ on: false }));
vi.mock('../src/risk/risk-engine', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/risk/risk-engine')>();
  return {
    ...real,
    async checkWithdrawal(...args: Parameters<typeof real.checkWithdrawal>) {
      if (failRisk.on) {
        // A failing SQL statement inside the check must not poison the
        // confirmation transaction: the savepoint rolls it back.
        await args[0].$queryRaw`SELECT 1/0`;
      }
      return real.checkWithdrawal(...args);
    },
  };
});

let ledger: LedgerService,
  auth: AuthService,
  service: WithdrawalService,
  risk: RiskService,
  staff: StaffAdminService;
let sends = 0;
const transfers = new Map<
  string,
  { status: string; feeKobo: number; recipientCode: string }
>();
beforeAll(async () => {
  // Its own database: withdrawal tests pause withdrawals globally.
  const url = process.env.RISK_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated database required');
  ledger = new LedgerService(url);
  auth = new AuthService({
    databaseUrl: url,
    mode: 'local',
    emailProvider: { async sendCode() {} },
  });
  const provider = {
    async initializeCard() {
      throw Error('unused');
    },
    verifySignature: () => false,
    async assignAccount() {
      throw Error('unused');
    },
    async getAccount() {
      return null;
    },
    async verifyTransfer() {
      throw Error('unused');
    },
    async listTransfers() {
      return [];
    },
    async sendPayout(input) {
      sends++;
      transfers.set(input.reference, {
        status: 'pending',
        feeKobo: 1000,
        recipientCode: input.recipientCode,
      });
    },
    async verifyPayout(reference) {
      const value = transfers.get(reference);
      return value
        ? {
            ...value,
            reference,
            amountKobo: 100000,
            currency: 'NGN',
            domain: 'test',
          }
        : null;
    },
  } satisfies PaymentProvider;
  service = new WithdrawalService(ledger, auth, provider, { enabled: true });
  staff = new StaffAdminService(ledger, auth, {
    fenceEligibility: async () => {},
  });
  risk = new RiskService(ledger, staff);
});

async function buyer(options: { topupKobo?: bigint; paidKobo?: bigint } = {}) {
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic buyer',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      buyerPasswordHash: await hashStaffPassword('Example-password-384!'),
    },
  });
  const wallet = await ledger.openWallet(user.id);
  await ledger.topup(
    {
      walletId: wallet.id,
      amountKobo: 5_000_000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    'bank',
  );
  if (options.topupKobo)
    await ledger.db.payment.create({
      data: {
        userId: user.id,
        walletId: wallet.id,
        provider: 'paystack',
        providerRef: randomUUID(),
        amountKobo: options.topupKobo,
        creditKobo: options.topupKobo,
        feeKobo: 0n,
        fundingMethod: 'bank_transfer',
        feePolicy: 'paystack-dva-v1',
        status: 'credited',
        verifiedAt: new Date(),
      },
    });
  if (options.paidKobo)
    await ledger.db.invoice.create({
      data: {
        userId: user.id,
        hammerTotalKobo: options.paidKobo,
        premiumKobo: 0n,
        lotFeeKobo: 0n,
        vatKobo: 0n,
        totalKobo: options.paidKobo,
        status: 'paid',
        paidAt: new Date(),
      },
    });
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: randomBytes(32).toString('hex'),
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const bank = await ledger.db.withdrawalBank.create({
    data: {
      userId: user.id,
      accountHash: randomBytes(32).toString('hex'),
      status: 'verified',
      verifiedAt: new Date(),
      recipientCode: 'RCP_test' + user.id.replaceAll('-', ''),
      detailsCiphertext: encryptPii(
        JSON.stringify({
          bankCode: '058',
          accountNumber: '0123456789',
          accountName: 'Synthetic buyer',
          bankName: 'Synthetic bank',
          firstName: 'Synthetic',
          lastName: 'buyer',
        }),
        'withdrawal-bank',
      ),
    },
  });
  return { user, wallet, session, bank };
}
type Buyer = Awaited<ReturnType<typeof buyer>>;

async function topupAt(f: Buyer, kobo: bigint, at: Date) {
  await ledger.db.payment.create({
    data: {
      userId: f.user.id,
      walletId: f.wallet.id,
      provider: 'paystack',
      providerRef: randomUUID(),
      amountKobo: kobo,
      creditKobo: kobo,
      feeKobo: 0n,
      fundingMethod: 'bank_transfer',
      feePolicy: 'paystack-dva-v1',
      status: 'credited',
      verifiedAt: at,
    },
  });
}

async function withdraw(f: Buyer, amountKobo = 100000) {
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.bank.id,
    amountKobo,
    acceptedTotalKobo: service.quote(amountKobo).totalKobo,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: draft.id },
  });
  const code = decryptPii(Buffer.from(row.codeCiphertext), 'withdrawal-code');
  return service.confirm(f.user.id, f.session.id, { id: draft.id, code });
}

/** Sends a queued withdrawal and lets the bank report it paid. */
async function paid(id: string) {
  await service.process(id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } });
  const transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'success';
  transfer.feeKobo = Number(row.feeKobo);
  await service.process(id);
  expect(
    (await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } })).status,
  ).toBe('success');
}

async function bid(userId: string) {
  const category = await ledger.db.category.create({
    data: { name: 'Risk ' + randomUUID().slice(0, 8), slug: randomUUID() },
  });
  const location = await ledger.db.location.create({
    data: {
      name: 'Risk centre ' + randomUUID().slice(0, 8),
      code: randomUUID().slice(0, 30),
      address: 'Synthetic',
      hours: {},
      capacityPerSlot: 5,
    },
  });
  const lot = await ledger.db.lot.create({
    data: {
      title: 'Synthetic kettle',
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
  await ledger.db.bid.create({
    data: {
      userId,
      lotId: lot.id,
      amountKobo: 50000n,
      maxKobo: 50000n,
      idempotencyKey: randomUUID(),
    },
  });
  return lot.id;
}

async function identity(role: string): Promise<AuthIdentity> {
  const email = 'risk-' + randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic ' + role,
      role,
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
      role,
      status: 'active',
    }),
  };
}

const flagsFor = (userId: string) =>
  ledger.db.riskFlag.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
  });

it('holds a same-day top-up withdrawn without buying, whatever the amount, and tells admins and the buyer', async () => {
  const f = await buyer({ topupKobo: 1_000_000n });
  const result = await withdraw(f);
  expect(result.status).toBe('review');
  // The money stays reserved in the wallet; nothing was sent.
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(
    5_000_000n - 101_000n,
  );
  const [flag, ...rest] = await flagsFor(f.user.id);
  expect(rest).toHaveLength(0);
  expect(flag).toMatchObject({
    ruleKey: 'money_in_out',
    severity: 'high',
    autoAction: 'held',
    status: 'open',
    withdrawalId: result.id,
  });
  expect(
    await ledger.db.staffActivityEvent.count({
      where: { kind: 'risk.flag', entityId: flag?.id },
    }),
  ).toBe(1);
  expect(
    await ledger.db.notification.count({
      where: { reference: `withdrawal:${result.id}:review` },
    }),
  ).toBe(1);
  // A small amount is held just the same.
  const small = await buyer({ topupKobo: 150_000n });
  expect((await withdraw(small, 100000)).status).toBe('review');
});

it('lets through a top-up that was spent on items after it arrived, and refunds that were never top-ups', async () => {
  // Tops up ₦30,000 and buys ₦30,000 of items: nothing topped up is left.
  const spent = await buyer({ topupKobo: 3_000_000n, paidKobo: 3_000_000n });
  expect((await withdraw(spent, 800_000)).status).toBe('queued');
  expect(await flagsFor(spent.user.id)).toHaveLength(0);
  // Wallet money from a refund (no top-up in the window) goes straight out.
  const refunded = await buyer();
  expect((await withdraw(refunded, 100000)).status).toBe('queued');
  expect(await flagsFor(refunded.user.id)).toHaveLength(0);
});

it('holds a withdrawal while any of a recent top-up is unspent (owner 2026-12-03)', async () => {
  // Tops up ₦30,000, buys ₦22,000, withdraws: ₦8,000 is still unspent.
  const partly = await buyer({ topupKobo: 3_000_000n, paidKobo: 2_200_000n });
  expect((await withdraw(partly, 800_000)).status).toBe('review');
  const [flag] = await flagsFor(partly.user.id);
  expect(flag).toMatchObject({ severity: 'high', autoAction: 'held' });
  const evidence = JSON.parse(
    decryptPii(Buffer.from(flag?.evidenceCiphertext ?? []), 'risk'),
  ) as { label: string; value: string }[];
  expect(evidence).toContainEqual({
    label: 'Unspent top-up money',
    value: '₦8,000',
  });
});

it('ignores shopping from before the top-up: past purchases never cover new money', async () => {
  // The owner's test: lots bought earlier, then a fresh ₦50,000 top-up
  // withdrawn straight away.
  const f = await buyer();
  await ledger.db.invoice.create({
    data: {
      userId: f.user.id,
      hammerTotalKobo: 14_400_000n,
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: 14_400_000n,
      status: 'paid',
      paidAt: new Date(Date.now() - 20 * 86_400_000),
    },
  });
  await topupAt(f, 5_000_000n, new Date());
  expect((await withdraw(f, 4_915_000)).status).toBe('review');
  expect((await flagsFor(f.user.id))[0]).toMatchObject({
    ruleKey: 'money_in_out',
    autoAction: 'held',
  });
});

it('counts a top-up as unspent only within the look-back window', async () => {
  const f = await buyer();
  await topupAt(f, 1_000_000n, new Date(Date.now() - 31 * 86_400_000));
  expect((await withdraw(f)).status).toBe('queued');
  expect(await flagsFor(f.user.id)).toHaveLength(0);
});

it('judges the next withdrawal only on what is still unspent after staff release one', async () => {
  const finance = await identity('finance');
  // ₦1,000 topped up; the first ₦1,000 withdrawal is held and approved.
  const f = await buyer({ topupKobo: 100_000n });
  const first = await withdraw(f, 100_000);
  expect(first.status).toBe('review');
  expect(
    (await service.review(finance.user.id, first.id, true, 'Synthetic ok'))
      .status,
  ).toBe('queued');
  await paid(first.id);
  // The top-up has now gone out once; older wallet money is not held.
  expect((await withdraw(f, 100_000)).status).toBe('queued');
});

it('counts a top-up the ledger credited before its payment was marked credited', async () => {
  const f = await buyer();
  const providerRef = randomUUID();
  await ledger.db.payment.create({
    data: {
      userId: f.user.id,
      walletId: f.wallet.id,
      provider: 'paystack',
      providerRef,
      amountKobo: 1_000_000n,
      creditKobo: 1_000_000n,
      feeKobo: 0n,
      fundingMethod: 'bank_transfer',
      feePolicy: 'paystack-dva-v1',
      status: 'pending',
    },
  });
  // The same key the payment service uses for the ledger credit.
  const key =
    'paystack:' + createHash('sha256').update(providerRef).digest('hex');
  await ledger.topup(
    {
      walletId: f.wallet.id,
      amountKobo: 1_000_000n,
      idempotencyKey: key,
      reference: key,
    },
    'bank',
  );
  expect((await withdraw(f)).status).toBe('review');
});

it('two browsers racing to cash out one unspent top-up get one withdrawal, and it waits for review', async () => {
  const f = await buyer({ topupKobo: 1_000_000n });
  // A second browser: its own session and device.
  const other = await ledger.db.authSession.create({
    data: {
      userId: f.user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: randomBytes(32).toString('hex'),
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const race = (sessionId: string) =>
    (async () => {
      const draft = await service.start(f.user.id, sessionId, {
        bankId: f.bank.id,
        amountKobo: 100000,
        acceptedTotalKobo: service.quote(100000).totalKobo,
        password: 'Example-password-384!',
        idempotencyKey: randomUUID(),
      });
      const row = await ledger.db.withdrawal.findUniqueOrThrow({
        where: { id: draft.id },
      });
      const code = decryptPii(
        Buffer.from(row.codeCiphertext),
        'withdrawal-code',
      );
      return service.confirm(f.user.id, sessionId, { id: draft.id, code });
    })().then(
      (r) => r.status,
      () => 'refused',
    );
  const results = await Promise.all(
    [f.session.id, other.id, f.session.id, other.id].map(race),
  );
  expect(results.filter((r) => r === 'review')).toHaveLength(1);
  expect(results.filter((r) => r === 'refused')).toHaveLength(3);
  expect(
    await ledger.db.withdrawal.count({
      where: { userId: f.user.id, status: { not: 'draft' } },
    }),
  ).toBe(1);
  expect(
    await ledger.db.withdrawal.count({
      where: { userId: f.user.id, status: { in: ['queued', 'processing'] } },
    }),
  ).toBe(0);
});

it('holds a withdrawal after bidding without winning: bids are not spending', async () => {
  const f = await buyer({ topupKobo: 1_000_000n });
  await bid(f.user.id);
  expect((await withdraw(f)).status).toBe('review');
  const flags = await flagsFor(f.user.id);
  expect(flags.map((x) => [x.severity, x.autoAction])).toEqual([
    ['high', 'held'],
  ]);
});

it.each([
  ['nothing topped up', [], 0n],
  ['top-up only', [['in', 0, 500n]], 500n],
  [
    'spent after',
    [
      ['in', 0, 500n],
      ['out', 1, 200n],
    ],
    300n,
  ],
  [
    'spent before does not count',
    [
      ['out', 0, 900n],
      ['in', 1, 500n],
    ],
    500n,
  ],
  [
    'never below zero',
    [
      ['in', 0, 100n],
      ['out', 1, 900n],
      ['in', 2, 50n],
    ],
    50n,
  ],
  [
    'same moment: top-up first',
    [
      ['out', 5, 500n],
      ['in', 5, 500n],
    ],
    0n,
  ],
  [
    'several top-ups',
    [
      ['in', 0, 100n],
      ['in', 1, 200n],
      ['out', 2, 50n],
    ],
    250n,
  ],
] as const)('unspent top-up maths: %s', (_name, rows, expected) => {
  expect(
    engine.unspentTopupKobo(
      rows.map(([kind, at, kobo]) => ({ kind, at: new Date(at * 1000), kobo })),
    ),
  ).toBe(expected);
});

it('holds a withdrawal from a new device after a bank change, keeps the account held and signs it out', async () => {
  const f = await buyer();
  await ledger.db.withdrawalBankChange.create({
    data: {
      id: randomUUID(),
      userId: f.user.id,
      sessionId: f.session.id,
      sourceBankId: f.bank.id,
      targetBankId: f.bank.id,
      requestKey: randomUUID(),
      requestHash: 'a'.repeat(64),
      passwordSnapshot: 'b'.repeat(64),
      bvnHash: 'c'.repeat(64),
      accountHash: 'd'.repeat(64),
      detailsCiphertext: encryptPii('{}', 'withdrawal-bank'),
      codeHash: 'e'.repeat(64),
      codeCiphertext: encryptPii('000000', 'withdrawal-code'),
      status: 'complete',
      expiresAt: new Date(Date.now() + 300000),
      confirmedAt: new Date(),
    },
  });
  expect((await withdraw(f)).status).toBe('review');
  const [flag] = await flagsFor(f.user.id);
  expect(flag).toMatchObject({
    ruleKey: 'account_takeover',
    autoAction: 'held',
  });
  const state = await ledger.db.riskAccountState.findUniqueOrThrow({
    where: { userId: f.user.id },
  });
  expect(state.withdrawalsHeldAt).not.toBeNull();
  expect(state.withdrawalsHeldFlagId).toBe(flag?.id);
  expect(
    await ledger.db.authSession.count({
      where: { userId: f.user.id, revokedAt: null },
    }),
  ).toBe(0);
});

// Session risk (2026-12-16): the sign-in moved to another browser and to a
// country nobody could have reached.
async function moveSignIn(f: Buyer) {
  const session = await ledger.db.authSession.findFirstOrThrow({
    where: { userId: f.user.id },
  });
  await ledger.db.sessionRiskState.create({
    data: {
      familyId: session.familyId,
      userId: f.user.id,
      country: 'NG',
      countryAt: new Date(Date.now() - 5 * 60_000),
      deviceLabel: 'Chrome on Android',
    },
  });
}
const withdrawFrom = (
  f: Buyer,
  country: string,
  device = 'Chrome on Android',
) =>
  runInRequestContext({ ipMasked: '102.89.x.x', country, device }, () =>
    withdraw(f),
  );

it.each([
  ['enforce', 'review', 1],
  ['record', 'queued', 0],
] as const)(
  'a withdrawal from a sign-in that jumped countries, mode %s: %s',
  async (mode, status, flags) => {
    vi.stubEnv('SESSION_RISK_MODE', mode);
    try {
      const f = await buyer();
      await moveSignIn(f);
      const result = await withdrawFrom(f, 'CN');
      expect(result.status).toBe(status);
      const found = await flagsFor(f.user.id);
      expect(found).toHaveLength(flags);
      if (flags)
        expect(found[0]).toMatchObject({
          ruleKey: 'account_takeover',
          autoAction: 'held',
          withdrawalId: result.id,
        });
      expect(
        await ledger.db.sessionRiskEvent.findMany({
          where: { userId: f.user.id },
          orderBy: { points: 'desc' },
          select: { kind: true, outcome: true, enforced: true },
        }),
      ).toEqual([
        { kind: 'impossible-travel', outcome: 'none', enforced: false },
        {
          kind: 'risky-withdrawal',
          outcome: 'review',
          enforced: mode === 'enforce',
        },
      ]);
      // Never signs the buyer out.
      expect(
        await ledger.db.authSession.count({
          where: { userId: f.user.id, revokedAt: null },
        }),
      ).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it('a withdrawal from the usual place goes through, and a nearby country does too', async () => {
  vi.stubEnv('SESSION_RISK_MODE', 'enforce');
  try {
    for (const country of ['NG', 'GH']) {
      const f = await buyer();
      await moveSignIn(f);
      expect((await withdrawFrom(f, country)).status).toBe('queued');
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([
  ['enforce', 'review'],
  ['record', 'queued'],
] as const)(
  'when the sign-in check fails, mode %s: %s',
  async (mode, status) => {
    vi.stubEnv('SESSION_RISK_MODE', mode);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const f = await buyer();
      // A label the column can't hold makes the database refuse it.
      expect((await withdrawFrom(f, 'NG', 'x'.repeat(200))).status).toBe(
        status,
      );
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);

it('keeps that hold and sign-out when the sign-in check fails after it', async () => {
  const f = await buyer();
  await ledger.db.withdrawalBankChange.create({
    data: {
      id: randomUUID(),
      userId: f.user.id,
      sessionId: f.session.id,
      sourceBankId: f.bank.id,
      targetBankId: f.bank.id,
      requestKey: randomUUID(),
      requestHash: 'a'.repeat(64),
      passwordSnapshot: 'b'.repeat(64),
      bvnHash: 'c'.repeat(64),
      accountHash: 'd'.repeat(64),
      detailsCiphertext: encryptPii('{}', 'withdrawal-bank'),
      codeHash: 'e'.repeat(64),
      codeCiphertext: encryptPii('000000', 'withdrawal-code'),
      status: 'complete',
      expiresAt: new Date(Date.now() + 300000),
      confirmedAt: new Date(),
    },
  });
  vi.stubEnv('SESSION_RISK_MODE', 'enforce');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect((await withdrawFrom(f, 'NG', 'x'.repeat(200))).status).toBe(
      'review',
    );
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
  }
  const [flag] = await flagsFor(f.user.id);
  expect(flag).toMatchObject({
    ruleKey: 'account_takeover',
    autoAction: 'held',
  });
  const state = await ledger.db.riskAccountState.findUniqueOrThrow({
    where: { userId: f.user.id },
  });
  expect(state.withdrawalsHeldAt).not.toBeNull();
  expect(state.withdrawalsHeldFlagId).toBe(flag?.id);
  expect(
    await ledger.db.authSession.count({
      where: { userId: f.user.id, revokedAt: null },
    }),
  ).toBe(0);
});

it('holds every withdrawal while an account hold is in place', async () => {
  const f = await buyer();
  await engine.holdAccountWithdrawals(
    ledger.db,
    f.user.id,
    'Synthetic hold',
    null,
  );
  expect((await withdraw(f)).status).toBe('review');
  expect(await flagsFor(f.user.id)).toHaveLength(0);
});

it('fails safe to review when the risk check itself errors', async () => {
  const f = await buyer();
  failRisk.on = true;
  try {
    const result = await withdraw(f);
    expect(result.status).toBe('review');
    expect(
      (
        await ledger.db.withdrawal.findUniqueOrThrow({
          where: { id: result.id },
        })
      ).holdId,
    ).not.toBeNull();
  } finally {
    failRisk.on = false;
  }
});

it('moves unsent withdrawals to review on hold, racing the transfer worker without paying twice or paying a held account', async () => {
  for (let i = 0; i < 5; i++) {
    const f = await buyer();
    const queued = await withdraw(f);
    expect(queued.status).toBe('queued');
    const before = sends;
    await Promise.all([
      engine.holdQueuedWithdrawals(ledger.db, f.user.id),
      service.process(queued.id).catch(() => undefined),
    ]);
    const row = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: queued.id },
    });
    // Either the worker claimed it first (sent once) or the hold won (not sent).
    if (row.status === 'review') expect(sends).toBe(before);
    else {
      expect(['processing', 'pending']).toContain(row.status);
      expect(sends).toBe(before + 1);
    }
  }
});

it('records one flag per problem however often it is raised', async () => {
  const f = await buyer();
  const key = 'test:' + randomUUID();
  const flag = {
    userId: f.user.id,
    rule: 'refunds_disputes' as const,
    severity: 'low' as const,
    dedupeKey: key,
    autoAction: 'none' as const,
    evidence: [{ label: 'Synthetic', value: '1' }],
  };
  const ids = await Promise.all([
    engine.raiseFlag(ledger.db, flag),
    engine.raiseFlag(ledger.db, flag),
  ]);
  expect(ids.filter(Boolean)).toHaveLength(1);
  expect(await ledger.db.riskFlag.count({ where: { dedupeKey: key } })).toBe(1);
});

it('shows flags and accounts to risk staff, and lets them dismiss, watch, hold and release', async () => {
  const admin = await identity('admin');
  const support = await identity('support');
  const f = await buyer({ topupKobo: 1_000_000n });
  await withdraw(f);
  await expect(risk.flags(support.user.id, {})).rejects.toThrow();
  const page = await risk.flags(admin.user.id, { userId: f.user.id });
  expect(page.items).toHaveLength(1);
  const [item] = page.items;
  expect(item?.buyer.email).toMatch(/^.{2}\*\*\*@example\.test$/);
  expect(item?.evidence.map((e) => e.label)).toContain('This withdrawal');

  const action = (operation: string) =>
    risk.accountAction(admin, {
      userId: f.user.id,
      operation,
      note: 'Synthetic review note',
      idempotencyKey: randomUUID(),
    });
  await action('watch');
  await action('hold_withdrawals');
  let account = await risk.account(admin.user.id, f.user.id);
  expect(account.watchedAt).not.toBeNull();
  expect(account.withdrawalsHeldAt).not.toBeNull();
  expect(account.flags).toHaveLength(1);
  const counts = await risk.counts(admin.user.id);
  expect(counts.watched).toBeGreaterThan(0);
  const watched = await risk.accounts(admin.user.id, { view: 'watched' });
  expect(watched.items.some((r) => r.buyer.id === f.user.id)).toBe(true);
  await action('release_hold');
  await action('unwatch');
  account = await risk.account(admin.user.id, f.user.id);
  expect(account.watchedAt).toBeNull();
  expect(account.withdrawalsHeldAt).toBeNull();

  const resolve = {
    id: item?.id,
    decision: 'dismissed',
    note: 'Buyer changed their mind',
    idempotencyKey: randomUUID(),
  };
  await risk.resolveFlag(admin, resolve);
  // An exact retry returns the same result; a new key cannot re-open it.
  await risk.resolveFlag(admin, resolve);
  await expect(
    risk.resolveFlag(admin, { ...resolve, idempotencyKey: randomUUID() }),
  ).rejects.toThrow('already reviewed');
  expect(
    await ledger.db.auditLog.count({
      where: { action: 'staff.risk_flag_dismissed', entityId: item?.id },
    }),
  ).toBe(1);
});

it('refuses account actions that change nothing, even from two tabs at once', async () => {
  const admin = await identity('admin');
  const f = await buyer();
  const action = (operation: string) =>
    risk.accountAction(admin, {
      userId: f.user.id,
      operation,
      note: 'Synthetic review note',
      idempotencyKey: randomUUID(),
    });
  const reason = (promise: Promise<unknown>) =>
    promise.then(
      () => 'saved',
      (error: unknown) =>
        (error as { getResponse?: () => { message?: string } }).getResponse?.()
          .message ?? 'other',
    );
  expect(await reason(action('release_hold'))).toBe(
    'Withdrawals aren’t on hold for this account.',
  );
  expect(await reason(action('unwatch'))).toBe('This account isn’t watched.');
  // Two tabs pressing Hold at the same moment: one hold, one refusal.
  const results = await Promise.all([
    reason(action('hold_withdrawals')),
    reason(action('hold_withdrawals')),
  ]);
  expect(results.sort()).toEqual([
    'Withdrawals are already on hold for this account.',
    'saved',
  ]);
  const heldAt = (await risk.account(admin.user.id, f.user.id))
    .withdrawalsHeldAt;
  expect(await reason(action('hold_withdrawals'))).toBe(
    'Withdrawals are already on hold for this account.',
  );
  expect((await risk.account(admin.user.id, f.user.id)).withdrawalsHeldAt).toBe(
    heldAt,
  );
  await action('watch');
  expect(await reason(action('watch'))).toBe(
    'This account is already watched.',
  );
  expect(
    await ledger.db.auditLog.count({
      where: {
        action: 'staff.risk_account_hold_withdrawals',
        entityId: f.user.id,
      },
    }),
  ).toBe(1);
});

it('lets only admins change rules, with revision checks, and applies the change at once', async () => {
  const admin = await identity('admin');
  const finance = await identity('finance');
  const { items } = await risk.rules(admin.user.id);
  const rule = items.find((r) => r.key === 'money_in_out');
  if (!rule) throw Error('Missing rule');
  const save = (who: AuthIdentity, changes: object) =>
    risk.updateRule(who, {
      key: 'money_in_out',
      enabled: rule.enabled,
      severity: rule.severity,
      action: 'flag',
      params: rule.params,
      expectedRevision: rule.revision,
      reason: 'Synthetic rule change',
      idempotencyKey: randomUUID(),
      ...changes,
    });
  await expect(save(finance, {})).rejects.toThrow();
  await expect(save(admin, { action: 'suspend' })).rejects.toThrow();
  try {
    await save(admin, {});
    await expect(save(admin, {})).rejects.toThrow('Reload');
    // Flag only: the withdrawal goes through, the flag is still recorded.
    const f = await buyer({ topupKobo: 1_000_000n });
    expect((await withdraw(f)).status).toBe('queued');
    expect((await flagsFor(f.user.id))[0]?.autoAction).toBe('none');
  } finally {
    const current = (await risk.rules(admin.user.id)).items.find(
      (r) => r.key === 'money_in_out',
    );
    await risk.updateRule(admin, {
      key: 'money_in_out',
      enabled: true,
      severity: 'high',
      action: 'hold_withdrawals',
      params: rule.params,
      expectedRevision: current?.revision ?? 0,
      reason: 'Restore synthetic rule',
      idempotencyKey: randomUUID(),
    });
  }
});

it('refuses to approve a withdrawal for a held or suspended account, but lets finance reject it', async () => {
  const finance = await identity('finance');
  const held = await buyer({ topupKobo: 1_000_000n });
  const first = await withdraw(held);
  await engine.holdAccountWithdrawals(
    ledger.db,
    held.user.id,
    'Synthetic',
    null,
  );
  await expect(
    service.review(finance.user.id, first.id, true, 'Synthetic approval'),
  ).rejects.toThrow('Release the hold');
  await ledger.db.riskAccountState.update({
    where: { userId: held.user.id },
    data: { withdrawalsHeldAt: null },
  });
  expect(
    (
      await service.review(
        finance.user.id,
        first.id,
        true,
        'Synthetic approval',
      )
    ).status,
  ).toBe('queued');

  const suspended = await buyer({ topupKobo: 1_000_000n });
  const second = await withdraw(suspended);
  await ledger.db.user.update({
    where: { id: suspended.user.id },
    data: { status: 'suspended' },
  });
  await expect(
    service.review(finance.user.id, second.id, true, 'Synthetic approval'),
  ).rejects.toThrow('suspended');
  expect(
    (
      await service.review(
        finance.user.id,
        second.id,
        false,
        'Synthetic reject',
      )
    ).status,
  ).toBe('rejected');
  expect((await ledger.balances(suspended.wallet.id)).availableKobo).toBe(
    5_000_000n,
  );
});

it('lets a refund be withdrawn: a fully refunded purchase still counts as bought', async () => {
  const f = await buyer({ topupKobo: 1_000_000n, paidKobo: 1_000_000n });
  await ledger.db.invoice.updateMany({
    where: { userId: f.user.id },
    data: { status: 'refunded', refundedKobo: 1_000_000n },
  });
  expect((await withdraw(f, 500_000)).status).toBe('queued');
  expect(await flagsFor(f.user.id)).toHaveLength(0);
});

it('keeps withdrawals closed to a suspended buyer who signs in view-only', async () => {
  const f = await buyer();
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: { status: 'suspended' },
  });
  await expect(
    service.start(f.user.id, f.session.id, {
      bankId: f.bank.id,
      amountKobo: 100000,
      acceptedTotalKobo: service.quote(100000).totalKobo,
      password: 'Example-password-384!',
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toThrow('active buyer');
});

it('finds flags, accounts and strikes by buyer name or exact email', async () => {
  const admin = await identity('admin');
  const f = await buyer({ topupKobo: 1_000_000n });
  const name = 'Ngozi ' + randomUUID().slice(0, 6);
  await ledger.db.user.update({ where: { id: f.user.id }, data: { name } });
  await withdraw(f);
  await risk.accountAction(admin, {
    userId: f.user.id,
    operation: 'watch',
    note: 'Synthetic search note',
    idempotencyKey: randomUUID(),
  });
  await ledger.db.strike.create({
    data: {
      userId: f.user.id,
      reference: 'test:' + randomUUID(),
      reason: encryptPii('Synthetic', 'audit').toString('base64'),
    },
  });
  const byName = await risk.flags(admin.user.id, {
    q: name.slice(0, 9).toLowerCase(),
  });
  expect(byName.items.map((i) => i.buyer.id)).toEqual([f.user.id]);
  const email = decryptPii(Buffer.from(f.user.emailCiphertext ?? []), 'email');
  const byEmail = await risk.flags(admin.user.id, { q: email.toUpperCase() });
  expect(byEmail.items.map((i) => i.buyer.id)).toEqual([f.user.id]);
  const partialEmail = await risk.flags(admin.user.id, {
    q: email.slice(0, 6),
  });
  expect(partialEmail.items.some((i) => i.buyer.id === f.user.id)).toBe(false);
  const watched = await risk.accounts(admin.user.id, {
    view: 'watched',
    q: name,
  });
  expect(watched.items.map((i) => i.buyer.id)).toEqual([f.user.id]);
  const strikes = await risk.strikes(admin.user.id, { q: name });
  expect(strikes.items.map((i) => i.buyer.id)).toEqual([f.user.id]);
  const none = await risk.flags(admin.user.id, { q: 'zz-no-such-buyer' });
  expect(none.items).toEqual([]);
});
