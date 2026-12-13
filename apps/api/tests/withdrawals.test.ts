import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { WithdrawalService } from '../src/withdrawals/withdrawal-service';
import { PayoutRulesService } from '../src/refunds-payouts/payout-rules-service';
import { AuthService } from '../src/auth/auth-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { hashStaffPassword } from '../src/auth/staff-crypto';
import type { PaymentProvider } from '../src/payments/payment-provider';
import { PayoutSetupError } from '../src/payments/payment-provider';
import { createApi } from '../src/app';
import { WalletControlsService } from '../src/payments/wallet-controls-service';
import { PaymentService } from '../src/payments/payment-service';
import { withdrawalAttempt } from '../../mobile/lib/withdrawal-attempt';
import { holdQueuedWithdrawals } from '../src/risk/risk-engine';
import { lagosDay } from '@auction-ng/shared';
import type { AuthIdentity } from '../src/auth/auth-service';
import { ReconciliationService } from '../src/reconciliation/reconciliation-service';
import type { StaffAdminService } from '../src/staff-admin/staff-admin-service';
let ledger: LedgerService, auth: AuthService, service: WithdrawalService;
const codes = new Map<string, string>();
const transfers = new Map<
  string,
  { recipientCode: string; amountKobo: number; status: string; feeKobo: number }
>();
let sends = 0,
  timeout = false,
  setupBlocked = false,
  // Our Paystack balance for transfers (Refunds and payouts, 2026-12-04).
  paystackBalance = 1_000_000_000_000,
  // Runs inside the fake transfer call, for tests that act mid-send.
  onSend: ((reference: string) => Promise<void>) | null = null;
beforeAll(async () => {
  const url =
    process.env.WITHDRAWALS_TEST_DATABASE_URL ??
    process.env.LEDGER_TEST_DATABASE_URL;
  if (!url || !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname))
    throw Error('Isolated database required');
  ledger = new LedgerService(url);
  auth = new AuthService({
    databaseUrl: url,
    mode: 'local',
    emailProvider: {
      async sendCode(email, code, purpose) {
        expect(['withdraw', 'bank-change']).toContain(purpose);
        codes.set(email, code);
      },
    },
  });
  const provider = {
    async initializeCard() {
      throw Error('Unexpected card checkout');
    },
    verifySignature() {
      return false;
    },
    async assignAccount() {
      throw Error('Unexpected account assignment');
    },
    async getAccount() {
      return null;
    },
    async verifyTransfer() {
      throw Error('Unexpected incoming transfer lookup');
    },
    async listTransfers() {
      return [];
    },
    async resolvePayoutAccount() {
      return { accountName: 'Synthetic buyer', bankName: 'Synthetic bank' };
    },
    async payoutCustomer(email: string) {
      return 'CUS_' + email.split('@')[0]?.replaceAll('-', '');
    },
    async validatePayoutCustomer() {},
    async verifyPayoutCustomer() {
      return true;
    },
    async sendPayout(input) {
      sends++;
      await onSend?.(input.reference);
      if (setupBlocked) throw new PayoutSetupError();
      // Paystack debits our balance when the transfer is created.
      paystackBalance -= input.amountKobo + 1000;
      transfers.set(input.reference, {
        ...input,
        status: 'pending',
        feeKobo: 1000,
      });
      if (timeout) throw Error('Simulated ambiguous timeout');
    },
    async verifyPayout(reference) {
      const value = transfers.get(reference);
      return value
        ? { ...value, reference, currency: 'NGN', domain: 'test' }
        : null;
    },
    async payoutBalance() {
      return paystackBalance;
    },
  } satisfies PaymentProvider;
  service = new WithdrawalService(ledger, auth, provider, {
    enabled: true,
  });
});
async function bankFixture() {
  const f = await fixture();
  const bvn = String(
    (BigInt('0x' + randomBytes(5).toString('hex')) % 90000000000n) +
      10000000000n,
  );
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: {
      bvnHash: hashPii(bvn, 'bvn'),
      bvnCiphertext: encryptPii(bvn, 'bvn'),
    },
  });
  return {
    ...f,
    bvn,
    newNumber: String(
      (BigInt('0x' + randomBytes(5).toString('hex')) % 9000000000n) +
        1000000000n,
    ),
  };
}
function changeInput(f: Awaited<ReturnType<typeof bankFixture>>) {
  return {
    bankCode: '09',
    accountNumber: f.newNumber,
    password: 'Example-password-384!',
    consent: true as const,
    idempotencyKey: randomUUID(),
  };
}
it('changes banks only after a bound email code and matching provider identity, retaining frozen history', async () => {
  const f = await bankFixture();
  const originalKey = randomUUID();
  const withdrawal = await start(f, originalKey);
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await service.confirm(f.user.id, f.session.id, { id: withdrawal.id, code });
  await service.process(withdrawal.id);
  const payoutRow = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: withdrawal.id },
  });
  const payout = transfers.get(payoutRow.reference);
  if (!payout) throw Error('Missing transfer');
  payout.status = 'success';
  await service.process(withdrawal.id);
  const oldDraft = await start(f),
    oldDraftCode = codes.get(f.email);
  const input = changeInput(f);
  const challenge = await service.startBankChange(
    f.user.id,
    f.session.id,
    input,
  );
  await expect(
    service.startBankChange(f.user.id, f.session.id, {
      ...input,
      accountNumber: '1111111111',
    }),
  ).rejects.toThrow();
  await expect(
    service.confirmBankChange(randomUUID(), f.session.id, {
      id: challenge.id,
      code: '000000',
    }),
  ).rejects.toThrow();
  const otp = codes.get(f.email);
  if (!otp) throw Error('Missing bank change code');
  await service.confirmBankChange(f.user.id, f.session.id, {
    id: challenge.id,
    code: otp,
  });
  expect((await service.overview(f.user.id)).bank?.id).toBe(f.account.id);
  const changing = await ledger.db.withdrawalBankChange.findUniqueOrThrow({
    where: { id: challenge.id },
  });
  const callback = {
    customer_code: changing.customerCode,
    identification: {
      country: 'NG',
      type: 'bank_account',
      bank_code: '09',
      account_number: f.newNumber,
      bvn: f.bvn,
    },
  };
  await expect(
    service.providerEvent('customeridentification.success', {
      ...callback,
      identification: { ...callback.identification, bvn: '99999999999' },
    }),
  ).rejects.toThrow();
  await service.providerEvent('customeridentification.success', callback);
  await service.providerEvent('customeridentification.success', callback);
  const overview = await service.overview(f.user.id);
  expect(overview.bank?.id).not.toBe(f.account.id);
  expect(overview.bank?.accountLast4).toBe(f.newNumber.slice(-4));
  expect(
    (
      await ledger.db.withdrawal.findUniqueOrThrow({
        where: { id: withdrawal.id },
      })
    ).bankId,
  ).toBe(f.account.id);
  expect(
    (
      await ledger.db.withdrawalBank.findUniqueOrThrow({
        where: { id: f.account.id },
      })
    ).detailsCiphertext,
  ).toEqual(f.account.detailsCiphertext);
  expect(
    (await service.startBankChange(f.user.id, f.session.id, input)).status,
  ).toBe('complete');
  expect((await start(f, originalKey)).id).toBe(withdrawal.id);
  expect(
    (
      await service.confirm(f.user.id, f.session.id, {
        id: withdrawal.id,
        code,
      })
    ).status,
  ).toBe('success');
  if (!oldDraftCode) throw Error('Missing original-bank code');
  await expect(
    service.confirm(f.user.id, f.session.id, {
      id: oldDraft.id,
      code: oldDraftCode,
    }),
  ).rejects.toThrow();
});
it('serializes bank changes against withdrawal confirmation and blocks old-bank drafts after a switch begins', async () => {
  const f = await bankFixture();
  const draft = await start(f),
    withdrawalCode = codes.get(f.email);
  const change = await service.startBankChange(
    f.user.id,
    f.session.id,
    changeInput(f),
  );
  const changeCode = codes.get(f.email);
  if (!withdrawalCode || !changeCode) throw Error('Missing codes');
  const outcomes = await Promise.allSettled([
    service.confirmBankChange(f.user.id, f.session.id, {
      id: change.id,
      code: changeCode,
    }),
    service.confirm(f.user.id, f.session.id, {
      id: draft.id,
      code: withdrawalCode,
    }),
  ]);
  expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(
    1,
  );
  const held = (await ledger.balances(f.wallet.id)).heldKobo;
  const state = await service.getBankChange(f.user.id, change.id);
  expect(state.status === 'verifying' ? held === 0n : held === 101000n).toBe(
    true,
  );
});
it('rejects outstanding withdrawals, wrong codes, changed credentials and other sessions for bank changes', async () => {
  const f = await bankFixture();
  const change = await service.startBankChange(
    f.user.id,
    f.session.id,
    changeInput(f),
  );
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await expect(
    service.confirmBankChange(f.user.id, randomUUID(), { id: change.id, code }),
  ).rejects.toThrow();
  await expect(
    service.confirmBankChange(f.user.id, f.session.id, {
      id: change.id,
      code: code === '000000' ? '111111' : '000000',
    }),
  ).rejects.toThrow();
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: {
      buyerPasswordHash: await hashStaffPassword('Changed-password-384!'),
    },
  });
  await expect(
    service.confirmBankChange(f.user.id, f.session.id, { id: change.id, code }),
  ).rejects.toThrow();
  const other = await bankFixture();
  const draft = await start(other),
    otp = codes.get(other.email);
  if (!otp) throw Error('Missing code');
  await service.confirm(other.user.id, other.session.id, {
    id: draft.id,
    code: otp,
  });
  await expect(
    service.startBankChange(
      other.user.id,
      other.session.id,
      changeInput(other),
    ),
  ).rejects.toThrow();
});
it('expires bank-change codes, caps attempts and preserves one draft after uncertain email delivery', async () => {
  const f = await bankFixture(),
    input = changeInput(f);
  const delivery = vi
    .spyOn(auth, 'sendBankChangeCode')
    .mockRejectedValueOnce(Error('Synthetic SMTP timeout'));
  await expect(
    service.startBankChange(f.user.id, f.session.id, input),
  ).rejects.toThrow();
  const draft = await service.startBankChange(f.user.id, f.session.id, input);
  delivery.mockRestore();
  expect(
    await ledger.db.withdrawalBankChange.count({
      where: { userId: f.user.id },
    }),
  ).toBe(1);
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  for (let i = 0; i < 5; i++)
    await expect(
      service.confirmBankChange(f.user.id, f.session.id, {
        id: draft.id,
        code: code === '000000' ? '111111' : '000000',
      }),
    ).rejects.toThrow();
  await expect(
    service.confirmBankChange(f.user.id, f.session.id, { id: draft.id, code }),
  ).rejects.toThrow();
  expect((await service.getBankChange(f.user.id, draft.id)).status).toBe(
    'expired',
  );
  const next = await service.startBankChange(f.user.id, f.session.id, {
    ...input,
    idempotencyKey: randomUUID(),
  });
  const nextCode = codes.get(f.email);
  if (!nextCode) throw Error('Missing code');
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 360000);
    await expect(
      service.confirmBankChange(f.user.id, f.session.id, {
        id: next.id,
        code: nextCode,
      }),
    ).rejects.toThrow('expired');
  } finally {
    vi.useRealTimers();
  }
});
it('cancels pending bank verification after a password reset without changing the selected account', async () => {
  const f = await bankFixture();
  const draft = await service.startBankChange(
    f.user.id,
    f.session.id,
    changeInput(f),
  );
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await service.confirmBankChange(f.user.id, f.session.id, {
    id: draft.id,
    code,
  });
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: { buyerPasswordHash: await hashStaffPassword('New-password-567!') },
  });
  expect((await service.overview(f.user.id)).bankChange).toBeNull();
  expect((await service.getBankChange(f.user.id, draft.id)).status).toBe(
    'rejected',
  );
  expect((await service.overview(f.user.id)).bank?.id).toBe(f.account.id);
});
afterAll(async () => {
  await auth?.close();
  await ledger?.close();
});
async function fixture(bank = true) {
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
      amountKobo: 1000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    bank ? 'bank' : 'review',
  );
  const session = await ledger.db.authSession.create({
    data: {
      userId: user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const account = await ledger.db.withdrawalBank.create({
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
  return { user, wallet, session, account, email };
}
const inProgress = (error: unknown) =>
  !!error &&
  typeof error === 'object' &&
  'getResponse' in error &&
  typeof error.getResponse === 'function' &&
  (error.getResponse() as { code?: string }).code === 'WITHDRAWAL_IN_PROGRESS';
async function start(
  f: Awaited<ReturnType<typeof fixture>>,
  key = randomUUID(),
) {
  return service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 100000,
    acceptedTotalKobo: 101000,
    password: 'Example-password-384!',
    idempotencyKey: key,
  });
}
it('pauses new withdrawals while allowing an existing draft confirmation and transfer to finish', async () => {
  const controls = new WalletControlsService(ledger),
    f = await fixture(),
    draft = await start(f);
  const adminEmail = randomUUID() + '@example.test';
  const admin = await ledger.db.user.create({
    data: {
      name: 'Synthetic controls admin',
      role: 'admin',
      emailHash: hashPii(adminEmail, 'email'),
      emailCiphertext: encryptPii(adminEmail, 'email'),
    },
  });
  const before = await controls.read();
  const paused = await controls.update(admin.id, {
    depositsEnabled: true,
    withdrawalsEnabled: false,
    expectedRevision: before.revision,
    reason: 'Withdrawal maintenance',
    idempotencyKey: randomUUID(),
  });
  try {
    expect((await service.overview(f.user.id)).enabled).toBe(false);
    await expect(start(f)).rejects.toThrow();
    await expect(service.quoteForBuyer(f.user.id, 100000)).rejects.toThrow();
    expect(
      (
        await service.start(f.user.id, f.session.id, {
          bankId: f.account.id,
          amountKobo: 100000,
          acceptedTotalKobo: 101000,
          password: 'Example-password-384!',
          idempotencyKey: (
            await ledger.db.withdrawal.findUniqueOrThrow({
              where: { id: draft.id },
            })
          ).requestKey,
        })
      ).id,
    ).toBe(draft.id);
    await service.confirm(f.user.id, f.session.id, {
      id: draft.id,
      code: await codeFor(draft.id),
    });
    await service.process(draft.id);
    const row = await ledger.db.withdrawal.findUniqueOrThrow({
        where: { id: draft.id },
      }),
      remote = transfers.get(row.reference);
    if (!remote) throw Error('Missing transfer');
    remote.status = 'success';
    await service.process(draft.id);
    expect((await service.get(f.user.id, draft.id)).status).toBe('success');
  } finally {
    await controls.update(admin.id, {
      depositsEnabled: true,
      withdrawalsEnabled: true,
      expectedRevision: paused.revision,
      reason: 'Resume after test',
      idempotencyKey: randomUUID(),
    });
  }
});
it('serializes new withdrawal admission against a global pause', async () => {
  const controls = new WalletControlsService(ledger),
    f = await fixture();
  const email = randomUUID() + '@example.test';
  const admin = await ledger.db.user.create({
    data: {
      name: 'Synthetic race admin',
      role: 'admin',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
    },
  });
  const before = await controls.read();
  const results = await Promise.allSettled([
    start(f),
    controls.update(admin.id, {
      depositsEnabled: true,
      withdrawalsEnabled: false,
      expectedRevision: before.revision,
      reason: 'Concurrent withdrawal maintenance',
      idempotencyKey: randomUUID(),
    }),
  ]);
  try {
    expect(results[1]?.status).toBe('fulfilled');
    expect(
      await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
    ).toBe(results[0]?.status === 'fulfilled' ? 1 : 0);
    await expect(start(f)).rejects.toThrow();
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
  } finally {
    const current = await controls.read();
    await controls.update(admin.id, {
      depositsEnabled: true,
      withdrawalsEnabled: true,
      expectedRevision: current.revision,
      reason: 'Resume after race test',
      idempotencyKey: randomUUID(),
    });
  }
});
it('admits simultaneous deposits and withdrawals without deadlocking an admin pause', async () => {
  const controls = new WalletControlsService(ledger),
    f = await fixture(),
    email = randomUUID() + '@example.test';
  const admin = await ledger.db.user.create({
    data: {
      name: 'Synthetic parallel admin',
      role: 'admin',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
    },
  });
  const payments = new PaymentService(ledger, {
    async initializeCard(input) {
      return {
        authorizationUrl: 'https://checkout.paystack.com/' + input.reference,
      };
    },
    verifySignature() {
      return false;
    },
    async assignAccount() {
      throw Error('Unexpected DVA');
    },
    async getAccount() {
      return null;
    },
    async verifyTransfer() {
      throw Error('Unexpected payment confirmation');
    },
    async listTransfers() {
      return [];
    },
  });
  const before = await controls.read();
  try {
    const results = await Promise.allSettled([
      payments.initializeCard(f.user.id, {
        amountKobo: 1000000,
        cardType: 'local',
        feePolicy: 'paystack-card-local-v1',
        acceptedFeeKobo: 25000,
        acceptedCreditKobo: 975000,
        consent: true,
        idempotencyKey: randomUUID(),
      }),
      start(f),
      controls.update(admin.id, {
        depositsEnabled: false,
        withdrawalsEnabled: false,
        expectedRevision: before.revision,
        reason: 'Concurrent wallet maintenance',
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect(results[2]?.status).toBe('fulfilled');
    for (const result of results.slice(0, 2))
      if (result.status === 'rejected')
        expect(String(result.reason)).toContain('temporarily paused');
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
  } finally {
    const current = await controls.read();
    await controls.update(admin.id, {
      depositsEnabled: true,
      withdrawalsEnabled: true,
      expectedRevision: current.revision,
      reason: 'Resume after concurrency test',
      idempotencyKey: randomUUID(),
    });
  }
});
it('cancels an owned draft idempotently without moving funds or sending a transfer', async () => {
  const f = await fixture(),
    draft = await start(f),
    code = codes.get(f.email);
  await expect(service.cancel(randomUUID(), draft.id)).rejects.toThrow();
  const before = await ledger.balances(f.wallet.id),
    sent = sends;
  const receipts = await Promise.all(
    [1, 2, 3].map(() => service.cancel(f.user.id, draft.id)),
  );
  expect(receipts.every((row) => row.status === 'cancelled')).toBe(true);
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  if (!code) throw Error('Missing code');
  expect(
    (await service.confirm(f.user.id, f.session.id, { id: draft.id, code }))
      .status,
  ).toBe('cancelled');
  await service.process(draft.id);
  expect(sends).toBe(sent);
});
it('releases an under-review withdrawal reservation exactly once with no retained fees', async () => {
  const f = await fixture(false),
    draft = await start(f),
    code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await service.confirm(f.user.id, f.session.id, { id: draft.id, code });
  const receipts = await Promise.all(
    [1, 2, 3].map(() => service.cancel(f.user.id, draft.id)),
  );
  expect(receipts[0]).toMatchObject({
    status: 'cancelled',
    settledFeeKobo: 0,
    returnedKobo: 101000,
  });
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1000000n,
    heldKobo: 0n,
  });
  expect(
    await ledger.db.ledgerTransaction.count({
      where: { idempotencyKey: `withdraw:cancel:${draft.id}` },
    }),
  ).toBe(1);
  expect(
    await ledger.db.notification.count({
      where: {
        userId: f.user.id,
        reference: `withdrawal:${draft.id}:cancelled`,
      },
    }),
  ).toBe(1);
});
it('serializes cancellation against finance approval and protects approved automatic withdrawals', async () => {
  const f = await fixture(false),
    draft = await start(f),
    code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await service.confirm(f.user.id, f.session.id, { id: draft.id, code });
  const finance = await ledger.db.user.create({
    data: {
      name: 'Synthetic finance',
      role: 'finance',
      emailHash: hashPii(randomUUID() + '@example.test', 'email'),
      emailCiphertext: encryptPii('finance@example.test', 'email'),
    },
  });
  const outcomes = await Promise.allSettled([
    service.cancel(f.user.id, draft.id),
    service.review(finance.id, draft.id, true, 'Synthetic approval'),
  ]);
  expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
  const result = await service.get(f.user.id, draft.id),
    balance = await ledger.balances(f.wallet.id);
  expect(
    result.status === 'cancelled'
      ? balance.heldKobo === 0n
      : result.status === 'queued' && balance.heldKobo === 101000n,
  ).toBe(true);
  const automatic = await fixture(),
    approved = await start(automatic),
    automaticCode = codes.get(automatic.email);
  if (!automaticCode) throw Error('Missing code');
  await service.confirm(automatic.user.id, automatic.session.id, {
    id: approved.id,
    code: automaticCode,
  });
  await expect(service.cancel(automatic.user.id, approved.id)).rejects.toThrow(
    'approved',
  );
  expect((await ledger.balances(automatic.wallet.id)).heldKobo).toBe(101000n);
});
it('serializes draft cancellation against confirmation without releasing approved funds', async () => {
  const f = await fixture(),
    draft = await start(f),
    code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await Promise.allSettled([
    service.cancel(f.user.id, draft.id),
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
  ]);
  const receipt = await service.get(f.user.id, draft.id),
    balance = await ledger.balances(f.wallet.id);
  expect(
    receipt.status === 'cancelled'
      ? balance.heldKobo === 0n
      : receipt.status === 'queued' && balance.heldKobo === 101000n,
  ).toBe(true);
});
it('checks principal plus fees against available funds before showing a quote', async () => {
  const f = await fixture();
  const before = await ledger.balances(f.wallet.id);
  await expect(service.quoteForBuyer(f.user.id, 999000)).rejects.toThrow(
    'Insufficient funds',
  );
  expect(await service.quoteForBuyer(f.user.id, 997500)).toMatchObject({
    totalKobo: 1000000,
  });
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(0);
  expect(codes.has(f.email)).toBe(false);
});
it('excludes reserved funds from quote eligibility and rechecks after a successful quote', async () => {
  const f = await fixture();
  const quote = await service.quoteForBuyer(f.user.id, 997500);
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: quote.amountKobo,
    acceptedTotalKobo: quote.totalKobo,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  await ledger.hold({
    walletId: f.wallet.id,
    holdId: randomUUID(),
    amountKobo: 100000n,
    reference: randomUUID(),
    idempotencyKey: randomUUID(),
  });
  await expect(service.quoteForBuyer(f.user.id, 997500)).rejects.toThrow(
    'Insufficient funds',
  );
  const code = codes.get(f.email);
  if (!code) throw Error('Missing synthetic code');
  await expect(
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
  ).rejects.toThrow('Available wallet funds are too low');
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(100000n);
});
it('reports provider account setup without releasing funds and recovers once using the same reference', async () => {
  const f = await fixture();
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 100000,
    acceptedTotalKobo: 101000,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  setupBlocked = true;
  try {
    await service.process(draft.id);
    const blocked = await service.get(f.user.id, draft.id);
    expect(blocked.status).toBe('pending');
    expect(blocked.processingIssue).toBe('provider_account');
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
    const original = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(transfers.has(original.reference)).toBe(false);
    setupBlocked = false;
    await ledger.db.withdrawal.update({
      where: { id: draft.id },
      data: { attemptedAt: original.attemptedAt },
    });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31000);
    try {
      await service.process(draft.id);
    } finally {
      vi.restoreAllMocks();
    }
    const transfer = transfers.get(original.reference);
    if (!transfer) throw Error('Missing retried transfer');
    transfer.status = 'success';
    await Promise.all([service.process(draft.id), service.process(draft.id)]);
    const result = await service.get(f.user.id, draft.id);
    expect(result.status).toBe('success');
    expect(result.processingIssue).toBeNull();
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
    expect(
      await ledger.db.ledgerTransaction.count({
        where: { reference: `withdraw:pay:${draft.id}` },
      }),
    ).toBe(1);
  } finally {
    setupBlocked = false;
  }
});
it('holds once, sends once after an ambiguous response, then settles from verified provider state', async () => {
  const f = await fixture();
  const draft = await start(f);
  const code = codes.get(f.email);
  if (!code) throw Error('Missing synthetic code');
  await Promise.all([
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
  ]);
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
  timeout = true;
  const before = sends;
  await service.process(draft.id);
  timeout = false;
  await service.process(draft.id);
  expect(sends - before).toBe(1);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: draft.id },
  });
  const transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'success';
  await Promise.all([service.process(draft.id), service.process(draft.id)]);
  expect((await service.get(f.user.id, draft.id)).status).toBe('success');
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(899000n);
  transfer.status = 'reversed';
  transfer.feeKobo = 0;
  await service.process(draft.id);
  await service.process(draft.id);
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(1000000n);
});
it('keeps card-funded withdrawals in review and protects ownership and bad codes', async () => {
  const f = await fixture(false);
  const draft = await start(f);
  await expect(service.get(randomUUID(), draft.id)).rejects.toThrow();
  await expect(
    service.confirm(f.user.id, f.session.id, {
      id: draft.id,
      code: codes.get(f.email) === '000000' ? '111111' : '000000',
    }),
  ).rejects.toThrow();
  expect(
    (await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: draft.id } }))
      .attempts,
  ).toBe(1);
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await service.confirm(f.user.id, f.session.id, { id: draft.id, code });
  expect((await service.get(f.user.id, draft.id)).status).toBe('review');
  const before = sends;
  await service.process(draft.id);
  expect(sends).toBe(before);
});
async function codeFor(id: string) {
  const row = await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } });
  return decryptPii(Buffer.from(row.codeCiphertext), 'withdrawal-code');
}
/** Sends a confirmed withdrawal and settles it as paid by the bank. */
async function settle(id: string) {
  await service.process(id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } });
  const transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'success';
  await service.process(id);
  expect(
    (await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } })).status,
  ).toBe('success');
}
it('enforces the WAT daily limit under parallel confirmation', async () => {
  const f = await fixture();
  await ledger.topup(
    {
      walletId: f.wallet.id,
      amountKobo: 100000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    'bank',
  );
  // One withdrawal at a time (2026-12-03), so the limit counts the day's
  // earlier withdrawals: the second one is refused at confirmation.
  const big = () =>
    service.start(f.user.id, f.session.id, {
      bankId: f.account.id,
      amountKobo: 30000000,
      acceptedTotalKobo: 30010000,
      password: 'Example-password-384!',
      idempotencyKey: randomUUID(),
    });
  const first = await big();
  await service.confirm(f.user.id, f.session.id, {
    id: first.id,
    code: await codeFor(first.id),
  });
  // Above the approval amount (₦50,000, 2026-12-04): finance approves first.
  const approverEmail = randomUUID() + '@example.test';
  const approver = await ledger.db.user.create({
    data: {
      name: 'Synthetic finance',
      role: 'finance',
      emailHash: hashPii(approverEmail, 'email'),
      emailCiphertext: encryptPii(approverEmail, 'email'),
    },
  });
  await service.review(approver.id, first.id, true, 'Synthetic approval');
  await settle(first.id);
  const second = await big();
  const code = await codeFor(second.id);
  const results = await Promise.allSettled(
    [1, 2, 3].map(() =>
      service.confirm(f.user.id, f.session.id, { id: second.id, code }),
    ),
  );
  expect(results.every((row) => row.status === 'rejected')).toBe(true);
  for (const row of results)
    if (row.status === 'rejected')
      expect(String(row.reason)).toContain('daily withdrawal limit');
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
});
it('serializes a withdrawal against a competing bid reservation without overspending', async () => {
  const f = await fixture();
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 900000,
    acceptedTotalKobo: 902500,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  const code = await codeFor(draft.id);
  const results = await Promise.allSettled([
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
    ledger.hold({
      walletId: f.wallet.id,
      holdId: randomUUID(),
      amountKobo: 200000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    }),
  ]);
  expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
  expect(
    (await ledger.balances(f.wallet.id)).availableKobo,
  ).toBeGreaterThanOrEqual(0n);
});
it('expires codes and rejects reused keys, changed fees and mismatched verified transfer details', async () => {
  const f = await fixture();
  const key = randomUUID();
  const draft = await start(f, key);
  expect((await start(f, key)).id).toBe(draft.id);
  await expect(
    service.start(f.user.id, f.session.id, {
      bankId: f.account.id,
      amountKobo: 100001,
      acceptedTotalKobo: 101001,
      password: 'Example-password-384!',
      idempotencyKey: key,
    }),
  ).rejects.toThrow();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 360000);
  try {
    await expect(
      service.confirm(f.user.id, f.session.id, {
        id: draft.id,
        code: await codeFor(draft.id),
      }),
    ).rejects.toThrow();
  } finally {
    vi.useRealTimers();
  }
  // Its clock-time expiry hasn't passed in real time; clear it for the next.
  await service.cancel(f.user.id, draft.id);
  const next = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: next.id,
    code: await codeFor(next.id),
  });
  await service.process(next.id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: next.id },
  });
  const transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'success';
  transfer.recipientCode = 'RCP_other';
  await expect(service.process(next.id)).rejects.toThrow();
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
});
it('verifies the immutable bank identity only from matching callback details plus provider re-fetch', async () => {
  const email = randomUUID() + '@example.test';
  const user = await ledger.db.user.create({
    data: {
      name: 'Editable profile',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
    },
  });
  const customer = 'CUS_' + randomUUID().replaceAll('-', '');
  let identified = false;
  const provider = {
    async resolvePayoutAccount() {
      return { accountName: 'AMINA YUSUF', bankName: 'Synthetic bank' };
    },
    async payoutCustomer() {
      return customer;
    },
    async validatePayoutCustomer() {},
    async verifyPayoutCustomer() {
      return identified;
    },
  } as unknown as PaymentProvider;
  const flow = new WithdrawalService(ledger, auth, provider, { enabled: true });
  const bank = await flow.verifyBank(user.id, {
    bankCode: '058',
    accountNumber: '0123456789',
    bvn: '22222222222',
    firstName: 'Amina',
    lastName: 'Yusuf',
    consent: true,
  });
  expect(bank.status).toBe('pending');
  const data = {
    customer_code: customer,
    identification: {
      country: 'NG',
      type: 'bank_account',
      bank_code: '058',
      account_number: '012****789',
      bvn: '222*****222',
    },
  };
  await expect(
    flow.providerEvent('customeridentification.success', data),
  ).rejects.toThrow();
  identified = true;
  await expect(
    flow.providerEvent('customeridentification.success', {
      ...data,
      identification: { ...data.identification, account_number: '999****999' },
    }),
  ).rejects.toThrow();
  await flow.providerEvent('customeridentification.success', data);
  expect((await flow.overview(user.id)).bank?.status).toBe('verified');
  expect(JSON.stringify(await flow.overview(user.id))).not.toContain(
    '22222222222',
  );
});
it('rejects unauthenticated and non-worker access to withdrawal routes', async () => {
  const app = await createApi({
    databaseUrl:
      process.env.WITHDRAWALS_TEST_DATABASE_URL ??
      process.env.LEDGER_TEST_DATABASE_URL,
    mode: 'local',
    bidOptions: { enabled: false },
  });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  try {
    for (const path of [
      '/withdrawals',
      '/withdrawals/overview',
      '/admin/withdrawals/' + randomUUID() + '/review',
    ]) {
      const response = await fetch(base + path, {
        method: path.startsWith('/admin') ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        ...(path.startsWith('/admin') ? { body: '{}' } : {}),
      });
      expect(response.status).toBe(401);
    }
    expect(
      (
        await fetch(base + '/internal/withdrawals/process', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(401);
  } finally {
    await app.close();
  }
});
it('requires finance permission and records one review decision without losing reserved funds', async () => {
  const f = await fixture(false),
    draft = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await expect(
    service.review(f.user.id, draft.id, true, 'Synthetic review'),
  ).rejects.toThrow();
  const email = randomUUID() + '@example.test';
  const finance = await ledger.db.user.create({
    data: {
      name: 'Synthetic finance',
      role: 'finance',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
    },
  });
  await service.review(finance.id, draft.id, false, 'Synthetic rejection');
  await service.review(finance.id, draft.id, false, 'Synthetic rejection');
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(1000000n);
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: draft.id, action: 'withdrawal.rejected' },
    }),
  ).toBe(1);
  const next = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: next.id,
    code: await codeFor(next.id),
  });
  await service.review(finance.id, next.id, true, 'Synthetic approval');
  expect((await service.get(f.user.id, next.id)).status).toBe('queued');
});
it('returns a failed small transfer less only its confirmed retained provider fee', async () => {
  const f = await fixture(),
    draft = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await service.process(draft.id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: draft.id },
    }),
    transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'failed';
  transfer.feeKobo = 500;
  await service.process(draft.id);
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(999500n);
  expect(await service.get(f.user.id, draft.id)).toMatchObject({
    status: 'failed',
    settledFeeKobo: 500,
    returnedKobo: 100500,
  });
});
it('recovers a crash before provider submission using the original reference', async () => {
  const f = await fixture(),
    draft = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await ledger.db.withdrawal.update({
    where: { id: draft.id },
    data: { status: 'processing', attemptedAt: new Date(Date.now() - 60000) },
  });
  const before = sends;
  await service.process(draft.id);
  await service.process(draft.id);
  expect(sends - before).toBe(1);
  expect((await service.get(f.user.id, draft.id)).status).toBe('pending');
});
// Owner rule (2026-12-04): a failed ₦10,000+ transfer gives back what
// Paystack returned at once; the ₦50 stamp duty waits apart until finance
// confirms what Paystack did with it. GiddyDeal never pays it.
async function failedLevyWithdrawal(feeKept: number, status = 'reversed') {
  const f = await fixture();
  await ledger.topup(
    {
      walletId: f.wallet.id,
      amountKobo: 1000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    'bank',
  );
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 1000000,
    acceptedTotalKobo: 1007500,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await service.process(draft.id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: draft.id },
    }),
    transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = status;
  transfer.feeKobo = feeKept;
  await service.process(draft.id);
  return { f, id: draft.id };
}
async function levyFinance() {
  const email = randomUUID() + '@example.test';
  return ledger.db.user.create({
    data: {
      name: 'Synthetic finance',
      role: 'finance',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
    },
  });
}
it('returns a failed ₦10,000 transfer at once and sets only the ₦50 stamp duty apart', async () => {
  const { f, id } = await failedLevyWithdrawal(0);
  // ₦20,000 funded; ₦10,000 + ₦25 fee + ₦50 duty set aside, then failed.
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1995000n,
    heldKobo: 5000n,
  });
  const row = await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } });
  expect(row).toMatchObject({
    status: 'reversed',
    levyStatus: 'waiting',
    settledFeeKobo: 0n,
    returnedKobo: 1002500n,
  });
  expect(row.levyHoldId).not.toBeNull();
  // The buyer is told about the ₦50.
  const notice = await ledger.db.notification.findFirstOrThrow({
    where: { reference: `withdrawal:${id}:reversed` },
  });
  expect(notice).toBeTruthy();
  // Processing the same failure again moves nothing.
  await service.process(id);
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(5000n);
  const finance = await levyFinance();
  await expect(
    service.settleLevy(f.user.id, id, 'returned', 'Mine'),
  ).rejects.toThrow();
  // Five clicks at once return the ₦50 exactly once.
  await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      service.settleLevy(finance.id, id, 'returned', 'Credited back 5 Dec'),
    ),
  );
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 2000000n,
    heldKobo: 0n,
  });
  expect(
    await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } }),
  ).toMatchObject({ levyStatus: 'returned', returnedKobo: 1007500n });
  expect(
    await ledger.db.auditLog.count({
      where: { entityId: id, action: 'withdrawal.levy_returned' },
    }),
  ).toBe(1);
  expect(
    await ledger.db.notification.count({
      where: { reference: `withdrawal:${id}:levy_returned` },
    }),
  ).toBe(1);
  // Settled once: the other answer is refused and nothing moves.
  await expect(
    service.settleLevy(finance.id, id, 'kept', 'Changed mind'),
  ).rejects.toThrow('no stamp duty waiting');
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(2000000n);
  // The database refuses to move it backwards too.
  await expect(
    ledger.db.withdrawal.update({
      where: { id },
      data: { levyStatus: 'waiting' },
    }),
  ).rejects.toThrow();
});
it('lets the buyer bear the ₦50 when Paystack kept it, and only Paystack’s own fee blocks a retry', async () => {
  // Paystack reports ₦75 kept: ₦25 fee + ₦50 duty. The fee is settled now;
  // the ₦50 still waits for finance.
  const { f, id } = await failedLevyWithdrawal(7500, 'failed');
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1992500n,
    heldKobo: 5000n,
  });
  const finance = await levyFinance();
  await expect(service.retry(finance.id, id, 'Again')).rejects.toThrow(
    'money is back',
  );
  await service.settleLevy(finance.id, id, 'kept', 'Not in balance history');
  await service.settleLevy(finance.id, id, 'kept', 'Not in balance history');
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1992500n,
    heldKobo: 0n,
  });
  expect(
    await ledger.db.withdrawal.findUniqueOrThrow({ where: { id } }),
  ).toMatchObject({
    levyStatus: 'kept',
    settledFeeKobo: 7500n,
    returnedKobo: 1000000n,
  });
  // With Paystack keeping none of its fee, a retry is allowed while the ₦50
  // is still being settled.
  const other = await failedLevyWithdrawal(0);
  const retry = await service.retry(finance.id, other.id, 'Bank was down');
  expect(retry).toMatchObject({ status: 'queued', retryOfId: other.id });
  expect(await ledger.balances(other.f.wallet.id)).toMatchObject({
    availableKobo: 1995000n - 1007500n,
    heldKobo: 1007500n + 5000n,
  });
});
it('keeps the ₦50 with a reversed sent transfer until finance settles it', async () => {
  const f = await fixture();
  await ledger.topup(
    {
      walletId: f.wallet.id,
      amountKobo: 1000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    'bank',
  );
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 1000000,
    acceptedTotalKobo: 1007500,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await service.process(draft.id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: draft.id },
    }),
    transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'success';
  transfer.feeKobo = 7500;
  await service.process(draft.id);
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(992500n);
  transfer.status = 'reversed';
  transfer.feeKobo = 0;
  await service.process(draft.id);
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1995000n,
    heldKobo: 0n,
  });
  expect(
    await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: draft.id } }),
  ).toMatchObject({ levyStatus: 'waiting', levyHoldId: null });
  const finance = await levyFinance();
  await Promise.allSettled([
    service.settleLevy(finance.id, draft.id, 'returned', 'Credited back'),
    service.settleLevy(finance.id, draft.id, 'returned', 'Credited back'),
  ]);
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(2000000n);
});

it('settles a failed ₦10,000 transfer on a wallet frozen after it was sent', async () => {
  const f = await fixture();
  await ledger.topup(
    {
      walletId: f.wallet.id,
      amountKobo: 1000000n,
      idempotencyKey: randomUUID(),
      reference: randomUUID(),
    },
    'bank',
  );
  const draft = await service.start(f.user.id, f.session.id, {
    bankId: f.account.id,
    amountKobo: 1000000,
    acceptedTotalKobo: 1007500,
    password: 'Example-password-384!',
    idempotencyKey: randomUUID(),
  });
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await service.process(draft.id);
  const finance = await levyFinance();
  await ledger.db.walletFreeze.create({
    data: {
      walletId: f.wallet.id,
      reason: 'Synthetic freeze after the transfer left',
      frozenById: finance.id,
      freezeKey: randomUUID(),
    },
  });
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: draft.id },
    }),
    transfer = transfers.get(row.reference);
  if (!transfer) throw Error('Missing transfer');
  transfer.status = 'failed';
  transfer.feeKobo = 0;
  await service.process(draft.id);
  expect(
    await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: draft.id } }),
  ).toMatchObject({ status: 'failed', levyStatus: 'waiting' });
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1995000n,
    heldKobo: 5000n,
  });
  // A frozen wallet still refuses new holds of any other kind.
  await expect(
    ledger.hold({
      walletId: f.wallet.id,
      amountKobo: 100n,
      holdId: randomUUID(),
      idempotencyKey: randomUUID(),
      reference: 'bid:' + randomUUID(),
    }),
  ).rejects.toThrow('frozen');
  await service.settleLevy(finance.id, draft.id, 'kept', 'Paystack kept it');
  expect(await ledger.balances(f.wallet.id)).toMatchObject({
    availableKobo: 1995000n,
    heldKobo: 0n,
  });
});
it('requires an enrolled authenticator after withdrawal email verification and preserves exactly-once holds under concurrent retries', async () => {
  const { newTotpSecret, totpCode } = await import('../src/auth/staff-crypto');
  const f = await fixture(),
    secret = newTotpSecret();
  await ledger.db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: f.user.id },
      data: { authenticatorEnabled: true },
    });
    await tx.buyerAuthenticator.create({
      data: {
        userId: f.user.id,
        secretCiphertext: encryptPii(secret, 'buyer-totp'),
      },
    });
  });
  const draft = await start(f),
    code = codes.get(f.email);
  if (!code) throw Error('Missing email code');
  const before = await ledger.balances(f.wallet.id);
  await expect(
    service.confirm(f.user.id, f.session.id, { id: draft.id, code }),
  ).rejects.toMatchObject({ status: 422 });
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  const input = {
    id: draft.id,
    code,
    factor: {
      method: 'authenticator' as const,
      code: totpCode(secret, Math.floor(Date.now() / 30000)),
    },
  };
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      service.confirm(f.user.id, f.session.id, input),
    ),
  );
  expect(results.every((row) => row.id === draft.id)).toBe(true);
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
  // A second withdrawal waits until the first is finished (2026-12-03).
  expect(inProgress(await start(f).catch((error: unknown) => error))).toBe(
    true,
  );
  await settle(draft.id);
  const second = await start(f),
    secondCode = codes.get(f.email);
  if (!secondCode) throw Error('Missing second email');
  await expect(
    service.confirm(f.user.id, f.session.id, {
      ...input,
      id: second.id,
      code: secondCode,
    }),
  ).rejects.toMatchObject({
    response: { code: 'TWO_FACTOR_INVALID' },
  });
  // The reused authenticator code holds nothing for the second one.
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
});

it('does not switch an enrolled buyer bank without the additional factor after a valid email code', async () => {
  const { newTotpSecret, totpCode } = await import('../src/auth/staff-crypto');
  const f = await bankFixture(),
    secret = newTotpSecret();
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: { authenticatorEnabled: true },
  });
  await ledger.db.buyerAuthenticator.create({
    data: {
      userId: f.user.id,
      secretCiphertext: encryptPii(secret, 'buyer-totp'),
    },
  });
  const change = await service.startBankChange(
    f.user.id,
    f.session.id,
    changeInput(f),
  );
  const code = codes.get(f.email);
  if (!code) throw Error('Missing code');
  await expect(
    service.confirmBankChange(f.user.id, f.session.id, { id: change.id, code }),
  ).rejects.toMatchObject({ status: 422 });
  expect((await service.overview(f.user.id)).bank?.id).toBe(f.account.id);
  await service.confirmBankChange(f.user.id, f.session.id, {
    id: change.id,
    code,
    factor: {
      method: 'authenticator',
      code: totpCode(secret, Math.floor(Date.now() / 30000)),
    },
  });
});

it('corrects withdrawal password while preserving one draft across concurrent exact retries', async () => {
  const f = await fixture();
  const before = await ledger.balances(f.wallet.id);
  const sendsBefore = sends;
  const attempt = {
    bankId: f.account.id,
    amountKobo: 100000,
    acceptedTotalKobo: 101000,
    password: 'Synthetic-incorrect-384!',
    idempotencyKey: randomUUID(),
  };
  await expect(service.start(f.user.id, f.session.id, attempt)).rejects.toThrow(
    'Check your password',
  );
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(0);
  const corrected = withdrawalAttempt(attempt, {
    ...attempt,
    password: 'Example-password-384!',
  });
  const [first, second] = await Promise.all([
    service.start(f.user.id, f.session.id, corrected),
    service.start(f.user.id, f.session.id, corrected),
  ]);
  expect(first.id).toBe(second.id);
  expect((await service.start(f.user.id, f.session.id, corrected)).id).toBe(
    first.id,
  );
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(1);
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  const wrongCode = codes.get(f.email) === '000000' ? '111111' : '000000';
  await expect(
    service.confirm(f.user.id, f.session.id, { id: first.id, code: wrongCode }),
  ).rejects.toThrow();
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  expect(sends).toBe(sendsBefore);
});

async function rotatedWithdrawal() {
  const f = await fixture();
  const deviceId = randomUUID(),
    refreshToken = randomBytes(32).toString('base64url');
  await ledger.db.authSession.update({
    where: { id: f.session.id },
    data: {
      client: 'mobile',
      deviceHash: hashPii(`mobile:${deviceId}`, 'auth-device'),
      refreshHash: hashPii(refreshToken, 'auth-token'),
    },
  });
  const draft = await start(f),
    code = codes.get(f.email);
  if (!code) throw Error('Missing synthetic withdrawal code');
  const tokens = await auth.refresh(
    { client: 'mobile', deviceId, refreshToken },
    refreshToken,
    'rotation-test',
  );
  const current = await ledger.db.authSession.findUniqueOrThrow({
    where: { accessHash: hashPii(tokens.accessToken, 'auth-token') },
  });
  return { ...f, draft, code, deviceId, refreshToken, tokens, current };
}

it('withdrawal rotation accepts a real token refresh with concurrent exactly-once confirmation', async () => {
  const f = await rotatedWithdrawal();
  const { newTotpSecret, totpCode } = await import('../src/auth/staff-crypto');
  const secret = newTotpSecret();
  await ledger.db.user.update({
    where: { id: f.user.id },
    data: { authenticatorEnabled: true },
  });
  await ledger.db.buyerAuthenticator.create({
    data: {
      userId: f.user.id,
      secretCiphertext: encryptPii(secret, 'buyer-totp'),
    },
  });
  const before = await ledger.balances(f.wallet.id),
    input = { id: f.draft.id, code: f.code };
  await expect(
    service.confirm(f.user.id, f.current.id, input),
  ).rejects.toMatchObject({ status: 422 });
  const badCode = f.code === '000000' ? '000001' : '000000';
  await expect(
    service.confirm(f.user.id, f.current.id, { ...input, code: badCode }),
  ).rejects.toMatchObject({ status: 400 });
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      service.confirm(f.user.id, f.current.id, {
        ...input,
        factor: {
          method: 'authenticator',
          code: totpCode(secret, Math.floor(Date.now() / 30000)),
        },
      }),
    ),
  );
  expect(
    results.every((r) => r.id === f.draft.id && r.status === 'queued'),
  ).toBe(true);
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
  expect(
    (
      await ledger.db.withdrawal.findUniqueOrThrow({
        where: { id: f.draft.id },
      })
    ).sessionId,
  ).toBe(f.session.id);
});

it.each([
  'family',
  'device',
  'client',
  'expired',
  'revoked',
  'version',
  'password',
  'origin-expired',
  'origin-version',
  'no-mfa',
  'beyond-app-lifetime',
] as const)(
  'withdrawal rotation rejects %s changes without reserving funds',
  async (change) => {
    const f = await rotatedWithdrawal(),
      before = await ledger.balances(f.wallet.id);
    if (change === 'family')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: { familyId: randomUUID() },
      });
    if (change === 'device')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: { deviceHash: '1'.repeat(64) },
      });
    if (change === 'client')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: { client: 'web' },
      });
    if (change === 'expired')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: {
          createdAt: new Date(0),
          expiresAt: new Date(1000),
          accessExpiresAt: new Date(1000),
        },
      });
    if (change === 'revoked')
      await auth.logout(
        {
          client: 'mobile',
          deviceId: f.deviceId,
          refreshToken: f.tokens.refreshToken,
        },
        f.tokens.refreshToken,
        'rotation-test',
      );
    if (change === 'version')
      await ledger.db.user.update({
        where: { id: f.user.id },
        data: { authenticatorVersion: { increment: 1 } },
      });
    if (change === 'password')
      await ledger.db.user.update({
        where: { id: f.user.id },
        data: {
          buyerPasswordHash: await hashStaffPassword(
            'Changed-synthetic-password-384!',
          ),
        },
      });
    if (change === 'origin-expired')
      await ledger.db.authSession.update({
        where: { id: f.session.id },
        data: {
          createdAt: new Date(0),
          expiresAt: new Date(1000),
          accessExpiresAt: new Date(1000),
        },
      });
    if (change === 'origin-version')
      await ledger.db.authSession.update({
        where: { id: f.session.id },
        data: { authenticatorVersion: 1 },
      });
    if (change === 'no-mfa')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: { buyerMfa: false },
      });
    // An app sign-in renews to 90 days ahead (2026-12-13), never further.
    if (change === 'beyond-app-lifetime')
      await ledger.db.authSession.update({
        where: { id: f.current.id },
        data: { expiresAt: new Date(Date.now() + 91 * 24 * 60 * 60_000) },
      });
    await expect(
      service.confirm(f.user.id, f.current.id, {
        id: f.draft.id,
        code: f.code,
      }),
    ).rejects.toThrow();
    expect(await ledger.balances(f.wallet.id)).toEqual(before);
    expect(
      (
        await ledger.db.withdrawal.findUniqueOrThrow({
          where: { id: f.draft.id },
        })
      ).holdId,
    ).toBeNull();
  },
);

it('withdrawal rotation rejects the successor after refresh-token replay revokes its family', async () => {
  const f = await rotatedWithdrawal(),
    before = await ledger.balances(f.wallet.id);
  await expect(
    auth.refresh(
      {
        client: 'mobile',
        deviceId: f.deviceId,
        refreshToken: f.refreshToken,
      },
      f.refreshToken,
      'rotation-test',
    ),
  ).rejects.toThrow();
  await expect(
    service.confirm(f.user.id, f.current.id, { id: f.draft.id, code: f.code }),
  ).rejects.toThrow();
  expect(await ledger.balances(f.wallet.id)).toEqual(before);
});

// One withdrawal in progress at a time (owner, 2026-12-03).
it('refuses a second withdrawal while a draft is waiting for its code', async () => {
  const f = await fixture(),
    key = randomUUID(),
    first = await start(f, key);
  // An exact retry still answers with the same draft.
  expect((await start(f, key)).id).toBe(first.id);
  const second = await start(f).catch((error: unknown) => error);
  expect(inProgress(second)).toBe(true);
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(1);
  // Cancelling it frees the buyer to start again.
  await service.cancel(f.user.id, first.id);
  const next = await start(f);
  expect(next.id).not.toBe(first.id);
});
it('lets a new withdrawal start once the draft expires or runs out of attempts', async () => {
  const f = await fixture(),
    first = await start(f);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 360000);
  let second;
  try {
    second = await start(f);
  } finally {
    vi.useRealTimers();
  }
  expect(second.id).not.toBe(first.id);
  // Back in real time the first draft is live again, so retire it.
  await service.cancel(f.user.id, first.id);
  await ledger.db.withdrawal.update({
    where: { id: second.id },
    data: { attempts: 5 },
  });
  expect((await start(f)).id).not.toBe(second.id);
});
it('refuses a new withdrawal while one is under review, queued or being sent', async () => {
  // Under review (funds that need checking), then cancelled by the buyer.
  const f = await fixture(false),
    draft = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  expect(
    (await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: draft.id } }))
      .status,
  ).toBe('review');
  expect(inProgress(await start(f).catch((error: unknown) => error))).toBe(
    true,
  );
  await service.cancel(f.user.id, draft.id);
  await expect(start(f)).resolves.toMatchObject({ status: 'draft' });

  // Queued, then on its way to the bank.
  const g = await fixture(),
    sent = await start(g);
  await service.confirm(g.user.id, g.session.id, {
    id: sent.id,
    code: await codeFor(sent.id),
  });
  for (const status of ['queued', 'processing', 'pending']) {
    if (status !== 'queued')
      await ledger.db.withdrawal.update({
        where: { id: sent.id },
        data: { status },
      });
    expect(inProgress(await start(g).catch((error: unknown) => error))).toBe(
      true,
    );
  }
});
it('creates exactly one draft from parallel starts with different keys', async () => {
  const f = await fixture();
  const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => start(f)));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  for (const r of results)
    if (r.status === 'rejected') expect(inProgress(r.reason)).toBe(true);
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(1);
});
it('never confirms a second withdrawal while another is held, even from an older draft', async () => {
  const f = await fixture(),
    first = await start(f);
  // A second draft made before the rule existed.
  const older = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: first.id },
  });
  const otherId = randomUUID();
  await ledger.db.withdrawal.create({
    data: {
      ...older,
      id: otherId,
      // Each withdrawal gets its own PAY- number (2026-12-04).
      number: undefined,
      requestKey: randomUUID(),
      reference: 'wd_' + otherId.replaceAll('-', ''),
      codeHash: hashPii(otherId + ':123456', 'withdrawal-code'),
      codeCiphertext: encryptPii('123456', 'withdrawal-code'),
      emailedAt: new Date(),
    },
  });
  const results = await Promise.allSettled([
    service.confirm(f.user.id, f.session.id, {
      id: first.id,
      code: await codeFor(first.id),
    }),
    service.confirm(f.user.id, f.session.id, { id: otherId, code: '123456' }),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const rejected = results.find((r) => r.status === 'rejected');
  expect(rejected && inProgress(rejected.reason)).toBe(true);
  // Exactly one hold: money for one withdrawal only.
  expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
  expect(
    await ledger.db.withdrawal.count({
      where: { userId: f.user.id, status: { not: 'draft' } },
    }),
  ).toBe(1);
});
it('matches a retried start after the session is refreshed on the same device', async () => {
  const f = await fixture(),
    key = randomUUID(),
    first = await start(f, key);
  // A reload refreshes the session: a new row in the same sign-in family.
  const refreshed = await ledger.db.authSession.create({
    data: {
      userId: f.user.id,
      buyerMfa: true,
      familyId: f.session.familyId,
      deviceHash: f.session.deviceHash,
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  const again = await service.start(f.user.id, refreshed.id, {
    bankId: f.account.id,
    amountKobo: 100000,
    acceptedTotalKobo: 101000,
    password: 'Example-password-384!',
    idempotencyKey: key,
  });
  expect(again.id).toBe(first.id);
  // Another sign-in (a different family) can't reuse the request.
  const other = await ledger.db.authSession.create({
    data: {
      userId: f.user.id,
      buyerMfa: true,
      familyId: randomUUID(),
      deviceHash: f.session.deviceHash,
      client: 'web',
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900000),
      expiresAt: new Date(Date.now() + 900000),
    },
  });
  await expect(
    service.start(f.user.id, other.id, {
      bankId: f.account.id,
      amountKobo: 100000,
      acceptedTotalKobo: 101000,
      password: 'Example-password-384!',
      idempotencyKey: key,
    }),
  ).rejects.toThrow('Use a new request key');
  expect(
    await ledger.db.withdrawal.count({ where: { userId: f.user.id } }),
  ).toBe(1);
});
describe('one BVN and one bank account per buyer', () => {
  const digits = (n: number) =>
    String(
      (BigInt('0x' + randomBytes(6).toString('hex')) %
        (9n * 10n ** BigInt(n - 1))) +
        10n ** BigInt(n - 1),
    );
  async function buyer() {
    const email = randomUUID() + '@example.test';
    return ledger.db.user.create({
      data: {
        name: 'Linked check',
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    });
  }
  function flowCounting() {
    const calls = { resolve: 0 };
    const provider = {
      async resolvePayoutAccount() {
        calls.resolve++;
        return { accountName: 'AMINA YUSUF', bankName: 'Synthetic bank' };
      },
      async payoutCustomer() {
        return 'CUS_' + randomUUID().replaceAll('-', '');
      },
      async validatePayoutCustomer() {},
      async verifyPayoutCustomer() {
        return false;
      },
    } as unknown as PaymentProvider;
    return {
      calls,
      flow: new WithdrawalService(ledger, auth, provider, { enabled: true }),
    };
  }
  const input = (bvn: string, accountNumber: string) => ({
    bankCode: '058',
    accountNumber,
    bvn,
    firstName: 'Amina',
    lastName: 'Yusuf',
    consent: true as const,
  });
  const code = (promise: Promise<unknown>) =>
    promise.then(
      () => 'accepted',
      (error: unknown) =>
        (error as { getResponse?: () => { code?: string } }).getResponse?.()
          .code ?? 'other',
    );

  it('refuses a BVN or account already linked to another buyer before calling Paystack, with no penalty', async () => {
    const { flow, calls } = flowCounting();
    const [first, second] = [await buyer(), await buyer()];
    const bvn = digits(11),
      account = digits(10);
    await flow.verifyBank(first.id, input(bvn, account));
    expect(calls.resolve).toBe(1);

    // Same BVN, another bank account (e.g. a second bank): refused.
    expect(await code(flow.verifyBank(second.id, input(bvn, digits(10))))).toBe(
      'BVN_ALREADY_LINKED',
    );
    // Another BVN, the same bank account: refused.
    expect(
      await code(flow.verifyBank(second.id, input(digits(11), account))),
    ).toBe('BANK_ACCOUNT_ALREADY_LINKED');
    expect(calls.resolve).toBe(1);
    const after = await ledger.db.user.findUniqueOrThrow({
      where: { id: second.id },
    });
    expect(after.bvnHash).toBeNull();
    expect(after.status).toBe(first.status);
    expect(
      await ledger.db.withdrawalBank.count({ where: { userId: second.id } }),
    ).toBe(0);

    // Trying was not an offence: their own details still work.
    const own = await flow.verifyBank(second.id, input(digits(11), digits(10)));
    expect(own.status).toBe('pending');
  });

  it('lets exactly one of two buyers racing with the same BVN keep it', async () => {
    const { flow } = flowCounting();
    const [a, b] = [await buyer(), await buyer()];
    const bvn = digits(11);
    const results = await Promise.all([
      code(flow.verifyBank(a.id, input(bvn, digits(10)))),
      code(flow.verifyBank(b.id, input(bvn, digits(10)))),
    ]);
    expect(results.sort()).toEqual(['BVN_ALREADY_LINKED', 'accepted']);
    expect(
      await ledger.db.user.count({ where: { bvnHash: hashPii(bvn, 'bvn') } }),
    ).toBe(1);
  });
});

describe('Refunds and payouts: withdrawal approval (owner 2026-12-04)', () => {
  async function financeUser() {
    const email = randomUUID() + '@example.test';
    return ledger.db.user.create({
      data: {
        name: 'Synthetic finance',
        role: 'finance',
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
      },
    });
  }
  async function confirmed(f: Awaited<ReturnType<typeof fixture>>) {
    const draft = await start(f);
    await service.confirm(f.user.id, f.session.id, {
      id: draft.id,
      code: await codeFor(draft.id),
    });
    return ledger.db.withdrawal.findUniqueOrThrow({ where: { id: draft.id } });
  }
  const setLimit = (kobo: number) =>
    ledger.db.payoutRules.update({
      where: { id: 1 },
      data: { approvalAboveKobo: BigInt(kobo) },
    });
  it('waits for one approval above the amount, even when every other check passes', async () => {
    try {
      // ₦999.99: a ₦1,000 withdrawal is above it.
      await setLimit(99_999);
      const f = await fixture();
      const above = await confirmed(f);
      expect(above).toMatchObject({
        status: 'review',
        reviewRequired: true,
        reviewReasons: ['over_limit'],
      });
      expect(
        await ledger.db.staffActivityEvent.count({
          where: { sourceKey: 'withdrawal.review:' + above.id },
        }),
      ).toBe(1);
      // The buyer sees it as under review, as installed apps expect.
      expect((await service.get(f.user.id, above.id)).status).toBe('review');
      await service.cancel(f.user.id, above.id);
      // Exactly the amount still pays automatically.
      await setLimit(100_000);
      const exact = await confirmed(f);
      expect(exact).toMatchObject({ status: 'queued', reviewRequired: false });
      expect(exact.reviewReasons).toEqual([]);
    } finally {
      await setLimit(5_000_000);
    }
  });
  it('asks for ID, keeps the money aside, and still needs someone other than the buyer to approve', async () => {
    const f = await fixture(false);
    const row = await confirmed(f);
    expect(row.status).toBe('review');
    const finance = await financeUser();
    await expect(
      service.askForId(f.user.id, row.id, 'Send ID'),
    ).rejects.toThrow();
    const [a, b] = await Promise.all([
      service.askForId(finance.id, row.id, 'Send a photo of your ID'),
      service.askForId(finance.id, row.id, 'Send a photo of your ID'),
    ]);
    expect(a.status).toBe('id_requested');
    expect(b.status).toBe('id_requested');
    expect(
      await ledger.db.notification.count({
        where: {
          userId: f.user.id,
          reference: `withdrawal:${row.id}:id_requested`,
        },
      }),
    ).toBe(1);
    // Installed apps only know "review".
    expect((await service.get(f.user.id, row.id)).status).toBe('review');
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
    // The database refuses a buyer deciding their own withdrawal too.
    await expect(
      ledger.db.withdrawal.update({
        where: { id: row.id },
        data: { decidedById: f.user.id, decidedAt: new Date() },
      }),
    ).rejects.toThrow();
    const approved = await service.review(
      finance.id,
      row.id,
      true,
      'ID checked',
    );
    expect(approved.status).toBe('queued');
    const after = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(after.decidedById).toBe(finance.id);
    expect(after.decisionNoteCiphertext).not.toBeNull();
    // Held again before it was sent (a risk flag or staff hold): finance can
    // decide it again, and rejecting puts the money back.
    await ledger.db.$transaction((tx) => holdQueuedWithdrawals(tx, f.user.id));
    const other = await financeUser();
    const rejected = await service.review(
      other.id,
      row.id,
      false,
      'Not this time',
    );
    expect(rejected.status).toBe('rejected');
    expect(await ledger.balances(f.wallet.id)).toMatchObject({
      availableKobo: 1000000n,
      heldKobo: 0n,
    });
  });
  it('records the ID the buyer sent once, and the buyer’s banner goes away', async () => {
    const f = await fixture(false);
    const row = await confirmed(f);
    const finance = await financeUser();
    // Nothing to do before finance asks.
    expect(await service.attention(f.user.id)).toEqual({ idRequest: null });
    await expect(
      service.markIdReceived(finance.id, row.id, 'Too early'),
    ).rejects.toThrow('haven’t asked');
    await service.askForId(finance.id, row.id, 'Send a photo of your ID');
    const attention = await service.attention(f.user.id);
    expect(attention.idRequest).toMatchObject({
      reference: row.reference,
      amountKobo: 100000,
    });
    // Only the owner sees it.
    const stranger = await fixture();
    expect(await service.attention(stranger.user.id)).toEqual({
      idRequest: null,
    });
    // Staff without withdrawals.manage, and the buyer themselves, can't.
    const email = randomUUID() + '@example.test';
    const warehouse = await ledger.db.user.create({
      data: {
        name: 'Synthetic warehouse',
        role: 'warehouse',
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
      },
    });
    await expect(
      service.markIdReceived(warehouse.id, row.id, 'Got it'),
    ).rejects.toThrow();
    await expect(
      service.markIdReceived(f.user.id, row.id, 'Mine'),
    ).rejects.toThrow();
    // Several clicks at once record it once.
    await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        service.markIdReceived(finance.id, row.id, 'NIN slip, name matches'),
      ),
    );
    const after = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(after).toMatchObject({
      status: 'id_requested',
      idReceivedById: finance.id,
    });
    expect(after.idReceivedAt).not.toBeNull();
    expect(
      await ledger.db.auditLog.count({
        where: { entityId: row.id, action: 'withdrawal.id_received' },
      }),
    ).toBe(1);
    expect(await service.attention(f.user.id)).toEqual({ idRequest: null });
    // The money stays set aside; deciding is still a separate step.
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
    // Who and when can't be changed afterwards.
    const other = await financeUser();
    await expect(
      ledger.db.withdrawal.update({
        where: { id: row.id },
        data: { idReceivedById: other.id },
      }),
    ).rejects.toThrow();
    const approved = await service.review(other.id, row.id, true, 'ID checked');
    expect(approved.status).toBe('queued');
    await expect(
      service.markIdReceived(finance.id, row.id, 'Late'),
    ).resolves.toMatchObject({ idReceivedById: finance.id });
  });
  it('retries a failed transfer once, with a new reservation and a new reference', async () => {
    const f = await fixture();
    const row = await confirmed(f);
    expect(row.status).toBe('queued');
    await service.process(row.id);
    const transfer = transfers.get(row.reference);
    if (!transfer) throw Error('Missing transfer');
    transfer.status = 'failed';
    transfer.feeKobo = 0;
    await service.process(row.id);
    const failed = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(failed).toMatchObject({ status: 'failed', returnedKobo: 101000n });
    expect(failed.failureReason).toBeTruthy();
    // A failed transfer puts all the money back and tells finance.
    expect(await ledger.balances(f.wallet.id)).toMatchObject({
      availableKobo: 1000000n,
      heldKobo: 0n,
    });
    expect(
      await ledger.db.staffActivityEvent.count({
        where: { sourceKey: 'withdrawal.failed:' + row.id },
      }),
    ).toBe(1);
    // Processing the same failure again moves nothing.
    await service.process(row.id);
    expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(1000000n);
    const finance = await financeUser();
    await expect(service.retry(f.user.id, row.id, 'Mine')).rejects.toThrow();
    const results = await Promise.allSettled([
      service.retry(finance.id, row.id, 'Bank was down'),
      service.retry(finance.id, row.id, 'Bank was down'),
      service.retry(finance.id, row.id, 'Bank was down'),
    ]);
    const ids = new Set(
      results.flatMap((r) => (r.status === 'fulfilled' ? [r.value.id] : [])),
    );
    expect(ids.size).toBe(1);
    expect(
      await ledger.db.withdrawal.count({ where: { retryOfId: row.id } }),
    ).toBe(1);
    const retry = await ledger.db.withdrawal.findUniqueOrThrow({
      where: { retryOfId: row.id },
    });
    expect(retry.reference).not.toBe(row.reference);
    expect(retry.status).toBe('queued');
    expect(await ledger.balances(f.wallet.id)).toMatchObject({
      availableKobo: 899000n,
      heldKobo: 101000n,
    });
    // A retry that fails can't be retried again.
    await service.process(retry.id);
    const t3 = transfers.get(retry.reference);
    if (!t3) throw Error('Missing transfer');
    t3.status = 'failed';
    t3.feeKobo = 0;
    await service.process(retry.id);
    await expect(service.retry(finance.id, retry.id, 'Again')).rejects.toThrow(
      'already a retry',
    );
    expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(0n);
    // A failure where Paystack kept a fee can't be retried here.
    const g = await fixture();
    const kept = await confirmed(g);
    await service.process(kept.id);
    const t2 = transfers.get(kept.reference);
    if (!t2) throw Error('Missing transfer');
    t2.status = 'failed';
    t2.feeKobo = 500;
    await service.process(kept.id);
    await expect(service.retry(finance.id, kept.id, 'Again')).rejects.toThrow(
      'money is back',
    );
  });
  it('waits for our Paystack balance, tells finance once a day, then sends', async () => {
    const f = await fixture();
    const row = await confirmed(f);
    paystackBalance = 50_000; // ₦500, less than ₦1,010
    try {
      // Fresh balance reading.
      (service as unknown as { balanceCache?: unknown }).balanceCache =
        undefined;
      const before = sends;
      await service.process(row.id);
      await service.process(row.id);
      expect(sends - before).toBe(0);
      expect(
        await ledger.db.withdrawal.findUniqueOrThrow({ where: { id: row.id } }),
      ).toMatchObject({ status: 'queued', processingIssue: 'low_balance' });
      expect(
        await ledger.db.staffActivityEvent.count({
          where: { kind: 'payouts.low_balance', entityId: row.id },
        }),
      ).toBe(1);
      expect((await ledger.balances(f.wallet.id)).heldKobo).toBe(101000n);
      paystackBalance = 1_000_000_000_000;
      const finance = await financeUser();
      const sent = await service.sendNow(finance.id, row.id);
      expect(sent.status).toBe('pending');
      expect(sent.processingIssue).toBeNull();
      expect(sends - before).toBe(1);
    } finally {
      paystackBalance = 1_000_000_000_000;
      (service as unknown as { balanceCache?: unknown }).balanceCache =
        undefined;
    }
  });
  it('never lets two payouts pass a balance that covers only one', async () => {
    const a = await fixture(),
      b = await fixture();
    const [ra, rb] = [await confirmed(a), await confirmed(b)];
    // Each needs ₦1,010; ₦1,500 covers one. Paystack debits on send.
    paystackBalance = 150_000;
    try {
      const before = sends;
      await Promise.all([service.process(ra.id), service.process(rb.id)]);
      expect(sends - before).toBe(1);
      const rows = await ledger.db.withdrawal.findMany({
        where: { id: { in: [ra.id, rb.id] } },
      });
      expect(
        rows.filter((r) => r.processingIssue === 'low_balance'),
      ).toHaveLength(1);
      expect(rows.filter((r) => r.attemptedAt !== null)).toHaveLength(1);
    } finally {
      paystackBalance = 1_000_000_000_000;
    }
  });
  it('commits the claim before calling Paystack, so a sent payout never looks unsent', async () => {
    const f = await fixture(),
      row = await confirmed(f);
    const seen: { row: { status: string; attemptedAt: Date | null } | null } = {
      row: null,
    };
    onSend = async (reference) => {
      // While the send is in flight, another connection already sees the
      // payout as attempted: a rollback of the send transaction can't undo it.
      seen.row = await ledger.db.withdrawal.findFirst({
        where: { reference },
        select: { status: true, attemptedAt: true },
      });
    };
    try {
      const before = sends;
      await service.process(row.id);
      expect(seen.row).toMatchObject({ status: 'processing' });
      expect(seen.row?.attemptedAt).not.toBeNull();
      const after = await ledger.db.withdrawal.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(after.status).not.toBe('queued');
      expect(after.attemptedAt).not.toBeNull();
      // Processing again verifies by reference; it never sends twice.
      onSend = null;
      await service.process(row.id);
      expect(sends - before).toBe(1);
    } finally {
      onSend = null;
    }
  });
  it('counts the ₦50 stamp duty when checking our Paystack balance', async () => {
    const f = await fixture();
    await ledger.topup(
      {
        walletId: f.wallet.id,
        amountKobo: 1000000n,
        idempotencyKey: randomUUID(),
        reference: randomUUID(),
      },
      'bank',
    );
    const draft = await service.start(f.user.id, f.session.id, {
      bankId: f.account.id,
      amountKobo: 1000000,
      acceptedTotalKobo: 1007500,
      password: 'Example-password-384!',
      idempotencyKey: randomUUID(),
    });
    await service.confirm(f.user.id, f.session.id, {
      id: draft.id,
      code: await codeFor(draft.id),
    });
    // ₦10,025 covers amount and fee but not the ₦50.
    paystackBalance = 1002500;
    try {
      await service.process(draft.id);
      expect(
        await ledger.db.withdrawal.findUniqueOrThrow({
          where: { id: draft.id },
        }),
      ).toMatchObject({ status: 'queued', processingIssue: 'low_balance' });
    } finally {
      paystackBalance = 1_000_000_000_000;
    }
  });
  it('caps a buyer at the daily limit across several withdrawals', async () => {
    const f = await fixture();
    await ledger.topup(
      {
        walletId: f.wallet.id,
        amountKobo: 100_000_000n,
        idempotencyKey: randomUUID(),
        reference: randomUUID(),
      },
      'bank',
    );
    const take = async (amountKobo: number) => {
      const d = await service.start(f.user.id, f.session.id, {
        bankId: f.account.id,
        amountKobo,
        acceptedTotalKobo: amountKobo + 10000,
        password: 'Example-password-384!',
        idempotencyKey: randomUUID(),
      });
      await service.confirm(f.user.id, f.session.id, {
        id: d.id,
        code: await codeFor(d.id),
      });
      return d.id;
    };
    const finance = await financeUser();
    // ₦300,000 (approved) then ₦200,000: exactly ₦500,000 in a day.
    const first = await take(30_000_000);
    await service.review(finance.id, first, true, 'Checked');
    await settle(first);
    const second = await take(20_000_000);
    await service.review(finance.id, second, true, 'Checked');
    await settle(second);
    // Even the smallest withdrawal is now over the limit.
    const extra = await service.start(f.user.id, f.session.id, {
      bankId: f.account.id,
      amountKobo: 100000,
      acceptedTotalKobo: 101000,
      password: 'Example-password-384!',
      idempotencyKey: randomUUID(),
    });
    await expect(
      service.confirm(f.user.id, f.session.id, {
        id: extra.id,
        code: await codeFor(extra.id),
      }),
    ).rejects.toThrow('daily withdrawal limit');
  });

  // Daily withdrawal limit in Fees and rules (owner 2026-12-12).
  const setDaily = (kobo: number) =>
    ledger.db.payoutRules.update({
      where: { id: 1 },
      data: { dailyLimitKobo: BigInt(kobo) },
    });
  it('uses the admin-set daily limit at confirmation, read on every request', async () => {
    try {
      await setDaily(150_000);
      const f = await fixture();
      expect((await service.overview(f.user.id)).dailyLimitKobo).toBe(150_000);
      const first = await confirmed(f);
      await settle(first.id);
      const second = await start(f);
      const code = await codeFor(second.id);
      // ₦1,000 already paid today + ₦1,000 is over ₦1,500.
      await expect(
        service.confirm(f.user.id, f.session.id, { id: second.id, code }),
      ).rejects.toThrow('daily withdrawal limit');
      // Raised: the same withdrawal now goes through, with no restart.
      await setDaily(300_000);
      await service.confirm(f.user.id, f.session.id, { id: second.id, code });
      expect(
        (
          await ledger.db.withdrawal.findUniqueOrThrow({
            where: { id: second.id },
          })
        ).status,
      ).toBe('queued');
    } finally {
      await setDaily(50_000_000);
    }
  });
  it('checks the admin-set daily limit when finance retries a failed transfer', async () => {
    const f = await fixture();
    const row = await confirmed(f);
    await service.process(row.id);
    const transfer = transfers.get(row.reference);
    if (!transfer) throw Error('Missing transfer');
    transfer.status = 'failed';
    transfer.feeKobo = 0;
    await service.process(row.id);
    // A new ₦1,000 withdrawal paid today counts towards the limit.
    const other = await confirmed(f);
    expect(other.status).toBe('queued');
    await settle(other.id);
    const finance = await financeUser();
    try {
      await setDaily(150_000);
      await expect(
        service.retry(finance.id, row.id, 'Bank was down'),
      ).rejects.toThrow('daily withdrawal limit');
      expect(
        await ledger.db.withdrawal.count({ where: { retryOfId: row.id } }),
      ).toBe(0);
    } finally {
      await setDaily(50_000_000);
    }
  });
  it('saves the daily limit with a reason, once per key, audited and range-checked', async () => {
    const rules = new PayoutRulesService(ledger);
    const email = randomUUID() + '@example.test';
    const admin = await ledger.db.user.create({
      data: {
        name: 'Synthetic admin',
        role: 'admin',
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
      },
    });
    const before = await rules.read();
    const approval = before.approvalAboveKobo;
    try {
      const key = randomUUID();
      const input = {
        dailyLimitKobo: 100_000_000,
        expectedRevision: before.revision,
        reason: 'Owner raised the limit',
        idempotencyKey: key,
      };
      const saved = await rules.update(admin.id, input);
      expect(saved).toMatchObject({
        dailyLimitKobo: 100_000_000,
        approvalAboveKobo: approval,
        revision: before.revision + 1,
      });
      // The same request again returns the same result and changes nothing.
      await expect(rules.update(admin.id, input)).resolves.toEqual(saved);
      expect((await rules.read()).revision).toBe(before.revision + 1);
      expect(
        await ledger.db.auditLog.count({
          where: { actorId: admin.id, action: 'payouts.rules_updated' },
        }),
      ).toBe(1);
      // A stale revision, a value out of range and an empty change are refused.
      await expect(
        rules.update(admin.id, { ...input, idempotencyKey: randomUUID() }),
      ).rejects.toThrow('Reload');
      for (const dailyLimitKobo of [99_999, 10_000_000_001])
        await expect(
          rules.update(admin.id, {
            ...input,
            dailyLimitKobo,
            expectedRevision: saved.revision,
            idempotencyKey: randomUUID(),
          }),
        ).rejects.toThrow();
      await expect(
        rules.update(admin.id, {
          expectedRevision: saved.revision,
          reason: 'Nothing to change',
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow();
      // Staff without wallet.manage can't change it.
      const supportEmail = randomUUID() + '@example.test';
      const support = await ledger.db.user.create({
        data: {
          name: 'Synthetic support',
          role: 'support',
          emailHash: hashPii(supportEmail, 'email'),
          emailCiphertext: encryptPii(supportEmail, 'email'),
        },
      });
      await expect(
        rules.update(support.id, {
          ...input,
          expectedRevision: saved.revision,
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toThrow();
      expect((await rules.read()).dailyLimitKobo).toBe(100_000_000);
    } finally {
      await setDaily(50_000_000);
    }
  });
});

// Reconciliation (2026-12-05): a payout Paystack reversed after it was paid,
// with no webhook. The check reports a payout mismatch; "Sync payout status"
// runs the withdrawal's own Paystack check, which returns the money once.
it('reconciliation syncs a payout Paystack reversed after paying it, returning the money once', async () => {
  const f = await fixture();
  const draft = await start(f);
  await service.confirm(f.user.id, f.session.id, {
    id: draft.id,
    code: await codeFor(draft.id),
  });
  await service.process(draft.id);
  const row = await ledger.db.withdrawal.findUniqueOrThrow({
    where: { id: draft.id },
  });
  const transfer = transfers.get(row.reference);
  if (!transfer || !row.attemptedAt) throw Error('Missing transfer');
  transfer.status = 'success';
  await service.process(draft.id);
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(899000n);
  // Paystack reverses it later; the webhook never arrives.
  transfer.status = 'reversed';
  transfer.feeKobo = 0;
  const adminEmail = randomUUID() + '@example.test';
  const admin = await ledger.db.user.create({
    data: {
      name: 'Synthetic reconciliation admin',
      role: 'admin',
      emailHash: hashPii(adminEmail, 'email'),
      emailCiphertext: encryptPii(adminEmail, 'email'),
    },
  });
  const staff = {
    ledger,
    async actor() {
      return {
        user: { id: admin.id, role: 'admin' },
        permissions: ['finance.read', 'reconciliation.manage'],
      };
    },
  } as unknown as StaffAdminService;
  const reference = row.reference;
  const recon = new ReconciliationService(
    staff,
    { applyProviderPayment: async () => undefined },
    {
      async initializeCard() {
        throw Error('No checkout');
      },
      verifySignature: () => false,
      async assignAccount() {},
      async getAccount() {
        return null;
      },
      async verifyTransfer() {
        throw Error('No payments');
      },
      async listTransfers() {
        return [];
      },
      async listPayouts() {
        return [reference];
      },
      async verifyPayout(ref) {
        const value = transfers.get(ref);
        return value
          ? { ...value, reference: ref, currency: 'NGN', domain: 'test' }
          : null;
      },
    },
    { withdrawals: service, ledger },
  );
  const day = lagosDay(row.attemptedAt);
  await recon.runDay(day);
  const found = await ledger.db.reconciliationException.findFirstOrThrow({
    where: { reference },
  });
  expect(found).toMatchObject({ kind: 'payout', status: 'open' });
  const who = { user: { id: admin.id } } as AuthIdentity;
  const synced = await recon.sync(who, {
    idempotencyKey: randomUUID(),
    id: found.id,
  });
  expect(synced.message).toBe('Synced. Our records now match Paystack.');
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(1000000n);
  expect(
    (
      await ledger.db.reconciliationException.findUniqueOrThrow({
        where: { id: found.id },
      })
    ).status,
  ).toBe('synced');
  // Pressing it again moves nothing.
  expect(
    (await recon.sync(who, { idempotencyKey: randomUUID(), id: found.id }))
      .message,
  ).toBe('Already synced.');
  expect((await ledger.balances(f.wallet.id)).availableKobo).toBe(1000000n);
});
