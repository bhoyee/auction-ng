import { createHash } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client';
import type { PaymentProvider } from '../payments/payment-provider';
import type { OurSide, PaystackSide } from './match';

// Gathers both sides of a reconciliation (Finance part 4, 2026-12-03).
// Paystack: every reference it reports for the window, each verified one by
// one (as before). Ours: what we recorded as paid in the window. Each
// reference is then looked up on the other side whichever day it landed on,
// so a payment that straddles midnight still matches. A fixed number of
// queries per batch of references, never one per row.

const BATCH = 500;
const chunks = <T>(items: readonly T[]) => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH)
    out.push(items.slice(i, i + BATCH));
  return out;
};
export const topupKey = (reference: string) =>
  `paystack:${createHash('sha256').update(reference).digest('hex')}`;

type Db = Pick<
  PrismaClient,
  | 'payment'
  | 'purchase'
  | 'pickupStoragePayment'
  | 'withdrawal'
  | 'ledgerTransaction'
  | 'virtualAccount'
>;

export type Collected = {
  paystack: PaystackSide[];
  ours: OurSide[];
  listed: Set<string>;
  window: Set<string>;
};

/** Our references recorded as paid, credited or sent in [from, to). */
async function windowReferences(db: Db, from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const [payments, purchases, storage, withdrawals] = await Promise.all([
    db.payment.findMany({
      where: { provider: 'paystack', status: 'credited', verifiedAt: range },
      select: { providerRef: true },
    }),
    db.purchase.findMany({
      where: { method: { not: 'wallet' }, creditedAt: range },
      select: { providerRef: true },
    }),
    db.pickupStoragePayment.findMany({
      where: { method: { not: 'wallet' }, verifiedAt: range },
      select: { providerRef: true },
    }),
    db.withdrawal.findMany({
      where: { attemptedAt: range },
      select: { reference: true },
    }),
  ]);
  return {
    in: [
      ...payments.map((r) => r.providerRef),
      ...purchases.map((r) => r.providerRef),
      ...storage.map((r) => r.providerRef),
    ],
    out: withdrawals.map((r) => r.reference),
  };
}

/** Our record of each reference, with the ledger's agreement. */
export async function ourSide(
  db: Db,
  inRefs: readonly string[],
  outRefs: readonly string[],
): Promise<OurSide[]> {
  const out: OurSide[] = [];
  for (const refs of chunks(inRefs)) {
    const [payments, purchases, storage] = await Promise.all([
      db.payment.findMany({
        where: { provider: 'paystack', providerRef: { in: refs } },
      }),
      db.purchase.findMany({ where: { providerRef: { in: refs } } }),
      db.pickupStoragePayment.findMany({
        where: { providerRef: { in: refs } },
      }),
    ]);
    const keys = [
      ...payments.map((p) => topupKey(p.providerRef)),
      ...purchases.map((p) => `purchase:credit:${p.id}`),
      ...storage.map((p) => `storage:external:${p.id}`),
    ];
    const journals = keys.length
      ? await db.ledgerTransaction.findMany({
          where: { idempotencyKey: { in: keys } },
          include: { entries: { select: { side: true, amountKobo: true } } },
        })
      : [];
    const journal = new Map(journals.map((j) => [j.idempotencyKey, j]));
    for (const p of payments) {
      const j = journal.get(topupKey(p.providerRef));
      const done = p.status === 'credited';
      out.push({
        reference: p.providerRef,
        direction: 'in',
        source: 'topup',
        userId: p.userId,
        status: done ? 'done' : p.status === 'failed' ? 'failed' : 'pending',
        amountKobo: p.amountKobo,
        feeKobo: p.feeKobo,
        channel:
          p.fundingMethod === 'card'
            ? 'card'
            : p.fundingMethod === 'checkout_transfer'
              ? 'bank_transfer'
              : 'dedicated_nuban',
        ledger: !j
          ? done
            ? 'missing'
            : 'n/a'
          : j.walletId === p.walletId &&
              j.operation === 'topup' &&
              j.amountKobo === p.creditKobo &&
              // The credit plus the fee must be exactly what was paid.
              p.creditKobo !== null &&
              p.creditKobo + (p.feeKobo ?? 0n) === p.amountKobo
            ? 'ok'
            : 'mismatch',
        ledgerKobo: j?.amountKobo ?? null,
      });
    }
    for (const p of purchases) {
      if (p.method === 'wallet') continue;
      const j = journal.get(`purchase:credit:${p.id}`);
      const done = p.creditedAt !== null;
      out.push({
        reference: p.providerRef,
        direction: 'in',
        source: 'buy_now',
        userId: p.userId,
        status: done ? 'done' : 'pending',
        amountKobo: p.amountKobo,
        feeKobo: p.processingFeeKobo,
        channel: p.method === 'bank_transfer' ? 'bank_transfer' : 'card',
        ledger: !j
          ? done
            ? 'missing'
            : 'n/a'
          : j.walletId === p.walletId &&
              j.operation === 'topup' &&
              j.amountKobo === p.creditKobo &&
              p.creditKobo + p.processingFeeKobo === p.amountKobo
            ? 'ok'
            : 'mismatch',
        ledgerKobo: j?.amountKobo ?? null,
      });
    }
    for (const p of storage) {
      if (p.method === 'wallet') continue;
      const j = journal.get(`storage:external:${p.id}`);
      const done = p.verifiedAt !== null;
      out.push({
        reference: p.providerRef,
        direction: 'in',
        source: 'storage',
        userId: p.userId,
        status: done ? 'done' : 'pending',
        amountKobo: p.amountKobo,
        feeKobo: p.feeKobo,
        channel: p.method === 'bank_transfer' ? 'bank_transfer' : 'card',
        ledger: !j
          ? done
            ? 'missing'
            : 'n/a'
          : j.reference === p.providerRef &&
              j.entries.some(
                (e) => e.side === 'debit' && e.amountKobo === p.storageKobo,
              )
            ? 'ok'
            : 'mismatch',
      });
    }
  }
  for (const refs of chunks(outRefs)) {
    const rows = await db.withdrawal.findMany({
      where: { reference: { in: refs } },
      include: { bank: { select: { recipientCode: true } } },
    });
    const journals = rows.length
      ? await db.ledgerTransaction.findMany({
          where: {
            idempotencyKey: { in: rows.map((w) => `withdraw:pay:${w.id}`) },
          },
        })
      : [];
    const journal = new Map(journals.map((j) => [j.idempotencyKey, j]));
    for (const w of rows) {
      const status =
        w.status === 'success'
          ? 'done'
          : ['queued', 'processing', 'pending'].includes(w.status)
            ? 'pending'
            : 'failed';
      const j = journal.get(`withdraw:pay:${w.id}`);
      out.push({
        reference: w.reference,
        direction: 'out',
        source: 'withdrawal',
        userId: w.userId,
        status,
        amountKobo: w.amountKobo,
        feeKobo: w.feeKobo + w.levyKobo,
        feeIsMax: true,
        recipientCode: w.bank.recipientCode,
        ledger:
          status !== 'done'
            ? 'n/a'
            : !j
              ? 'missing'
              : j.walletId === w.walletId &&
                  j.operation === 'payout' &&
                  j.amountKobo === w.totalKobo
                ? 'ok'
                : 'mismatch',
        ledgerKobo: j?.amountKobo ?? null,
      });
    }
  }
  return out;
}

/** Paystack's verified record of each reference. */
export async function paystackSide(
  db: Db,
  provider: PaymentProvider,
  inRefs: readonly string[],
  outRefs: readonly string[],
  listed: ReadonlySet<string>,
): Promise<PaystackSide[]> {
  const out: PaystackSide[] = [];
  const customers = new Map<
    string,
    { userId: string; closed: boolean } | null
  >();
  for (const reference of inRefs) {
    try {
      // A reference Paystack listed must verify; one only we know about may
      // simply be unknown to Paystack.
      const t =
        listed.has(reference) || !provider.findTransfer
          ? await provider.verifyTransfer(reference)
          : await provider.findTransfer(reference);
      if (!t) {
        out.push({
          reference,
          direction: 'in',
          found: false,
          unavailable: false,
        });
        continue;
      }
      let accountUserId: string | null | undefined;
      let accountClosed: boolean | undefined;
      if (t.channel === 'dedicated_nuban') {
        if (!customers.has(t.customerCode)) {
          const account = await db.virtualAccount.findUnique({
            where: { customerCode: t.customerCode },
            select: {
              userId: true,
              user: {
                select: { archivedAt: true, wallet: { select: { id: true } } },
              },
            },
          });
          customers.set(
            t.customerCode,
            account
              ? {
                  userId: account.userId,
                  closed: !!account.user.archivedAt || !account.user.wallet,
                }
              : null,
          );
        }
        const owner = customers.get(t.customerCode) ?? null;
        accountUserId = owner?.userId ?? null;
        accountClosed = owner?.closed ?? false;
      }
      out.push({
        reference,
        direction: 'in',
        found: true,
        amountKobo: BigInt(t.amountKobo),
        feeKobo: t.feeKobo === null ? null : BigInt(t.feeKobo),
        status: t.status,
        // A record for some other reference is never accepted as this one.
        currency: t.reference === reference ? t.currency : 'mismatch',
        domain: t.domain,
        channel: t.channel,
        ...(accountUserId !== undefined
          ? { accountUserId, accountClosed }
          : {}),
      });
    } catch {
      out.push({ reference, direction: 'in', found: false, unavailable: true });
    }
  }
  for (const reference of outRefs) {
    try {
      const t = provider.verifyPayout
        ? await provider.verifyPayout(reference)
        : undefined;
      if (t === undefined) {
        out.push({
          reference,
          direction: 'out',
          found: false,
          unavailable: true,
        });
        continue;
      }
      if (t === null) {
        out.push({
          reference,
          direction: 'out',
          found: false,
          unavailable: false,
        });
        continue;
      }
      out.push({
        reference,
        direction: 'out',
        found: true,
        amountKobo: BigInt(t.amountKobo),
        feeKobo: BigInt(t.feeKobo),
        status: t.status,
        currency: t.reference === reference ? t.currency : 'mismatch',
        domain: t.domain,
        recipientCode: t.recipientCode,
      });
    } catch {
      out.push({
        reference,
        direction: 'out',
        found: false,
        unavailable: true,
      });
    }
  }
  return out;
}

/**
 * Both sides for [from, to). Throws if Paystack's lists can't be read, so a
 * half-read day is never recorded as matched.
 */
export async function collectWindow(
  db: Db,
  provider: PaymentProvider,
  from: Date,
  to: Date,
): Promise<Collected> {
  const [listedIn, listedOut, window] = await Promise.all([
    provider.listTransfers(from, to),
    provider.listPayouts ? provider.listPayouts(from, to) : Promise.resolve([]),
    windowReferences(db, from, to),
  ]);
  const inRefs = [...new Set([...listedIn, ...window.in])];
  const outRefs = [...new Set([...listedOut, ...window.out])];
  const listed = new Set([...listedIn, ...listedOut]);
  const [paystack, ours] = await Promise.all([
    paystackSide(db, provider, inRefs, outRefs, listed),
    ourSide(db, inRefs, outRefs),
  ]);
  return {
    paystack,
    ours,
    listed,
    window: new Set([...window.in, ...window.out]),
  };
}

/** Both sides for one reference, after staff applied it. */
export async function collectReference(
  db: Db,
  provider: PaymentProvider,
  reference: string,
  direction: 'in' | 'out',
): Promise<{ paystack?: PaystackSide; ours?: OurSide }> {
  const inRefs = direction === 'in' ? [reference] : [];
  const outRefs = direction === 'out' ? [reference] : [];
  const [paystack, ours] = await Promise.all([
    paystackSide(db, provider, inRefs, outRefs, new Set([reference])),
    ourSide(db, inRefs, outRefs),
  ]);
  return { paystack: paystack[0], ours: ours[0] };
}
