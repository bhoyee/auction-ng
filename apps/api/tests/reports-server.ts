// Node IPC controls exist only in this isolated test process, never in the HTTP API.
// Insights › Reports browser tests: the mockup's Sales history on a
// throwaway database, read through the real staff API.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApi } from '../src/app';
import { LocalImageStore } from '../src/catalogue/local-image-store';
import { ReportExportService } from '../src/reports/exports/export-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { encryptPii, hashPii } from '../src/security/pii';
import { seedReportHistory } from '../prisma/report-history-seed';
import { seedReportFixtures } from './report-fixtures';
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
    // Export files go to a throwaway folder (Reports part 3).
    imageStore: new LocalImageStore(
      await mkdtemp(path.join(tmpdir(), 'giddydeal-report-files-')),
      'http://localhost',
    ),
    // Scheduled report emails are accepted and dropped (Reports part 4).
    reportMail: { async send() {} },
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
  sessions.admin = await person('Ada Okafor', 'admin');
  sessions.manager = await person('Olumide Sanni', 'manager');
  sessions.finance = await person('Ngozi Eze', 'finance');
  await seedReportHistory(ledger);
  await seedReportFixtures(ledger, [sessions.admin.id, sessions.manager.id]);
  await new OverviewMaintenance(ledger).refresh(true);
  // Stands in for the worker: make queued export files every second.
  const exportsService = app.get(ReportExportService);
  let running = false;
  setInterval(() => {
    if (running) return;
    running = true;
    exportsService
      .run()
      .catch((error: unknown) => console.error(error))
      .finally(() => (running = false));
  }, 1000);
  process.on('message', (message: { command: string }) => {
    if (message.command === 'stop') process.exit();
  });
  process.on('disconnect', () => process.exit());
  process.send({ ready: true, url: await app.getUrl(), sessions });
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
