// Node IPC controls exist only in this isolated test process, never in the HTTP API.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  lagosDay,
  lagosDayRange,
  quoteCardFunding,
  shiftLagosDay,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import type {
  PaymentProvider,
  VerifiedTransfer,
} from '../src/payments/payment-provider';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Paystack reconciliation browser fixtures (owner mockup admin-recon.png,
// 2026-12-05): yesterday has the mockup's three exceptions (a missed credit
// for Kelechi Uba, Halima Sani's ₦25,000 recorded as ₦20,000 and money paid
// into a top-up account nobody owns), the day before matches and the one
// before that is closed. Paystack itself is a fake, refunds included.

const charges = new Map<string, { at: Date; transfer: VerifiedTransfer }>();
const provider: PaymentProvider = {
  async initializeCard() {
    throw new Error('No checkout here.');
  },
  verifySignature: () => false,
  async assignAccount() {},
  async getAccount() {
    return null;
  },
  async verifyTransfer(reference) {
    const hit = charges.get(reference);
    if (!hit) throw new Error('Unknown payment');
    return hit.transfer;
  },
  async findTransfer(reference) {
    return charges.get(reference)?.transfer ?? null;
  },
  async listTransfers(from, to) {
    return [...charges]
      .filter(([, c]) => c.at >= from && c.at < to)
      .map(([ref]) => ref);
  },
  async listPayouts() {
    return [];
  },
  async verifyPayout() {
    return null;
  },
  async refundPayment({ reference }) {
    const made = refunds.get(reference) ?? {
      id: String(5000 + refunds.size),
      status: 'pending',
      amountKobo: charges.get(reference)?.transfer.amountKobo ?? 0,
    };
    refunds.set(reference, made);
    return made;
  },
  async getRefund(id) {
    const made = [...refunds.values()].find((r) => r.id === id) ?? null;
    // Paystack sends a test refund on the next look.
    if (made) made.status = 'processed';
    return made;
  },
  async findRefunds(reference) {
    const made = refunds.get(reference);
    return made ? [made] : [];
  },
};
const refunds = new Map<
  string,
  { id: string; status: string; amountKobo: number }
>();
const noon = (day: string) =>
  new Date(lagosDayRange(day).from.getTime() + 12 * 3_600_000);

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  if (
    process.env.NODE_ENV !== 'test' ||
    !process.send ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated browser test process required.');
  const app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
    paymentProvider: provider,
  });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const ledger = new LedgerService(url);
  const { db } = ledger;
  const sessions = {} as Record<
    string,
    { token: string; device: string; id: string }
  >;
  async function person(name: string, role: string) {
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    const email = `${name.split(' ')[0]?.toLowerCase()}@example.test`;
    const user = await db.user.create({
      data: {
        name,
        role,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
        staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
      },
    });
    await db.authSession.create({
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
    await confirmStaffFixture(db, user.id);
    return { token, device, id: user.id };
  }
  sessions.admin = await person('Olumide Sanni', 'admin');
  sessions.finance = await person('Ngozi Eze', 'finance');

  /** A buyer's card top-up on `day`, credited or not. */
  async function topup(
    name: string,
    day: string,
    naira: number,
    credited: boolean,
    /** What our records say was paid, when it differs from Paystack. */
    recordedNaira = naira,
  ) {
    const email = `${randomUUID()}@example.test`;
    const user = await db.user.create({
      data: {
        name,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    });
    const wallet = await ledger.openWallet(user.id);
    const quote = quoteCardFunding(recordedNaira * 100, 'local');
    const reference = `auction-card-${randomUUID()}`;
    await db.payment.create({
      data: {
        userId: user.id,
        walletId: wallet.id,
        provider: 'paystack',
        providerRef: reference,
        amountKobo: BigInt(recordedNaira * 100),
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
        customerCode: 'CUS_demo',
        amountKobo: naira * 100,
        feeKobo: quote.feeKobo,
        currency: 'NGN',
        domain: 'test',
        status: 'success',
        channel: 'card',
        customerEmail: email,
        cardCountry: 'NG',
      },
    });
    return reference;
  }

  const today = lagosDay();
  const problemDay = shiftLagosDay(today, -1);
  const matchedDay = shiftLagosDay(today, -2);
  const closedDay = shiftLagosDay(today, -3);
  await topup('Kelechi Uba', problemDay, 100_000, false);
  await topup('Halima Sani', problemDay, 25_000, true, 20_000);
  const stray = `PSK-${randomUUID().slice(0, 8)}`;
  charges.set(stray, {
    at: noon(problemDay),
    transfer: {
      reference: stray,
      customerCode: 'CUS_closed_account',
      amountKobo: 3_750_000,
      feeKobo: 5_000,
      currency: 'NGN',
      domain: 'test',
      status: 'success',
      channel: 'dedicated_nuban',
    },
  });
  await topup('Tunde Bello', problemDay, 50_000, true);
  await topup('Aisha Bello', problemDay, 15_000, true);
  await topup('Funke Adeyemi', matchedDay, 40_000, true);
  await topup('Ibrahim Musa', matchedDay, 15_000, true);
  await topup('Kemi Lawal', closedDay, 30_000, true);

  const admin = sessions.admin;
  const post = async (path: string, body: object) => {
    const r = await fetch(`${base}/admin/finance/reconciliation/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${admin.token}`,
        'X-Device-Id': admin.device,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ idempotencyKey: randomUUID(), ...body }),
    });
    if (!r.ok) throw new Error(`${path} failed: ${r.status}`);
  };
  for (const day of [closedDay, matchedDay, problemDay])
    await post('check', { day });
  await post('close', { day: closedDay, note: 'Matched first time.' });
  // The Finance overview shows its cards once its figures exist.
  await new OverviewMaintenance(ledger).refresh(true);

  process.on('message', (message: { command: string }) => {
    if (message.command === 'stop') process.exit();
  });
  process.on('disconnect', () => process.exit());
  process.send({
    ready: true,
    url: base,
    sessions,
    days: { problemDay, matchedDay, closedDay },
  });
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
