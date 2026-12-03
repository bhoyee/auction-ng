// Finance overview fixtures shared by the API test and the browser test
// server: sales this month and last, refunds, batch costs, wallet movements
// and expenses in every status. Synthetic data on isolated databases only.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { shiftMonth } from '@auction-ng/shared';
import { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';

const at = (m: string, day: string, time = '12:00:00') =>
  new Date(`${m}-${day}T${time}Z`);
const namespace = 'finance-overview-test';

export async function seedFinanceFixtures(
  ledger: LedgerService,
  o: {
    month: string;
    previous: string;
    adminId: string;
    financeId: string;
    /** Earlier months of auction sales, for a fuller revenue chart. */
    history?: number;
  },
) {
  const { month, previous } = o;
  const db = ledger.db;
  const email = `buyer-${randomUUID()}@example.test`;
  const buyer = await db.user.create({
    data: {
      name: 'Synthetic finance buyer',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
    },
  });
  const location = await db.location.create({
    data: {
      name: `Finance hub ${randomUUID().slice(0, 6)}`,
      code: 'FIN' + randomInt(100, 999),
      address: 'Test address',
      hours: {},
      capacityPerSlot: 10,
    },
  });
  const category = await db.category.create({
    data: { name: 'Finance electronics', slug: 'finance-electronics' },
  });
  await db.bidEngineRuntime.create({
    data: { namespace, redisRunId: 'synthetic-only' },
  });
  const fee = await db.auctionFeePolicy.findFirstOrThrow();
  const wallet = await ledger.openWallet(buyer.id);
  const supplier = await db.supplier.create({
    data: { name: 'Synthetic supplier', type: 'retailer' },
  });
  const batch = await db.batch.create({
    data: {
      name: 'Finance batch',
      supplierId: supplier.id,
      locationId: location.id,
      boughtOn: at(previous, '01'),
      receivedOn: at(previous, '01'),
      status: 'received',
      itemsExpected: 3,
      costSupplierKobo: 90_000n,
    },
  });
  async function lot(title: string, endAt: Date) {
    return db.lot.create({
      data: {
        title,
        description: 'Isolated fixture',
        condition: 'like_new',
        retailPriceKobo: 200_000n,
        startPriceKobo: 50_000n,
        categoryId: category.id,
        locationId: location.id,
        startAt: new Date(endAt.getTime() - 86_400_000),
        endAt,
        status: 'closed',
      },
    });
  }
  async function sale(
    title: string,
    endAt: Date,
    money: { hammer: bigint; premium: bigint; lotFee: bigint; vat: bigint },
    options: { cost?: bigint; fixed?: boolean; returned?: boolean },
  ) {
    const l = await lot(title, endAt);
    const total = money.hammer + money.premium + money.lotFee + money.vat;
    const invoice = await db.invoice.create({
      data: {
        userId: buyer.id,
        hammerTotalKobo: money.hammer,
        premiumKobo: money.premium,
        lotFeeKobo: money.lotFee,
        vatKobo: money.vat,
        totalKobo: total,
        status: options.returned ? 'refunded' : 'paid',
        refundedKobo: options.returned ? total : 0n,
        createdAt: endAt,
        paidAt: endAt,
        lines: {
          create: {
            lotId: l.id,
            hammerKobo: money.hammer,
            premiumKobo: money.premium,
            lotFeeKobo: money.lotFee,
            vatKobo: money.vat,
            totalKobo: total,
            ...(options.returned
              ? {
                  refundedKobo: total,
                  refundedHammerKobo: money.hammer,
                  refundedPremiumKobo: money.premium,
                }
              : {}),
          },
        },
      },
      include: { lines: true },
    });
    if (options.fixed)
      await db.purchase.create({
        data: {
          lotId: l.id,
          userId: buyer.id,
          walletId: wallet.id,
          namespace,
          requestKey: randomUUID(),
          method: 'wallet',
          status: 'paid',
          priceKobo: money.hammer,
          taxKobo: money.vat,
          totalKobo: total,
          amountKobo: total,
          processingFeeKobo: 0n,
          creditKobo: total,
          expiresAt: endAt,
          providerRef: 'finance-test-' + randomUUID(),
          invoiceId: invoice.id,
          createdAt: endAt,
        },
      });
    else
      await db.lotSettlement.create({
        data: {
          lotId: l.id,
          namespace,
          feeVersion: fee.version,
          streamId: randomInt(1, 1e9) + '-0',
          barrierId: randomInt(1, 1e9) + '-0',
          endAt,
          closedAt: endAt,
          snapshot: {},
          status: 'paid',
          invoiceId: invoice.id,
          winnerId: buyer.id,
          groupId: randomUUID(),
          hammerKobo: money.hammer,
        },
      });
    if (options.cost !== undefined)
      await db.lotCost.create({
        data: {
          lotId: l.id,
          batchId: batch.id,
          unitCostKobo: options.cost,
          itemState: 'sold',
        },
      });
    return invoice;
  }
  // This month: an auction sale with a cost and a fixed-price sale without.
  const auction = await sale(
    'Finance auction',
    at(month, '01', '10:00:00'),
    { hammer: 100_000n, premium: 15_000n, lotFee: 30_000n, vat: 3_375n },
    { cost: 60_000n },
  );
  await sale(
    'Finance fixed price',
    at(month, '01', '11:00:00'),
    { hammer: 50_000n, premium: 0n, lotFee: 0n, vat: 3_750n },
    { fixed: true },
  );
  // Last month: an auction sale, and an older refund with no item split.
  const older = await sale(
    'Finance older auction',
    at(previous, '10'),
    { hammer: 40_000n, premium: 6_000n, lotFee: 30_000n, vat: 2_700n },
    { cost: 30_000n },
  );
  for (let i = 2; i < 2 + (o.history ?? 0); i++) {
    const hammer = BigInt(2_000_000 - i * 120_000);
    await sale(
      'Finance history ' + i,
      at(shiftMonth(month, -i), '12'),
      {
        hammer,
        premium: (hammer * 15n) / 100n,
        lotFee: 30_000n,
        vat: 0n,
      },
      { cost: hammer / 2n },
    );
  }
  const reason = Buffer.from('synthetic');
  // This month: an item refunded in full and sent back, so its cost is left
  // out of stock sold.
  const returned = await sale(
    'Finance returned item',
    at(month, '01', '09:00:00'),
    { hammer: 20_000n, premium: 3_000n, lotFee: 30_000n, vat: 2_475n },
    { cost: 10_000n, returned: true },
  );
  await db.staffRefund.create({
    data: {
      invoiceId: returned.id,
      actorId: o.adminId,
      amountKobo: 55_475n,
      feeKobo: 33_000n,
      hammerKobo: 20_000n,
      reasonCiphertext: reason,
      createdAt: at(month, '01', '09:30:00'),
    },
  });
  // This month: a staff-approved bid cancellation with a ₦50 charge.
  const conversation = await db.supportConversation.create({
    data: {
      number: 'FIN' + randomInt(100000, 999999),
      buyerId: buyer.id,
      createdById: buyer.id,
      createKey: randomUUID(),
      requestHash: 'f'.repeat(64),
      subjectCiphertext: reason,
      referenceCiphertext: reason,
      topic: 'bidding',
    },
  });
  await db.bidCancellationApproval.create({
    data: {
      conversationId: conversation.id,
      lotId: returned.lines[0]?.lotId ?? '',
      buyerId: buyer.id,
      staffId: o.adminId,
      requestKey: randomUUID(),
      requestHash: 'e'.repeat(64),
      namespace,
      expectedStreamId: '1-0',
      expectedFeeKobo: 5_000n,
      feeKobo: 5_000n,
      status: 'completed',
      reasonCiphertext: reason,
      createdAt: at(month, '01', '08:00:00'),
    },
  });
  await db.staffRefund.create({
    data: {
      invoiceId: auction.id,
      actorId: o.adminId,
      amountKobo: 20_000n,
      feeKobo: 2_000n,
      hammerKobo: 16_000n,
      reasonCiphertext: reason,
      createdAt: at(month, '01', '11:30:00'),
    },
  });
  await db.staffRefund.create({
    data: {
      invoiceId: older.id,
      actorId: o.adminId,
      amountKobo: 10_000n,
      feeKobo: 1_000n,
      reasonCiphertext: reason,
      createdAt: at(previous, '11'),
    },
  });
  // Wallet movements (stamped now, so this month).
  const key = () => ({
    walletId: wallet.id,
    idempotencyKey: randomUUID(),
    reference: randomUUID(),
  });
  await ledger.topup({ ...key(), amountKobo: 500_000n });
  const debit = await ledger.debit({ ...key(), amountKobo: 148_375n });
  await ledger.refund({
    ...key(),
    sourceTransactionId: debit.id,
    amountKobo: 20_000n,
  });
  const payout = await ledger.payout({ ...key(), amountKobo: 100_000n });
  await ledger.reversePayout({
    ...key(),
    sourceTransactionId: payout.id,
    amountKobo: 30_000n,
  });
  // Expenses: only recorded (and approved) ones count.
  const categories = await db.expenseCategory.findMany();
  const rent = categories.find((c) => c.name === 'Rent')?.id ?? '';
  const diesel =
    categories.find((c) => c.name === 'Utilities and diesel')?.id ?? '';
  const expense = (
    amount: bigint,
    date: string,
    categoryId: string,
    pending = false,
  ) =>
    db.expense.create({
      data: {
        id: randomUUID(),
        amountKobo: amount,
        expenseDate: new Date(date + 'T00:00:00Z'),
        categoryId,
        vendor: 'Synthetic vendor',
        description: 'Synthetic expense',
        paidFrom: 'bank_transfer',
        status: pending ? 'pending' : 'recorded',
        neededApproval: pending,
        recordedById: o.financeId,
      },
    });
  await expense(25_000n, `${month}-01`, rent);
  await expense(15_000n, `${previous}-05`, rent);
  await expense(70_000n, `${month}-01`, diesel, true);
  const rejected = await expense(80_000n, `${month}-01`, diesel, true);
  await db.expense.update({
    where: { id: rejected.id },
    data: {
      status: 'rejected',
      decidedById: o.adminId,
      decidedAt: new Date(),
      decisionNote: 'Not ours',
    },
  });
  const voided = await expense(5_000n, `${month}-01`, diesel);
  await db.expense.update({
    where: { id: voided.id },
    data: {
      status: 'voided',
      voidedById: o.adminId,
      voidedAt: new Date(),
      voidReason: 'Recorded twice',
    },
  });
  await db.expenseBudget.create({
    data: {
      categoryId: rent,
      month: new Date(`${month}-01T00:00:00Z`),
      amountKobo: 100_000n,
      updatedById: o.adminId,
    },
  });
  // Waiting for approval: a refund the finance user asked for, and a
  // withdrawal held for review (its hold moves ₦150 from available to held;
  // the float total stays the same).
  // The pending diesel expense above is the third queue.
  await db.refundRequest.create({
    data: {
      id: randomUUID(),
      invoiceId: auction.id,
      requestedById: o.financeId,
      reason: 'not_as_described',
      amountKobo: 5_000n,
      createdAt: new Date(Date.now() - 2 * 3_600_000),
    },
  });
  const session = await db.authSession.create({
    data: {
      userId: buyer.id,
      buyerMfa: true,
      client: 'web',
      familyId: randomUUID(),
      deviceHash: '0'.repeat(64),
      accessHash: randomBytes(32).toString('hex'),
      refreshHash: randomBytes(32).toString('hex'),
      accessExpiresAt: new Date(Date.now() + 900_000),
      expiresAt: new Date(Date.now() + 900_000),
    },
  });
  const bank = await db.withdrawalBank.create({
    data: {
      userId: buyer.id,
      accountHash: randomBytes(32).toString('hex'),
      detailsCiphertext: encryptPii('Synthetic bank', 'withdrawal-bank'),
      status: 'verified',
      verifiedAt: new Date(),
    },
  });
  const holdId = randomUUID();
  await ledger.hold({
    walletId: wallet.id,
    holdId,
    amountKobo: 15_000n,
    idempotencyKey: randomUUID(),
    reference: randomUUID(),
  });
  await db.withdrawal.create({
    data: {
      id: randomUUID(),
      holdId,
      userId: buyer.id,
      walletId: wallet.id,
      bankId: bank.id,
      sessionId: session.id,
      requestKey: randomUUID(),
      requestHash: '0'.repeat(64),
      reference: 'finance-test-' + randomUUID(),
      amountKobo: 15_000n,
      feeKobo: 0n,
      levyKobo: 0n,
      totalKobo: 15_000n,
      status: 'review',
      reviewRequired: true,
      passwordSnapshot: 'synthetic',
      codeHash: '0'.repeat(64),
      codeCiphertext: encryptPii('synthetic', 'withdrawal-code'),
      expiresAt: new Date(Date.now() + 300_000),
      confirmedAt: new Date(),
      createdAt: new Date(Date.now() - 3_600_000),
    },
  });
}
