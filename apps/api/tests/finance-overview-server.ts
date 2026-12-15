// Node IPC controls exist only in this isolated test process, never in the HTTP API.
import { randomBytes, randomUUID } from 'node:crypto';
import { lagosMonth, shiftMonth } from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { encryptPii, hashPii } from '../src/security/pii';
import { seedWalletDemo } from '../prisma/wallet-demo-seed';
import { seedFinanceFixtures } from './finance-fixtures';
import { confirmStaffFixture } from './confirmed-staff';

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
  sessions.support = await person('Chiamaka Obi', 'support');
  const month = lagosMonth();
  await seedFinanceFixtures(ledger, {
    month,
    previous: shiftMonth(month, -1),
    adminId: sessions.admin.id,
    financeId: sessions.finance.id,
    history: 10,
  });
  await new OverviewMaintenance(ledger).refresh(true);
  // Kelechi Uba and three other wallets (mockup admin-wallet.png).
  const walletId = await seedWalletDemo(ledger);
  process.on('message', (message: { command: string }) => {
    if (message.command === 'stop') process.exit();
  });
  process.on('disconnect', () => process.exit());
  process.send({
    ready: true,
    url: await app.getUrl(),
    sessions,
    walletId,
  });
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
