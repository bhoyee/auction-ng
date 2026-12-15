// Node IPC controls exist only in this isolated test process, never in the HTTP API.
// Finance › Refunds and payouts, seeded like the owner mockups
// (admin-refunds.png, admin-payout.png). Paystack is a fake.
import { randomBytes, randomUUID } from 'node:crypto';
import { calculateInvoiceLine, calculateWithdrawal } from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';
import type { PaymentProvider } from '../src/payments/payment-provider';
import { confirmStaffFixture } from './confirmed-staff';

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  if (
    process.env.NODE_ENV !== 'test' ||
    !process.send ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated browser test process required.');
  const transfers = new Map<string, { status: string; feeKobo: number }>();
  // Only what the queue uses; everything else refuses.
  const provider = {
    async initializeCard() {
      throw Error('Unexpected');
    },
    verifySignature: () => false,
    async assignAccount() {
      throw Error('Unexpected');
    },
    async getAccount() {
      return null;
    },
    async verifyTransfer() {
      throw Error('Unexpected');
    },
    async listTransfers() {
      return [];
    },
    async resolvePayoutAccount() {
      throw Error('Unexpected');
    },
    async payoutCustomer() {
      throw Error('Unexpected');
    },
    async validatePayoutCustomer() {},
    async verifyPayoutCustomer() {
      return true;
    },
    async sendPayout(input) {
      transfers.set(input.reference, { status: 'pending', feeKobo: 5000 });
    },
    async verifyPayout(reference) {
      const t = transfers.get(reference);
      return t
        ? {
            reference,
            recipientCode: 'RCP_demo',
            amountKobo: 15_000_000,
            currency: 'NGN',
            domain: 'test',
            ...t,
          }
        : null;
    },
    async payoutBalance() {
      return 421_000_000; // ₦4.21M
    },
  } satisfies PaymentProvider;
  const app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
    paymentProvider: provider,
  });
  await app.listen(0, '127.0.0.1');
  const ledger = new LedgerService(url);
  const { db } = ledger;
  const sessions = {} as Record<
    string,
    { token: string; device: string; id: string }
  >;
  async function person(name: string, role: string) {
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    const email = `${name.split(' ')[0]?.toLowerCase()}-${randomUUID().slice(0, 6)}@example.test`;
    const user = await db.user.create({
      data: {
        name,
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
    const session = await db.authSession.create({
      data: {
        userId: user.id,
        client: 'web',
        ...(role === 'buyer'
          ? { buyerMfa: true }
          : { staffAuthenticated: true }),
        familyId: randomUUID(),
        deviceHash: hashPii(`web:${device}`, 'auth-device'),
        accessHash: hashPii(token, 'auth-token'),
        refreshHash: hashPii(randomUUID(), 'refresh'),
        accessExpiresAt: new Date(Date.now() + 3600000),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    await confirmStaffFixture(db, user.id);
    return { token, device, id: user.id, sessionId: session.id };
  }
  const admin = await person('Olumide Sanni', 'admin');
  const finance = await person('Ngozi Eze', 'finance');
  const tunde = await person('Tunde Adeyemi', 'support');
  const chika = await person('Chika Nwosu', 'support');
  sessions.admin = admin;
  sessions.finance = finance;
  sessions.support = tunde;
  const category = await db.category.create({
    data: { name: 'Phones', slug: 'phones-' + randomUUID().slice(0, 6) },
  });
  const location = await db.location.create({
    data: {
      code: 'IKJ-' + randomUUID().slice(0, 6),
      name: 'Ikeja hub',
      address: '14 Oba Akran Avenue',
      hours: {},
      capacityPerSlot: 20,
    },
  });
  /** A paid invoice for one lot, charged from the buyer's wallet. */
  async function paidInvoice(
    buyerId: string,
    walletId: string,
    title: string,
    hammer: number,
  ) {
    const lot = await db.lot.create({
      data: {
        title,
        description: 'Demo listing',
        condition: 'like_new',
        retailPriceKobo: BigInt(hammer * 2),
        startPriceKobo: 50_000n,
        status: 'closed',
        startAt: new Date(Date.now() - 86_400_000),
        endAt: new Date(Date.now() - 43_200_000),
        categoryId: category.id,
        locationId: location.id,
      },
    });
    const line = calculateInvoiceLine(hammer);
    await ledger.debit({
      walletId,
      amountKobo: BigInt(line.totalKobo),
      idempotencyKey: `settlement:debit:${lot.id}`,
      reference: `settlement:debit:${lot.id}`,
    });
    const amounts = {
      premiumKobo: BigInt(line.premiumKobo),
      lotFeeKobo: BigInt(line.lotFeeKobo),
      vatKobo: BigInt(line.vatKobo),
      totalKobo: BigInt(line.totalKobo),
    };
    const row = await db.invoice.create({
      data: {
        userId: buyerId,
        status: 'paid',
        hammerTotalKobo: BigInt(hammer),
        ...amounts,
        lines: {
          create: { lotId: lot.id, hammerKobo: BigInt(hammer), ...amounts },
        },
      },
      include: { lines: true },
    });
    const first = row.lines[0];
    if (!first) throw Error('No line');
    return { id: row.id, lineId: first.id };
  }
  async function buyer(name: string, topupKobo: bigint) {
    const b = await person(name, 'buyer');
    const wallet = await ledger.openWallet(b.id);
    await ledger.topup(
      {
        walletId: wallet.id,
        amountKobo: topupKobo,
        idempotencyKey: randomUUID(),
        reference: randomUUID(),
      },
      'bank',
    );
    return { ...b, walletId: wallet.id };
  }
  const ticketFor = (buyerId: string) =>
    db.supportConversation.create({
      data: {
        number:
          'SUP-T4410' +
          randomBytes(2).toString('hex').slice(0, 3).toUpperCase(),
        buyerId,
        createdById: buyerId,
        createKey: randomUUID(),
        requestHash: '0'.repeat(64),
        subjectCiphertext: encryptPii('Cracked screen', 'support-text'),
        referenceCiphertext: encryptPii('Samsung Galaxy A24', 'support-text'),
        topic: 'bidding',
        mode: 'human',
      },
    });
  async function refund(
    by: { token: string; device: string },
    body: Record<string, unknown>,
  ) {
    const response = await fetch(
      (await app.getUrl()) + '/admin/invoices/refunds',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${by.token}`,
          'X-Device-Id': by.device,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw Error('Refund fixture: ' + (await response.text()));
  }
  // Funmi Lawal: a ₦9,500 refund asked for a day ago by Chika.
  const funmi = await buyer('Funmi Lawal', 5_000_000n);
  const charger = await paidInvoice(
    funmi.id,
    funmi.walletId,
    'Oraimo 20W charger',
    900_000,
  );
  await refund(chika, {
    idempotencyKey: randomUUID(),
    invoiceId: charger.id,
    reason: 'missing_item',
    note: 'Charger missing from the box',
    lines: [{ lineId: charger.lineId, amountKobo: 950_000 }],
  });
  // Ibrahim Musa: ₦150,000 to GTBank, over the approval amount and topped
  // up two days ago with no bids since.
  const ibrahim = await buyer('Ibrahim Musa', 15_200_000n);
  await db.payment.create({
    data: {
      userId: ibrahim.id,
      walletId: ibrahim.walletId,
      provider: 'paystack',
      providerRef: 'demo_' + randomUUID(),
      amountKobo: 15_200_000n,
      feeKobo: 0n,
      creditKobo: 15_200_000n,
      status: 'credited',
      verifiedAt: new Date(Date.now() - 2 * 86_400_000),
    },
  });
  const bank = await db.withdrawalBank.create({
    data: {
      userId: ibrahim.id,
      accountHash: randomBytes(32).toString('hex'),
      status: 'verified',
      verifiedAt: new Date(),
      recipientCode: 'RCP_demo',
      detailsCiphertext: encryptPii(
        JSON.stringify({
          bankCode: '058',
          accountNumber: '0123457705',
          accountName: 'IBRAHIM MUSA',
          bankName: 'GTBank',
          firstName: 'Ibrahim',
          lastName: 'Musa',
        }),
        'withdrawal-bank',
      ),
    },
  });
  const quote = calculateWithdrawal(15_000_000);
  const withdrawalId = randomUUID(),
    holdId = randomUUID();
  await ledger.hold({
    walletId: ibrahim.walletId,
    holdId,
    amountKobo: BigInt(quote.totalKobo),
    idempotencyKey: `withdraw:hold:${withdrawalId}`,
    reference: `withdraw:hold:${withdrawalId}`,
  });
  await db.withdrawal.create({
    data: {
      id: withdrawalId,
      userId: ibrahim.id,
      walletId: ibrahim.walletId,
      bankId: bank.id,
      sessionId: ibrahim.sessionId,
      requestKey: randomUUID(),
      requestHash: '0'.repeat(64),
      reference: 'wd_' + withdrawalId.replaceAll('-', ''),
      amountKobo: BigInt(quote.amountKobo),
      feeKobo: BigInt(quote.feeKobo),
      levyKobo: BigInt(quote.levyKobo),
      totalKobo: BigInt(quote.totalKobo),
      passwordSnapshot: 'demo',
      codeHash: '0'.repeat(64),
      codeCiphertext: encryptPii('000000', 'withdrawal-code'),
      expiresAt: new Date(),
      status: 'review',
      holdId,
      confirmedAt: new Date(Date.now() - 5 * 3_600_000),
      reviewRequired: true,
      reviewReasons: ['over_limit', 'unspent_topup'],
    },
  });
  // Kemi Bello: a ₦30,000 withdrawal Olumide asked ID for this morning
  // (2026-12-05); the buyer hasn't replied yet.
  const kemi = await buyer('Kemi Bello', 4_000_000n);
  const kemiBank = await db.withdrawalBank.create({
    data: {
      userId: kemi.id,
      accountHash: randomBytes(32).toString('hex'),
      status: 'verified',
      verifiedAt: new Date(),
      recipientCode: 'RCP_kemi',
      detailsCiphertext: encryptPii(
        JSON.stringify({
          bankCode: '044',
          accountNumber: '0690000040',
          accountName: 'KEMI BELLO',
          bankName: 'Access Bank',
          firstName: 'Kemi',
          lastName: 'Bello',
        }),
        'withdrawal-bank',
      ),
    },
  });
  const kemiQuote = calculateWithdrawal(3_000_000);
  const idId = randomUUID(),
    idHold = randomUUID();
  await ledger.hold({
    walletId: kemi.walletId,
    holdId: idHold,
    amountKobo: BigInt(kemiQuote.totalKobo),
    idempotencyKey: `withdraw:hold:${idId}`,
    reference: `withdraw:hold:${idId}`,
  });
  await db.withdrawal.create({
    data: {
      id: idId,
      userId: kemi.id,
      walletId: kemi.walletId,
      bankId: kemiBank.id,
      sessionId: kemi.sessionId,
      requestKey: randomUUID(),
      requestHash: '0'.repeat(64),
      reference: 'wd_' + idId.replaceAll('-', ''),
      amountKobo: BigInt(kemiQuote.amountKobo),
      feeKobo: BigInt(kemiQuote.feeKobo),
      levyKobo: BigInt(kemiQuote.levyKobo),
      totalKobo: BigInt(kemiQuote.totalKobo),
      passwordSnapshot: 'demo',
      codeHash: '0'.repeat(64),
      codeCiphertext: encryptPii('000000', 'withdrawal-code'),
      expiresAt: new Date(),
      status: 'id_requested',
      holdId: idHold,
      confirmedAt: new Date(Date.now() - 26 * 3_600_000),
      reviewRequired: true,
      reviewReasons: ['risk_check'],
      idRequestedAt: new Date(Date.now() - 3 * 3_600_000),
      idRequestedById: admin.id,
    },
  });
  // Bola Ade: a ₦20,000 transfer that failed yesterday. ₦20,025 is back in
  // the wallet; the ₦50 stamp duty waits for finance (owner rule
  // 2026-12-04), so it sits in the Failed tab.
  const bola = await buyer('Bola Ade', 3_000_000n);
  const bolaBank = await db.withdrawalBank.create({
    data: {
      userId: bola.id,
      accountHash: randomBytes(32).toString('hex'),
      status: 'verified',
      verifiedAt: new Date(),
      recipientCode: 'RCP_demo_bola',
      detailsCiphertext: encryptPii(
        JSON.stringify({
          bankCode: '044',
          accountNumber: '0098761234',
          accountName: 'BOLA ADE',
          bankName: 'Access Bank',
          firstName: 'Bola',
          lastName: 'Ade',
        }),
        'withdrawal-bank',
      ),
    },
  });
  const bolaQuote = calculateWithdrawal(2_000_000);
  const levyId = randomUUID(),
    levyMainHold = randomUUID(),
    levyHold = randomUUID();
  await ledger.hold({
    walletId: bola.walletId,
    holdId: levyMainHold,
    amountKobo: BigInt(bolaQuote.totalKobo),
    idempotencyKey: `withdraw:hold:${levyId}`,
    reference: `withdraw:hold:${levyId}`,
  });
  await ledger.releaseHold({
    walletId: bola.walletId,
    holdId: levyMainHold,
    idempotencyKey: `withdraw:release:${levyId}`,
    reference: `withdraw:release:${levyId}`,
  });
  await ledger.hold({
    walletId: bola.walletId,
    holdId: levyHold,
    amountKobo: BigInt(bolaQuote.levyKobo),
    idempotencyKey: `withdraw:levy-hold:${levyId}`,
    reference: `withdraw:levy-hold:${levyId}`,
  });
  const yesterday = new Date(Date.now() - 86_400_000);
  await db.withdrawal.create({
    data: {
      id: levyId,
      userId: bola.id,
      walletId: bola.walletId,
      bankId: bolaBank.id,
      sessionId: bola.sessionId,
      requestKey: randomUUID(),
      requestHash: '0'.repeat(64),
      reference: 'wd_' + levyId.replaceAll('-', ''),
      amountKobo: BigInt(bolaQuote.amountKobo),
      feeKobo: BigInt(bolaQuote.feeKobo),
      levyKobo: BigInt(bolaQuote.levyKobo),
      totalKobo: BigInt(bolaQuote.totalKobo),
      passwordSnapshot: 'demo',
      codeHash: '0'.repeat(64),
      codeCiphertext: encryptPii('000000', 'withdrawal-code'),
      expiresAt: yesterday,
      status: 'failed',
      holdId: levyMainHold,
      confirmedAt: yesterday,
      attemptedAt: yesterday,
      checkedAt: yesterday,
      settledFeeKobo: 0n,
      returnedKobo: BigInt(bolaQuote.totalKobo - bolaQuote.levyKobo),
      failureReason: 'The receiving bank was unavailable.',
      levyStatus: 'waiting',
      levyHoldId: levyHold,
    },
  });
  // Chiamaka Obi: ₦38,000 asked by Tunde two hours ago for a Samsung Galaxy
  // A24 (hammer ₦33,000), with the support ticket.
  const chiamaka = await buyer('Chiamaka Obi', 10_000_000n);
  const phone = await paidInvoice(
    chiamaka.id,
    chiamaka.walletId,
    'Samsung Galaxy A24, "like new"',
    3_300_000,
  );
  const ticket = await ticketFor(chiamaka.id);
  await refund(tunde, {
    idempotencyKey: randomUUID(),
    invoiceId: phone.id,
    reason: 'not_as_described',
    note: 'Screen has a crack not shown in photos',
    lines: [{ lineId: phone.lineId, amountKobo: 3_800_000 }],
    ticketNumber: ticket.number,
  });
  // Spread the times like the mockup.
  await db.$executeRaw`ALTER TABLE refund_requests DISABLE TRIGGER USER`;
  await db.$executeRaw`UPDATE refund_requests SET created_at = now() - interval '1 day' WHERE invoice_id = ${charger.id}::uuid`;
  await db.$executeRaw`UPDATE refund_requests SET created_at = now() - interval '2 hours' WHERE invoice_id = ${phone.id}::uuid`;
  await db.$executeRaw`ALTER TABLE refund_requests ENABLE TRIGGER USER`;
  const refs = await db.refundRequest.findMany({
    select: { number: true, invoiceId: true },
  });
  const payout = await db.withdrawal.findUniqueOrThrow({
    where: { id: withdrawalId },
  });
  const levyPayout = await db.withdrawal.findUniqueOrThrow({
    where: { id: levyId },
  });
  const idPayout = await db.withdrawal.findUniqueOrThrow({
    where: { id: idId },
  });
  process.on('message', (message: { command: string }) => {
    if (message.command === 'stop') process.exit();
  });
  process.on('disconnect', () => process.exit());
  process.send({
    ready: true,
    url: await app.getUrl(),
    sessions,
    refs: {
      phone:
        'REF-' +
        String(refs.find((r) => r.invoiceId === phone.id)?.number).padStart(
          4,
          '0',
        ),
      payout: 'PAY-' + String(payout.number).padStart(4, '0'),
      levy: 'PAY-' + String(levyPayout.number).padStart(4, '0'),
      id: 'PAY-' + String(idPayout.number).padStart(4, '0'),
    },
    adminId: admin.id,
    financeId: finance.id,
  });
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
