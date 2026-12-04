// Demo wallets for Finance › Wallets and ledger (owner mockup admin-wallet.png,
// 2026-12-03). Local and demo databases only. Money moves only through
// LedgerService with fixed request keys, and every other record has a fixed
// ID, so running it twice changes nothing.
//
// Kelechi Uba gets the records the screens link to, so entries read like the
// mockup: Paystack payments (PSK-…), lots with his bids (the two holds show
// the lot, max and "leading"), a won lot with its invoice, a lot he was
// outbid on, a paid withdrawal to GTBank, a virtual account and a segment.
// Bid records use their own namespace and the open lots stay drafts, so the
// live bid engine, recovery and the buyer site never pick them up.
import { createHash } from 'node:crypto';
import {
  calculateInvoiceLine,
  effectiveAuctionFeeRules,
  fromLedgerKobo,
} from '@auction-ng/shared';
import type { LedgerService } from '../src/ledger/ledger-service';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';

const NAMESPACE = 'wallet-demo';
const hex = (label: string) =>
  createHash('sha256').update(`wallet-demo:${label}`).digest('hex');
/** A stable UUID from a label, so records are the same on every run. */
const uuid = (label: string) => {
  const h = hex(label);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const ago = (days: number, hours = 0) =>
  new Date(Date.now() - days * 86_400_000 - hours * 3_600_000);
const ahead = (hours: number) => new Date(Date.now() + hours * 3_600_000);

type Db = LedgerService['db'];

async function buyer(ledger: LedgerService, name: string, email: string) {
  const emailHash = hashPii(email, 'email');
  const user =
    (await ledger.db.user.findUnique({ where: { emailHash } })) ??
    (await ledger.db.user.create({
      data: {
        name,
        role: 'buyer',
        emailHash,
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    }));
  return { userId: user.id, walletId: (await ledger.openWallet(user.id)).id };
}

/** A Paystack virtual-account payment and its wallet top-up. */
async function topup(
  ledger: LedgerService,
  who: { userId: string; walletId: string },
  providerRef: string,
  kobo: bigint,
) {
  await ledger.db.payment.createMany({
    data: [
      {
        id: uuid(`payment:${providerRef}`),
        userId: who.userId,
        walletId: who.walletId,
        provider: 'paystack',
        providerRef,
        amountKobo: kobo,
        status: 'credited',
      },
    ],
    skipDuplicates: true,
  });
  const key = topupKey(providerRef);
  await ledger.topup(
    {
      walletId: who.walletId,
      amountKobo: kobo,
      reference: key,
      idempotencyKey: key,
    },
    'bank',
  );
}

async function place(db: Db) {
  const category =
    (await db.category.findFirst({ orderBy: { name: 'asc' } })) ??
    (await db.category.create({
      data: { id: uuid('category'), name: 'Phones', slug: 'demo-phones' },
    }));
  const location =
    (await db.location.findFirst({ orderBy: { name: 'asc' } })) ??
    (await db.location.create({
      data: {
        id: uuid('location'),
        name: 'Ikeja pickup centre',
        code: 'IKJ',
        address: 'Ikeja, Lagos',
        hours: {},
        capacityPerSlot: 10,
      },
    }));
  return { categoryId: category.id, locationId: location.id };
}

async function lot(
  db: Db,
  where: { categoryId: string; locationId: string },
  label: string,
  title: string,
  status: 'draft' | 'closed',
  endAt: Date,
) {
  const id = uuid(`lot:${label}`);
  await db.lot.createMany({
    data: [
      {
        id,
        title,
        description:
          'Demo listing for the wallet screens. Not a real sale item.',
        condition: 'like_new',
        retailPriceKobo: 25_000_000n,
        startPriceKobo: 50_000n,
        ...where,
        startAt: new Date(endAt.getTime() - 3 * 86_400_000),
        endAt,
        status,
      },
    ],
    skipDuplicates: true,
  });
  return id;
}

export async function seedWalletDemo(ledger: LedgerService) {
  const db = ledger.db;
  const k = await buyer(ledger, 'Kelechi Uba', 'kelechi.uba@demo.giddydeal.ng');
  const where = await place(db);
  const fee = await db.auctionFeePolicy.findFirstOrThrow({
    orderBy: { version: 'desc' },
  });
  // Holds and the invoice use the fee policy the bid records point at.
  const rules = effectiveAuctionFeeRules({
    ...fee,
    lotFeeKobo: fromLedgerKobo(fee.lotFeeKobo),
  });
  const line = (hammerKobo: bigint) =>
    calculateInvoiceLine(Number(hammerKobo), rules);
  // A signed-out session the bid and withdrawal records can point at.
  const sessionId = uuid('session');
  await db.authSession.createMany({
    data: [
      {
        id: sessionId,
        userId: k.userId,
        client: 'web',
        familyId: uuid('session-family'),
        deviceHash: hex('device'),
        accessHash: hex('access'),
        refreshHash: hex('refresh'),
        // Sessions must expire after they start (auth_sessions_expiry).
        createdAt: ago(31),
        accessExpiresAt: ago(30),
        expiresAt: ago(30),
        revokedAt: ago(30),
      },
    ],
    skipDuplicates: true,
  });
  await db.virtualAccount.createMany({
    data: [
      {
        id: uuid('virtual-account'),
        userId: k.userId,
        provider: 'paystack',
        providerRef: 'DEMO-DVA-7731',
        bankName: 'Wema Bank',
        accountNumberCiphertext: encryptPii('8123457731', 'virtual-account'),
        consentedAt: ago(40),
      },
    ],
    skipDuplicates: true,
  });
  await db.buyerStats.upsert({
    where: { userId: k.userId },
    create: { userId: k.userId, segment: 'reseller', lastActiveAt: new Date() },
    update: { segment: 'reseller' },
  });

  // Bid records need a runtime row for their namespace. The real engine only
  // reads its own namespace, so this one is never recovered or closed.
  await db.bidEngineRuntime.createMany({
    data: [{ namespace: NAMESPACE, redisRunId: 'wallet-demo' }],
    skipDuplicates: true,
  });
  /** A bid hold on a lot, recorded the way the bid engine records it. */
  async function bid(label: string, lotId: string, maxKobo: bigint) {
    const intentId = uuid(`intent:${label}`);
    const holdId = uuid(`hold:${label}`);
    const total = BigInt(line(maxKobo).totalKobo);
    const reference = `bid:reserve:${intentId}`;
    await ledger.hold({
      walletId: k.walletId,
      holdId,
      amountKobo: total,
      reference,
      idempotencyKey: reference,
    });
    await db.bidFundingIntent.createMany({
      data: [
        {
          id: intentId,
          userId: k.userId,
          sessionId,
          walletId: k.walletId,
          lotId,
          holdId,
          groupId: uuid(`group:${label}`),
          requestKey: uuid(`request:${label}`),
          requestHash: hex(`request-hash:${label}`),
          binding: hex(`binding:${label}`),
          namespace: NAMESPACE,
          maxKobo,
          totalKobo: total,
          reservedKobo: total,
          feeVersion: fee.version,
          expiresAt: ago(0, -1),
          status: 'retained',
        },
      ],
      skipDuplicates: true,
    });
    await db.bid.createMany({
      data: [
        {
          id: uuid(`bid:${label}`),
          lotId,
          userId: k.userId,
          amountKobo: 50_000n,
          maxKobo,
          isProxy: true,
          idempotencyKey: `${NAMESPACE}:${label}`,
        },
      ],
      skipDuplicates: true,
    });
    return { intentId, holdId, total };
  }

  // 1. Top-up ₦300,000 (28 Nov).
  await topup(ledger, k, 'PSK-7X9Q20', 30_000_000n);
  // 2. Withdrawal to GTBank: hold, release for payout, paid.
  const won = line(7_400_000n); // ₦74,000 hammer
  // The two open bids below (₦4,600 and ₦90,000 max) stay held.
  const stillHeld =
    BigInt(line(460_000n).totalKobo) + BigInt(line(9_000_000n).totalKobo);
  const withdrawKobo =
    30_000_000n +
    15_000_000n -
    BigInt(won.totalKobo) -
    stillHeld -
    (26_240_000n - 5_000_000n);
  const withdrawalId = uuid('withdrawal');
  const withdrawHold = uuid('withdrawal-hold');
  await ledger.hold({
    walletId: k.walletId,
    holdId: withdrawHold,
    amountKobo: withdrawKobo,
    reference: `withdraw:hold:${withdrawalId}`,
    idempotencyKey: `withdraw:hold:${withdrawalId}`,
  });
  const bankId = uuid('withdrawal-bank');
  await db.withdrawalBank.createMany({
    data: [
      {
        id: bankId,
        userId: k.userId,
        accountHash: hex('bank-account'),
        detailsCiphertext: encryptPii(
          JSON.stringify({
            bankCode: '058',
            accountNumber: '0123454410',
            accountName: 'KELECHI UBA',
            bankName: 'GTBank',
            firstName: 'Kelechi',
            lastName: 'Uba',
          }),
          'withdrawal-bank',
        ),
        status: 'verified',
        verifiedAt: ago(20),
      },
    ],
    skipDuplicates: true,
  });
  await ledger.releaseHold({
    walletId: k.walletId,
    holdId: withdrawHold,
    reference: `withdraw:release:${withdrawalId}`,
    idempotencyKey: `withdraw:release:${withdrawalId}`,
  });
  const paid = await ledger.payout({
    walletId: k.walletId,
    amountKobo: withdrawKobo,
    reference: `withdraw:pay:${withdrawalId}`,
    idempotencyKey: `withdraw:pay:${withdrawalId}`,
  });
  await db.withdrawal.createMany({
    data: [
      {
        id: withdrawalId,
        holdId: withdrawHold,
        userId: k.userId,
        walletId: k.walletId,
        bankId,
        sessionId,
        requestKey: uuid('withdrawal-request'),
        requestHash: hex('withdrawal-request-hash'),
        reference: 'PAY-0098',
        amountKobo: withdrawKobo,
        feeKobo: 0n,
        levyKobo: 0n,
        totalKobo: withdrawKobo,
        status: 'success',
        // A paid withdrawal points at its payout journal (withdrawal_success_receipt).
        payoutId: paid.id,
        passwordSnapshot: 'demo',
        codeHash: hex('withdrawal-code'),
        codeCiphertext: encryptPii('demo', 'withdrawal-code'),
        expiresAt: ago(4),
        confirmedAt: ago(4),
        createdAt: ago(4),
      },
    ],
    skipDuplicates: true,
  });
  // 3. Top-up ₦150,000.
  await topup(ledger, k, 'PSK-7Y2Z88', 15_000_000n);
  // 4. A win: the hold is charged when the lot closes, with its invoice.
  const tv = await lot(
    db,
    where,
    'tv',
    'Hisense 32-inch smart TV',
    'closed',
    ago(1, 3),
  );
  const winHold = await bid('tv', tv, 7_400_000n);
  const invoiceId = uuid('invoice');
  await db.invoice.createMany({
    data: [
      {
        id: invoiceId,
        userId: k.userId,
        hammerTotalKobo: BigInt(won.hammerKobo),
        premiumKobo: BigInt(won.premiumKobo),
        lotFeeKobo: BigInt(won.lotFeeKobo),
        vatKobo: BigInt(won.vatKobo),
        totalKobo: BigInt(won.totalKobo),
        status: 'paid',
        paidAt: ago(1, 3),
        createdAt: ago(1, 3),
      },
    ],
    skipDuplicates: true,
  });
  await db.invoiceLine.createMany({
    data: [
      {
        id: uuid('invoice-line'),
        invoiceId,
        lotId: tv,
        hammerKobo: BigInt(won.hammerKobo),
        premiumKobo: BigInt(won.premiumKobo),
        lotFeeKobo: BigInt(won.lotFeeKobo),
        vatKobo: BigInt(won.vatKobo),
        totalKobo: BigInt(won.totalKobo),
      },
    ],
    skipDuplicates: true,
  });
  await ledger.captureHold({
    walletId: k.walletId,
    holdId: winHold.holdId,
    amountKobo: winHold.total,
    reference: `settlement:${tv}`,
    idempotencyKey: `settlement:${tv}`,
  });
  // 5–6. Two bids still open: ₦4,600 and ₦90,000 maximums, both leading.
  const blender = await lot(
    db,
    where,
    'blender',
    'Binatone blender 1.5L',
    'draft',
    ahead(62),
  );
  await bid('blender', blender, 460_000n);
  const phone = await lot(
    db,
    where,
    'phone',
    'Tecno Camon 30, 256GB',
    'draft',
    ahead(9),
  );
  await bid('phone', phone, 9_000_000n);
  // 7. A lot that ended without a win: its hold came back.
  const buds = await lot(
    db,
    where,
    'buds',
    'Oraimo FreePods 4',
    'closed',
    ago(0, 6),
  );
  const lost = await bid('buds', buds, 500_000n);
  await db.bidFundingIntent.updateMany({
    where: { id: lost.intentId, status: 'retained' },
    data: { status: 'released' },
  });
  await ledger.releaseHold({
    walletId: k.walletId,
    holdId: lost.holdId,
    reference: `bid:release:${lost.intentId}`,
    idempotencyKey: `bid:release:${lost.intentId}`,
  });
  // 8. Top-up ₦50,000 today.
  await topup(ledger, k, 'PSK-7Y3A01', 5_000_000n);

  // A few other wallets so Wallets and ledger has more than one buyer.
  const others = [
    ['Adaeze Okafor', 'adaeze.okafor', 'PSK-8A1K22', 5_000_000n],
    ['Tunde Bakare', 'tunde.bakare', 'PSK-8B4M90', 12_000_000n],
    ['Chinedu Obi', 'chinedu.obi', 'PSK-8C7P31', 3_000_000n],
  ] as const;
  for (const [name, email, ref, kobo] of others) {
    const who = await buyer(ledger, name, `${email}@demo.giddydeal.ng`);
    await topup(ledger, who, ref, kobo);
  }
  return k.walletId;
}
