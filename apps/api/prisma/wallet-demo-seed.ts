// Demo wallets for Finance › Wallets and ledger (owner mockup admin-wallet.png,
// 2026-12-03). Every posting goes through LedgerService with a fixed request
// key, so running it twice changes nothing.
import { createHash } from 'node:crypto';
import type { LedgerService } from '../src/ledger/ledger-service';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';

/** A stable UUID from a label, so references are the same on every run. */
const uuid = (label: string) => {
  const h = createHash('sha256').update(`wallet-demo:${label}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

type Step =
  | { op: 'topup'; label: string; kobo: bigint }
  | { op: 'hold'; label: string; kobo: bigint }
  | { op: 'release'; label: string }
  | { op: 'buy'; label: string; kobo: bigint }
  | { op: 'withdraw'; label: string; kobo: bigint };

// Kelechi Uba ends at available ₦262,400.00 and held ₦110,499.25 (bids with
// ₦90,000 and ₦4,600 maximums: ₦104,835.00 + ₦5,664.25).
const kelechi: Step[] = [
  { op: 'topup', label: 'ku-topup-1', kobo: 20_000_000n },
  { op: 'topup', label: 'ku-topup-2', kobo: 15_000_000n },
  { op: 'buy', label: 'ku-buy-1', kobo: 1_425_750n }, // ₦12,000 item
  { op: 'hold', label: 'ku-hold-90000', kobo: 10_483_500n },
  { op: 'hold', label: 'ku-hold-12000', kobo: 1_425_750n },
  { op: 'release', label: 'ku-hold-12000' }, // outbid
  { op: 'hold', label: 'ku-hold-4600', kobo: 566_425n },
  { op: 'withdraw', label: 'ku-withdraw-1', kobo: 5_000_000n },
  { op: 'topup', label: 'ku-topup-3', kobo: 8_715_675n },
];
const others: { name: string; email: string; steps: Step[] }[] = [
  {
    name: 'Adaeze Okafor',
    email: 'adaeze.okafor@demo.giddydeal.ng',
    steps: [
      { op: 'topup', label: 'ao-topup-1', kobo: 5_000_000n },
      { op: 'hold', label: 'ao-hold-4600', kobo: 566_425n },
    ],
  },
  {
    name: 'Tunde Bakare',
    email: 'tunde.bakare@demo.giddydeal.ng',
    steps: [
      { op: 'topup', label: 'tb-topup-1', kobo: 12_000_000n },
      { op: 'buy', label: 'tb-buy-1', kobo: 1_077_375n }, // ₦9,000 item
    ],
  },
  {
    name: 'Chinedu Obi',
    email: 'chinedu.obi@demo.giddydeal.ng',
    steps: [{ op: 'topup', label: 'co-topup-1', kobo: 3_000_000n }],
  },
];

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
  return (await ledger.openWallet(user.id)).id;
}

async function post(ledger: LedgerService, walletId: string, step: Step) {
  const ref = (prefix: string) => {
    const reference = `${prefix}${uuid(step.label)}`;
    return { walletId, reference, idempotencyKey: reference };
  };
  if (step.op === 'topup') {
    const key = topupKey(`DEMO-${step.label}`);
    await ledger.topup(
      { walletId, amountKobo: step.kobo, reference: key, idempotencyKey: key },
      'bank',
    );
  } else if (step.op === 'hold')
    await ledger.hold({
      ...ref('bid:reserve:'),
      holdId: uuid(`hold:${step.label}`),
      amountKobo: step.kobo,
    });
  else if (step.op === 'release')
    await ledger.releaseHold({
      ...ref('bid:release:'),
      holdId: uuid(`hold:${step.label}`),
    });
  else if (step.op === 'buy')
    await ledger.debit({ ...ref('purchase:debit:'), amountKobo: step.kobo });
  else await ledger.payout({ ...ref('withdraw:pay:'), amountKobo: step.kobo });
}

/** Posts the demo journals; returns Kelechi Uba's wallet. */
export async function seedWalletDemo(ledger: LedgerService) {
  const k = await buyer(ledger, 'Kelechi Uba', 'kelechi.uba@demo.giddydeal.ng');
  for (const step of kelechi) await post(ledger, k, step);
  for (const o of others) {
    const w = await buyer(ledger, o.name, o.email);
    for (const step of o.steps) await post(ledger, w, step);
  }
  return k;
}
