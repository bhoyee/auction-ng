import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApi } from '../src/app';
import { AuthService } from '../src/auth/auth-service';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import { acrossBuyers, acrossBuyersIn } from '../src/database/buyer-rows';
import { LedgerService } from '../src/ledger/ledger-service';
import { PaymentService } from '../src/payments/payment-service';
import type { PaymentProvider } from '../src/payments/payment-provider';
import { runInRequestContext } from '../src/security/request-context';
import { encryptPii, hashPii } from '../src/security/pii';
import { WithdrawalService } from '../src/withdrawals/withdrawal-service';
import { limitedLogin } from './limited-login';

// Row rules (2026-12-16), tried as the API's own limited login: the owner's
// login, which other tests use, is never held back by them.
const ownerUrl = process.env.SYSTEM_HEALTH_TEST_DATABASE_URL ?? '';
const PASSWORD = 'Example-password-384!';
const emails = new Map<string, string>();
const provider = {
  async getAccount() {
    return remote;
  },
  async resolvePayoutAccount() {
    return { accountName: 'Synthetic buyer', bankName: 'Synthetic bank' };
  },
  async payoutCustomer(email: string) {
    return 'CUS_' + email.split('@')[0];
  },
  async validatePayoutCustomer() {},
  async verifyPayoutCustomer() {
    return true;
  },
  async sendPayout() {},
  async verifyPayout() {
    return null;
  },
} as unknown as PaymentProvider;
let remote: Awaited<ReturnType<PaymentProvider['getAccount']>> = null;
let login: Awaited<ReturnType<typeof limitedLogin>>;
let ledger: LedgerService;
let auth: AuthService;
let withdrawals: WithdrawalService;
let passwordHash: string;

beforeAll(async () => {
  if (
    process.env.NODE_ENV !== 'test' ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(ownerUrl).pathname)
  )
    throw new Error('Isolated database required.');
  login = await limitedLogin(ownerUrl);
  ledger = new LedgerService(login.url);
  auth = new AuthService({
    databaseUrl: login.url,
    mode: 'local',
    emailProvider: {
      async sendCode(email, code) {
        emails.set(email, code);
      },
    },
  });
  withdrawals = new WithdrawalService(ledger, auth, provider, {
    enabled: true,
  });
  passwordHash = await hashStaffPassword(PASSWORD);
});
afterEach(() => {
  remote = null;
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await ledger?.close();
  await auth?.db.$disconnect();
  await login?.remove();
});

const digits = (length: number) =>
  Array.from({ length }, (_, i) => randomInt(i ? 0 : 1, 10)).join('');

async function buyer(money: 'bank' | 'review' = 'bank') {
  const email = randomUUID().replaceAll('-', '') + '@example.test';
  const bvn = digits(11);
  const user = await ledger.db.user.create({
    data: {
      name: 'Synthetic buyer',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      buyerPasswordHash: passwordHash,
      walletConsentedAt: new Date(),
      bvnHash: hashPii(bvn, 'bvn'),
      bvnCiphertext: encryptPii(bvn, 'bvn'),
    },
  });
  const wallet = await ledger.openWallet(user.id);
  await ledger.topup(
    {
      walletId: wallet.id,
      amountKobo: 1_000_000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    money,
  );
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      client: 'web',
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900_000),
      expiresAt: new Date(Date.now() + 900_000),
    },
  });
  const accountNumber = digits(10);
  const bank = await ledger.db.withdrawalBank.create({
    data: {
      userId: user.id,
      accountHash: hashPii('058:' + accountNumber, 'withdrawal-account'),
      status: 'verified',
      verifiedAt: new Date(),
      detailsCiphertext: encryptPii(
        JSON.stringify({
          bankCode: '058',
          accountNumber,
          accountName: 'Synthetic buyer',
          bankName: 'Synthetic bank',
          firstName: 'Synthetic',
          lastName: 'buyer',
        }),
        'withdrawal-bank',
      ),
    },
  });
  await ledger.db.virtualAccount.create({
    data: {
      userId: user.id,
      provider: 'paystack',
      providerRef: randomUUID(),
      customerCode: 'CUS_' + randomUUID(),
      bankName: 'Synthetic bank',
      accountNumberCiphertext: encryptPii(digits(10), 'virtual-account'),
      consentedAt: new Date(),
    },
  });
  return { user, wallet, session, bank, email, token, device, accountNumber };
}
type Buyer = Awaited<ReturnType<typeof buyer>>;
/** What the guard sets up for a signed-in buyer's request. */
const as = <T>(who: Buyer, work: () => Promise<T>) =>
  runInRequestContext(
    { ipMasked: 'x', country: null, buyerId: who.user.id },
    async () => await work(),
  );
const draft = (who: Buyer) =>
  withdrawals.start(who.user.id, who.session.id, {
    bankId: who.bank.id,
    amountKobo: 100_000,
    acceptedTotalKobo: 101_000,
    password: PASSWORD,
    idempotencyKey: randomUUID(),
  });

it('hides every other buyer’s money records, however the question is asked', async () => {
  const [me, other] = [await buyer(), await buyer()];
  const theirs = await as(other, () => draft(other));
  await as(me, async () => {
    const { db } = ledger;
    // Queries that forgot to say whose rows they want.
    expect((await db.wallet.findMany()).map((w) => w.userId)).toEqual([
      me.user.id,
    ]);
    expect(await db.withdrawal.count()).toBe(0);
    expect(await db.withdrawalBank.count()).toBe(1);
    expect(await db.virtualAccount.count()).toBe(1);
    expect(await db.withdrawalBankChange.count()).toBe(0);
    // A guessed or leaked id.
    for (const found of [
      db.wallet.findUnique({ where: { id: other.wallet.id } }),
      db.withdrawal.findUnique({ where: { id: theirs.id } }),
      db.withdrawalBank.findFirst({ where: { id: other.bank.id } }),
    ])
      expect(await found).toBeNull();
    // By way of another table, and in plain SQL.
    expect(
      await db.user.findUnique({
        where: { id: other.user.id },
        select: { wallet: true, withdrawalBanks: true, withdrawals: true },
      }),
    ).toEqual({ wallet: null, withdrawalBanks: [], withdrawals: [] });
    expect(
      await db.$queryRaw`SELECT user_id FROM wallets WHERE id = ${other.wallet.id}::uuid`,
    ).toEqual([]);
    expect(
      await db.$queryRawUnsafe(
        'SELECT user_id::text AS id FROM wallets WHERE id = $1::uuid',
        me.wallet.id,
      ),
    ).toEqual([{ id: me.user.id }]);
    await db.$transaction(async (tx) => {
      expect(await tx.wallet.count()).toBe(1);
      expect(
        await tx.$queryRaw`SELECT id FROM withdrawal_banks WHERE id = ${other.bank.id}::uuid FOR UPDATE`,
      ).toEqual([]);
    });
  });
});

it('refuses to change another buyer’s records or add one in their name', async () => {
  const [me, other] = [await buyer(), await buyer()];
  const theirs = await as(other, () => draft(other));
  await as(me, async () => {
    const { db } = ledger;
    expect(
      await db.withdrawal.updateMany({ data: { status: 'cancelled' } }),
    ).toEqual({ count: 0 });
    await expect(
      db.withdrawalBank.update({
        where: { id: other.bank.id },
        data: { isCurrent: false },
      }),
    ).rejects.toMatchObject({ code: 'P2025' });
    // Pointing my own bank row at them, or adding one for them.
    await expect(
      db.withdrawalBank.create({
        data: {
          userId: other.user.id,
          accountHash: randomBytes(32).toString('hex'),
          isCurrent: false,
          detailsCiphertext: encryptPii('{}', 'withdrawal-bank'),
        },
      }),
    ).rejects.toThrow(/row-level security/);
    // Nor can the ledger move their money.
    await expect(
      ledger.hold({
        walletId: other.wallet.id,
        holdId: randomUUID(),
        amountKobo: 1n,
        idempotencyKey: randomUUID(),
        reference: randomUUID(),
      }),
    ).rejects.toThrow();
    await expect(ledger.balances(other.wallet.id)).rejects.toThrow();
  });
  expect(
    await ledger.db.withdrawal.findUnique({ where: { id: theirs.id } }),
  ).toMatchObject({ status: 'draft' });
  expect((await ledger.balances(other.wallet.id)).heldKobo).toBe(0n);
});

it('never mixes up buyers asking at the same moment', async () => {
  const buyers = await Promise.all(Array.from({ length: 8 }, () => buyer()));
  // Prisma joins findUnique calls made in the same tick into one query.
  const rounds = await Promise.all(
    Array.from({ length: 10 }).flatMap(() =>
      buyers.map(async (who) => ({
        want: who.user.id,
        got: await as(
          who,
          async () => (await ledger.getWallet(who.user.id)).userId,
        ),
      })),
    ),
  );
  for (const { want, got } of rounds) expect(got).toBe(want);
  // No connection remembers the last buyer.
  const counts = await Promise.all(
    Array.from({ length: 20 }, () => ledger.db.wallet.count()),
  );
  for (const count of counts) expect(count).toBeGreaterThanOrEqual(8);
});

it('leaves staff, workers and webhooks seeing everyone', async () => {
  const [a, b] = [await buyer(), await buyer()];
  const ids = { in: [a.user.id, b.user.id] };
  expect(await ledger.db.wallet.count({ where: { userId: ids } })).toBe(2);
  await runInRequestContext({ ipMasked: 'x', country: null }, async () => {
    expect(
      await ledger.db.withdrawalBank.count({ where: { userId: ids } }),
    ).toBe(2);
  });
});

it('steps aside only for the work that asks, then holds again', async () => {
  const [me, other] = [await buyer(), await buyer()];
  await as(me, async () => {
    const where = { id: other.wallet.id };
    expect(
      await acrossBuyers(() => ledger.db.wallet.findUnique({ where })),
    ).not.toBeNull();
    expect(await ledger.db.wallet.findUnique({ where })).toBeNull();
    await ledger.db.$transaction(async (tx) => {
      expect(
        await acrossBuyersIn(tx, () => tx.wallet.findUnique({ where })),
      ).not.toBeNull();
      expect(await tx.wallet.findUnique({ where })).toBeNull();
      // Also after the work fails and the caller carries on.
      await expect(
        acrossBuyersIn(tx, () =>
          tx.wallet.findUniqueOrThrow({ where: { id: randomUUID() } }),
        ),
      ).rejects.toMatchObject({ code: 'P2025' });
      expect(await tx.wallet.findUnique({ where })).toBeNull();
    });
  });
});

it('lets a buyer withdraw and change bank as before', async () => {
  // Money staff must check first, so the withdrawal can still be cancelled.
  const me = await buyer('review');
  const other = await buyer();
  await as(me, async () => {
    const overview = await withdrawals.overview(me.user.id);
    expect(overview).toMatchObject({
      reviewAvailableKobo: 1_000_000,
      bank: { id: me.bank.id },
    });
    const change = (accountNumber: string, bankCode = '058') =>
      withdrawals.startBankChange(me.user.id, me.session.id, {
        bankCode,
        accountNumber,
        password: PASSWORD,
        consent: true,
        idempotencyKey: randomUUID(),
      });
    // Someone else's account is still refused politely, not with a crash.
    await expect(change(other.accountNumber)).rejects.toThrow(
      'This account cannot be selected.',
    );
    const request = await draft(me);
    const code = emails.get(me.email) ?? '';
    const confirmed = await withdrawals.confirm(me.user.id, me.session.id, {
      id: request.id,
      code,
    });
    expect(confirmed.status).toBe('review');
    expect((await ledger.getWallet(me.user.id)).heldKobo).toBe(101_000);
    expect(
      (await withdrawals.history(me.user.id, 20)).items.map((w) => w.id),
    ).toEqual([request.id]);
    await withdrawals.cancel(me.user.id, request.id);
    expect((await ledger.getWallet(me.user.id)).heldKobo).toBe(0);

    const next = await change(digits(10), '044');
    const done = await withdrawals.confirmBankChange(
      me.user.id,
      me.session.id,
      {
        id: next.id,
        code: emails.get(me.email) ?? '',
      },
    );
    expect(done.status).toBe('verifying');
  });
});

it('still says when a bank account belongs to someone else', async () => {
  const [me, other] = [await buyer(), await buyer()];
  // As if this buyer had not linked a bank yet.
  await ledger.db.user.update({
    where: { id: me.user.id },
    data: { bvnHash: null, bvnCiphertext: null },
  });
  await ledger.db.withdrawalBank.update({
    where: { id: me.bank.id },
    data: { isCurrent: false },
  });
  await expect(
    as(me, () =>
      withdrawals.verifyBank(me.user.id, {
        bankCode: '058',
        accountNumber: other.accountNumber,
        bvn: digits(11),
        firstName: 'Synthetic',
        lastName: 'buyer',
        consent: true,
      }),
    ),
  ).rejects.toMatchObject({
    response: { code: 'BANK_ACCOUNT_ALREADY_LINKED' },
  });
});

it('never links another buyer’s top-up account', async () => {
  const [me, other] = [await buyer(), await buyer()];
  const taken = await ledger.db.virtualAccount.findFirstOrThrow({
    where: { userId: other.user.id },
  });
  await ledger.db.virtualAccount.updateMany({
    where: { userId: me.user.id },
    data: { customerCode: null },
  });
  remote = {
    customerCode: taken.customerCode ?? '',
    bankName: 'Synthetic bank',
    accountNumber: digits(10),
    identified: true,
  };
  const payments = new PaymentService(ledger, provider);
  await expect(
    as(me, () => payments.getAccount(me.user.id)),
  ).rejects.toMatchObject({ status: 409 });
});

it('is set up by the guard for signed-in buyers only, and can be turned off', async () => {
  const [me, other] = [await buyer(), await buyer()];
  const app = await createApi({
    databaseUrl: login.url,
    mode: 'local',
    bidOptions: { enabled: false },
  });
  try {
    // A stand-in for a buggy page: it asks for every wallet.
    const service = app.get(LedgerService);
    vi.spyOn(service, 'getWallet').mockImplementation(
      async () => ({ seen: await service.db.wallet.count() }) as never,
    );
    await (app as NestExpressApplication).listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const seen = async (who: Buyer) => {
      const response = await fetch(base + '/wallet', {
        headers: {
          Authorization: 'Bearer ' + who.token,
          'X-Device-Id': who.device,
        },
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { seen: number }).seen;
    };
    expect(await seen(me)).toBe(1);
    vi.stubEnv('BUYER_ROW_RULES', 'off');
    expect(await seen(other)).toBeGreaterThan(1);
  } finally {
    await app.close();
  }
});
