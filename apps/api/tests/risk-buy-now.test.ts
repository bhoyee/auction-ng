import { beforeAll, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { WithdrawalService } from '../src/withdrawals/withdrawal-service';
import { AuthService } from '../src/auth/auth-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import type { PaymentProvider } from '../src/payments/payment-provider';

// Money in and out (owner 2026-12-03): a Buy Now payment that arrives after
// the reservation ended stays in the wallet with no top-up record; it must
// still count as topped-up money. Its own database: a purchase needs a
// bid-engine runtime, which turns on bid fences for every other test.
let ledger: LedgerService, service: WithdrawalService;
beforeAll(async () => {
  const url = process.env.RISK_BUY_NOW_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated database required');
  ledger = new LedgerService(url);
  const auth = new AuthService({
    databaseUrl: url,
    mode: 'local',
    emailProvider: { async sendCode() {} },
  });
  const unused = async () => {
    throw Error('unused');
  };
  const provider = {
    initializeCard: unused,
    verifySignature: () => false,
    assignAccount: unused,
    async getAccount() {
      return null;
    },
    verifyTransfer: unused,
    async listTransfers() {
      return [];
    },
    sendPayout: unused,
    async verifyPayout() {
      return null;
    },
  } satisfies PaymentProvider;
  service = new WithdrawalService(ledger, auth, provider, { enabled: true });
});

it('counts a Buy Now payment that arrived after the reservation ended as a top-up', async () => {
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
      title: 'Synthetic risk lot',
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
  const namespace = 'test:risk:' + randomUUID() + ':';
  await ledger.db.bidEngineRuntime.create({
    data: { namespace, redisRunId: 'synthetic' },
  });
  const purchase = await ledger.db.purchase.create({
    data: {
      lotId: lot.id,
      userId: user.id,
      walletId: wallet.id,
      namespace,
      requestKey: randomUUID(),
      method: 'bank_transfer',
      status: 'expired',
      priceKobo: 1_000_000n,
      taxKobo: 0n,
      totalKobo: 1_000_000n,
      amountKobo: 1_000_000n,
      processingFeeKobo: 0n,
      creditKobo: 1_000_000n,
      expiresAt: new Date(Date.now() - 60_000),
      providerRef: randomUUID(),
      creditedAt: new Date(),
    },
  });
  // The late payment is credited to the wallet, as the purchase service does.
  await ledger.topup(
    {
      walletId: wallet.id,
      amountKobo: 1_000_000n,
      idempotencyKey: `purchase:credit:${purchase.id}`,
      reference: `purchase:credit:${purchase.id}`,
    },
    'bank',
  );
  const draft = await service.start(user.id, session.id, {
    bankId: bank.id,
    amountKobo: 100000,
    acceptedTotalKobo: service.quote(100000).totalKobo,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: draft.id },
  });
  const code = decryptPii(Buffer.from(row.codeCiphertext), 'withdrawal-code');
  const result = await service.confirm(user.id, session.id, {
    id: draft.id,
    code,
  });
  expect(result.status).toBe('review');
  expect(
    await ledger.db.riskFlag.count({
      where: { userId: user.id, ruleKey: 'money_in_out' },
    }),
  ).toBe(1);
});
