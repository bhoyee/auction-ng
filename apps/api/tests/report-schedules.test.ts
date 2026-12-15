import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  scheduleListSchema,
  scheduleRunListSchema,
  scheduleSchema,
  scheduleTestResultSchema,
  scheduleUnsubscribeResultSchema,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import {
  EmailDeliveryError,
  type EmailMessage,
  type MailDelivery,
} from '../src/email/mail-delivery';
import { LedgerService } from '../src/ledger/ledger-service';
import { ReportScheduleService } from '../src/reports/schedules/schedule-service';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { confirmStaffFixture } from './confirmed-staff';

// Insights › Reports part 4 (2026-12-11): scheduled email reports go only to
// admins and to addresses an admin adds, once per period.

let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
let schedules: ReportScheduleService;
type Sent = { to: string; message: EmailMessage; key?: string };
const sent: Sent[] = [];
/** Addresses whose emails fail, and how. */
const failing = new Map<string, 'temporary' | 'permanent'>();
const mail: MailDelivery = {
  async send(to, message, key) {
    const mode = failing.get(to);
    if (mode)
      throw new EmailDeliveryError('Delivery failed.', mode === 'temporary');
    sent.push({ to, message, key });
  },
};
type Who = { token: string; device: string; userId: string; email: string };
let admin: Who, admin2: Who, manager: Who, viewer: Who;

beforeAll(async () => {
  const url = process.env.REPORT_SCHEDULES_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated report schedules database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
    reportMail: mail,
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  schedules = app.get(ReportScheduleService);
  // Report figures are ready once the worker has refreshed them.
  await new OverviewMaintenance(ledger).refresh(true);
  admin = await person('admin', undefined, 'Ada Okafor');
  admin2 = await person('admin', undefined, 'Bola Adeyemi');
  manager = await person('manager', [
    'reports.view',
    'reports.manage',
    'dashboard.view',
  ]);
  viewer = await person('manager', ['reports.view']);
}, 300_000);
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

async function person(
  role: string,
  permissions?: string[],
  name = `Test ${role}`,
): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
      ...(permissions
        ? {
            staffMembership: {
              create: {
                role: {
                  create: {
                    name: 'Custom ' + randomUUID().slice(0, 8),
                    key: 'custom-' + randomUUID(),
                    permissions,
                  },
                },
              },
            },
          }
        : {}),
    },
  });
  await ledger.db.authSession.create({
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
  await confirmStaffFixture(ledger.db, user.id);
  return { token, device, userId: user.id, email };
}

const call = (
  who: Who,
  route: string,
  body?: unknown,
  method?: 'POST' | 'PATCH' | 'DELETE',
) =>
  fetch(base + route, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const weekly = (extra: Record<string, unknown> = {}) => ({
  report: 'sales',
  formats: ['pdf', 'xlsx'],
  frequency: 'weekly',
  sendHour: 7,
  weekday: 1,
  admins: [admin.userId],
  ...extra,
});
async function create(who: Who, body: unknown) {
  const res = await call(who, '/admin/report-schedules', body);
  expect(res.status).toBe(200);
  return scheduleSchema.parse(await res.json());
}
/** Makes a schedule due now, as if its send time had passed. */
const due = (id: string) =>
  ledger.db.reportSchedule.update({
    where: { id },
    data: { nextRunAt: new Date(Date.now() - 1000) },
  });
const runsOf = (scheduleId: string) =>
  ledger.db.reportRun.findMany({
    where: { scheduleId },
    orderBy: { createdAt: 'asc' },
  });
const sentTo = (to: string) => sent.filter((s) => s.to === to);

describe('who receives and who decides', () => {
  it('sends only to admins, and only admins add other addresses', async () => {
    // Anyone with reports.manage can schedule, to admins.
    const s = await create(manager, weekly());
    expect(s.label).toBe('Weekly on Monday at 7:00 am');
    expect(s.admins).toEqual([{ id: admin.userId, name: 'Ada Okafor' }]);
    // …but can't make someone who isn't an admin a recipient…
    expect(
      (
        await call(
          manager,
          '/admin/report-schedules',
          weekly({ admins: [manager.userId] }),
        )
      ).status,
    ).toBe(400);
    // …and can't add an outside address.
    expect(
      (
        await call(
          manager,
          '/admin/report-schedules',
          weekly({ emails: ['accounts@example.com'] }),
        )
      ).status,
    ).toBe(403);
    // Without reports.manage there is nothing to see.
    expect((await call(viewer, '/admin/report-schedules')).status).toBe(403);

    // An admin can add one; others see it masked.
    const withEmail = await create(
      admin,
      weekly({ emails: ['Accounts@Example.com'] }),
    );
    expect(withEmail.emails).toEqual(['accounts@example.com']);
    const managerView = scheduleListSchema.parse(
      await (await call(manager, '/admin/report-schedules')).json(),
    );
    expect(managerView.canAddEmails).toBe(false);
    expect(
      managerView.items.find((i) => i.id === withEmail.id)?.emails,
    ).toEqual(['accounts@•••.com']);
    // A manager can still change a schedule that goes only to admins…
    expect(
      (
        await call(
          manager,
          `/admin/report-schedules/${s.id}`,
          weekly({ sendHour: 8 }),
          'PATCH',
        )
      ).status,
    ).toBe(200);
    // …and an admin's edit that leaves out emails keeps the address.
    const edited = await call(
      admin,
      `/admin/report-schedules/${withEmail.id}`,
      weekly({ sendHour: 9 }),
      'PATCH',
    );
    expect(edited.status).toBe(200);
    expect(
      (
        await ledger.db.reportScheduleRecipient.findMany({
          where: { scheduleId: withEmail.id, removedAt: null },
        })
      ).filter((r) => r.emailHash),
    ).toHaveLength(1);
    expect(
      (
        await call(
          manager,
          `/admin/report-schedules/${withEmail.id}`,
          weekly({ emails: [] }),
          'PATCH',
        )
      ).status,
    ).toBe(403);
    // Every change is audited, without the full address.
    const audits = await ledger.db.auditLog.findMany({
      where: { entityId: withEmail.id, entityType: 'report_schedule' },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'report.schedule_created',
      'report.schedule_updated',
    ]);
    const created = audits.find((a) => a.action === 'report.schedule_created');
    expect(
      decryptPii(Buffer.from(created?.afterCiphertext ?? []), 'audit'),
    ).not.toContain('accounts@example.com');
    await schedules.run(); // nothing is due yet
    expect(await runsOf(withEmail.id)).toHaveLength(0);
  });
});

describe('sending', () => {
  it('sends each period once, with the files, to admins and added addresses', async () => {
    const s = await create(admin, weekly({ emails: ['ceo@example.com'] }));
    await due(s.id);
    const before = sent.length;
    await Promise.all([schedules.run(), schedules.run()]);
    await schedules.run();
    const runs = await runsOf(s.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'sent', attempts: 1 });
    const mine = sent.slice(before);
    expect(mine.map((m) => m.to).sort()).toEqual(
      [admin.email, 'ceo@example.com'].sort(),
    );
    const toAdmin = mine.find((m) => m.to === admin.email);
    const toCeo = mine.find((m) => m.to === 'ceo@example.com');
    expect(toAdmin?.message.Subject).toMatch(/^Weekly Sales report · /);
    expect(toAdmin?.message.Attachments?.map((a) => a.filename)).toEqual([
      expect.stringMatching(
        /^sales-report-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.pdf$/,
      ),
      expect.stringMatching(/\.xlsx$/),
    ]);
    const [pdf, xlsx] = toAdmin?.message.Attachments ?? [];
    expect(pdf?.content.subarray(0, 4).toString()).toBe('%PDF');
    expect(xlsx?.content.subarray(0, 2).toString()).toBe('PK');
    // Admins get the live report; added addresses get only a stop link.
    expect(toAdmin?.message.HTML).toContain('/reports/sales?period=custom');
    expect(toAdmin?.message.HTML).not.toContain('report-unsubscribe');
    expect(toCeo?.message.HTML).not.toContain('/reports/sales');
    expect(toCeo?.message.HTML).toContain('/report-unsubscribe#');
    const row = await ledger.db.reportSchedule.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(row.lastStatus).toBe('sent');
    expect(row.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    const history = scheduleRunListSchema.parse(
      await (await call(admin, `/admin/report-schedules/${s.id}/runs`)).json(),
    );
    expect(history.items[0]).toMatchObject({ sent: 2, skipped: 0, failed: 0 });
    expect(
      await ledger.db.auditLog.count({
        where: { entityId: s.id, action: 'report.schedule_sent' },
      }),
    ).toBe(1);
  });

  it('skips someone who is no longer an admin', async () => {
    const s = await create(
      admin,
      weekly({ admins: [admin.userId, admin2.userId] }),
    );
    await ledger.db.user.update({
      where: { id: admin2.userId },
      data: { role: 'manager' },
    });
    try {
      await due(s.id);
      await schedules.run();
      const [run] = await runsOf(s.id);
      expect(run?.status).toBe('sent');
      const deliveries = await ledger.db.reportRunDelivery.findMany({
        where: { runId: run?.id },
      });
      expect(deliveries.map((d) => [d.status, d.reason]).sort()).toEqual([
        ['sent', null],
        ['skipped', 'No longer an active admin'],
      ]);
      expect(sentTo(admin2.email)).toHaveLength(0);
    } finally {
      await ledger.db.user.update({
        where: { id: admin2.userId },
        data: { role: 'admin' },
      });
    }
  });

  it('retries only the people not reached, then reports a partial send once', async () => {
    const s = await create(
      admin,
      weekly({ admins: [admin2.userId], emails: ['finance@example.com'] }),
    );
    failing.set(admin2.email, 'temporary');
    try {
      await due(s.id);
      for (let i = 0; i < 3; i++) await schedules.run();
    } finally {
      failing.delete(admin2.email);
    }
    const [run] = await runsOf(s.id);
    expect(run).toMatchObject({ status: 'partly_sent', attempts: 3 });
    expect(
      sentTo('finance@example.com').filter((m) =>
        m.message.Subject.includes('Sales'),
      ),
    ).toHaveLength(1);
    expect(
      await ledger.db.notification.count({
        where: { reference: `report-run:${run?.id}:partly_sent` },
      }),
    ).toBe(1);
    await schedules.run();
    expect(
      await ledger.db.notification.count({
        where: { reference: { startsWith: `report-run:${run?.id}:` } },
      }),
    ).toBe(1);
  });

  it('pauses itself when the person who set it up can no longer schedule', async () => {
    const owner = await person('manager', ['reports.view', 'reports.manage']);
    const s = await create(owner, weekly());
    await ledger.db.staffRole.updateMany({
      where: { members: { some: { userId: owner.userId } } },
      data: { permissions: ['reports.view'] },
    });
    await due(s.id);
    const before = sentTo(admin.email).length;
    await schedules.run();
    const row = await ledger.db.reportSchedule.findUniqueOrThrow({
      where: { id: s.id },
    });
    expect(row.status).toBe('paused');
    expect(row.pausedReason).toMatch(/can no longer schedule/);
    expect((await runsOf(s.id))[0]?.status).toBe('failed');
    expect(sentTo(admin.email).length).toBe(before);
  });
});

describe('review fixes', () => {
  it('only an admin changes or resumes a schedule that goes outside', async () => {
    const s = await create(admin, weekly({ emails: ['auditor@example.com'] }));
    const list = scheduleListSchema.parse(
      await (await call(manager, '/admin/report-schedules')).json(),
    );
    expect(list.items.find((i) => i.id === s.id)?.canEdit).toBe(false);
    // A manager can't switch what goes out…
    expect(
      (
        await call(
          manager,
          `/admin/report-schedules/${s.id}`,
          weekly({ report: 'auctions' }),
          'PATCH',
        )
      ).status,
    ).toBe(403);
    // …can pause it, but can't resume it.
    expect(
      (await call(manager, `/admin/report-schedules/${s.id}/pause`, {})).status,
    ).toBe(200);
    expect(
      (await call(manager, `/admin/report-schedules/${s.id}/resume`, {}))
        .status,
    ).toBe(403);
    expect(
      (await call(admin, `/admin/report-schedules/${s.id}/resume`, {})).status,
    ).toBe(200);
  });

  it('never adds back someone who used the stop link', async () => {
    const s = await create(admin, weekly({ emails: ['press@example.com'] }));
    await due(s.id);
    await schedules.run();
    const html = sentTo('press@example.com').at(-1)?.message.HTML ?? '';
    const token = /report-unsubscribe#([A-Za-z0-9._-]+)/.exec(html)?.[1] ?? '';
    expect(
      (
        await fetch(base + '/report-schedules/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
      ).status,
    ).toBe(200);
    // An admin saving the form they opened earlier.
    const stale = await call(
      admin,
      `/admin/report-schedules/${s.id}`,
      weekly({ emails: ['press@example.com'] }),
      'PATCH',
    );
    expect(stale.status).toBe(400);
    expect(await stale.text()).toContain('asked to stop');
  });

  it('a paused schedule stops sending, even between retries', async () => {
    const s = await create(admin, weekly({ admins: [admin2.userId] }));
    failing.set(admin2.email, 'temporary');
    try {
      await due(s.id);
      await schedules.run(); // first attempt fails, waits to retry
    } finally {
      failing.delete(admin2.email);
    }
    await call(admin, `/admin/report-schedules/${s.id}/pause`, {});
    const before = sentTo(admin2.email).length;
    await schedules.run();
    expect(sentTo(admin2.email).length).toBe(before);
    expect((await runsOf(s.id))[0]).toMatchObject({
      status: 'failed',
      error: 'The schedule was paused.',
    });
  });

  it('keeps a due send when an edit leaves the timing alone', async () => {
    const s = await create(admin, weekly());
    await due(s.id);
    const dueAt = (
      await ledger.db.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })
    ).nextRunAt;
    await call(
      admin,
      `/admin/report-schedules/${s.id}`,
      weekly({ formats: ['pdf'] }),
      'PATCH',
    );
    expect(
      (
        await ledger.db.reportSchedule.findUniqueOrThrow({
          where: { id: s.id },
        })
      ).nextRunAt,
    ).toEqual(dueAt);
  });

  it('a crashed test send settles instead of running forever', async () => {
    const s = await create(admin, weekly());
    const run = await ledger.db.reportRun.create({
      data: {
        scheduleId: s.id,
        runKey: 'test:' + randomUUID(),
        isTest: true,
        requestedById: admin.userId,
        periodFrom: new Date('2026-12-07'),
        periodTo: new Date('2026-12-13'),
        status: 'running',
        attempts: 3,
        lockedUntil: new Date(Date.now() - 1000),
      },
    });
    await schedules.run();
    expect(
      (await ledger.db.reportRun.findUniqueOrThrow({ where: { id: run.id } }))
        .status,
    ).toBe('failed');
  });
});

describe('stopping and testing', () => {
  it('lets an added address stop the emails with the link, and nothing else', async () => {
    const s = await create(admin, weekly({ emails: ['investor@example.com'] }));
    await due(s.id);
    await schedules.run();
    const html = sentTo('investor@example.com').at(-1)?.message.HTML ?? '';
    const token = /report-unsubscribe#([A-Za-z0-9._-]+)/.exec(html)?.[1] ?? '';
    expect(token).not.toBe('');
    const check = await fetch(base + '/report-schedules/unsubscribe/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(scheduleUnsubscribeResultSchema.parse(await check.json())).toEqual({
      title: 'Weekly Sales report',
      email: 'investor@•••.com',
      stopped: false,
    });
    const tampered = await fetch(base + '/report-schedules/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.slice(0, -2) + 'xx' }),
    });
    expect(tampered.status).toBe(401);
    const stop = await fetch(base + '/report-schedules/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(
      scheduleUnsubscribeResultSchema.parse(await stop.json()).stopped,
    ).toBe(true);
    const list = scheduleListSchema.parse(
      await (await call(admin, '/admin/report-schedules')).json(),
    );
    const after = list.items.find((i) => i.id === s.id);
    expect(after?.emails).toEqual([]);
    expect(after?.admins).toHaveLength(1);
    expect(
      await ledger.db.auditLog.count({
        where: { entityId: s.id, action: 'report.schedule_unsubscribed' },
      }),
    ).toBe(1);
  });

  it('sends a test only to the admin who asks', async () => {
    const s = await create(manager, weekly({ admins: [admin2.userId] }));
    expect(
      (await call(manager, `/admin/report-schedules/${s.id}/test`, {})).status,
    ).toBe(403);
    const res = await call(admin, `/admin/report-schedules/${s.id}/test`, {});
    expect(res.status).toBe(200);
    expect(scheduleTestResultSchema.parse(await res.json())).toEqual({
      status: 'sent',
      sentTo: admin.email,
    });
    const test = sentTo(admin.email).at(-1);
    expect(test?.message.Subject).toMatch(/^Test: Weekly Sales report/);
    expect(
      sentTo(admin2.email).some((m) => m.message.Subject.startsWith('Test:')),
    ).toBe(false);
    const runs = await runsOf(s.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ isTest: true, status: 'sent' });
  });

  it('pauses, resumes without catching up, and deletes while keeping history', async () => {
    const s = await create(admin, weekly());
    const paused = await call(
      admin,
      `/admin/report-schedules/${s.id}/pause`,
      {},
    );
    expect(scheduleSchema.parse(await paused.json()).status).toBe('paused');
    await due(s.id);
    await schedules.run();
    expect(await runsOf(s.id)).toHaveLength(0);
    const resumed = scheduleSchema.parse(
      await (
        await call(admin, `/admin/report-schedules/${s.id}/resume`, {})
      ).json(),
    );
    expect(resumed.status).toBe('active');
    expect(Date.parse(resumed.nextRunAt)).toBeGreaterThan(Date.now());
    const deleted = await call(
      admin,
      `/admin/report-schedules/${s.id}`,
      undefined,
      'DELETE',
    );
    expect(deleted.status).toBe(200);
    const list = scheduleListSchema.parse(
      await (await call(admin, '/admin/report-schedules')).json(),
    );
    expect(list.items.some((i) => i.id === s.id)).toBe(false);
    expect(
      (
        await ledger.db.reportSchedule.findUniqueOrThrow({
          where: { id: s.id },
        })
      ).status,
    ).toBe('deleted');
  });
});
