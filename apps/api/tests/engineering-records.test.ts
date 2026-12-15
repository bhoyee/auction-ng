import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backupProblems,
  databaseBackupPageSchema,
  systemLogPageSchema,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import {
  BackupCheckService,
  backupEventId,
  backupMessage,
  backupProblemOf,
} from '../src/engineering/backup-check';
import { EngineeringService } from '../src/engineering/engineering-service';
import { MobileLogsService } from '../src/engineering/mobile-logs-service';
import { OpsReports } from '../src/engineering/ops-reports';
import { errorLogLine } from '../src/error-reporting';
import { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';
import {
  StaffActivityService,
  staffNoticeMessageSchema,
} from '../src/staff-admin/staff-activity-service';
import { confirmStaffFixture } from './confirmed-staff';

// Engineering › System logs and Database backups (2026-12-15).
const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const dir = mkdtempSync(join(tmpdir(), 'engineering-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'logs'), { recursive: true });
});

const log = (over: object = {}) => ({
  id: randomBytes(8).toString('hex'),
  service: 'api',
  level: 'error',
  message: 'Something failed',
  count: 1,
  firstAt: ago(1),
  lastAt: ago(1),
  ...over,
});
const writeLogs = (day: string, rows: unknown[]) =>
  writeFileSync(
    join(dir, 'logs', day + '.jsonl'),
    rows
      .map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
      .join('\n') + '\n',
  );
const backup = (hours: number, label = 'daily', offsite = 'yes') => ({
  id: ago(hours).replace(/[-:]|\.\d+/g, '') + '-' + label,
  at: ago(hours),
  label,
  bytes: 4_369_546,
  checksum: true,
  offsite,
});
function writeStatus(backups: object = {}, over: object = {}) {
  writeFileSync(
    join(dir, 'status.json'),
    JSON.stringify({
      version: 1,
      collectedAt: ago(0.01),
      logsOk: true,
      backups: {
        usedBytes: 638_417_716,
        lastRunFailed: false,
        running: false,
        nextDailyAt: ago(-14),
        restoreTest: { at: ago(48), ok: true, backup: 'postgres-x.dump' },
        nextRestoreTestAt: ago(-100),
        items: [backup(10)],
        ...backups,
      },
      ...over,
    }),
  );
}
const service = () => new EngineeringService(new OpsReports(dir), () => NOW);

describe('System logs', () => {
  it('filters by service, level, time and words, newest first', async () => {
    writeStatus();
    writeLogs('2026-12-15', [
      log({ message: 'Newest', lastAt: ago(0.5) }),
      log({ message: 'Queue TIMEOUT', service: 'worker', level: 'warning' }),
      log({ message: 'Older', lastAt: ago(3) }),
    ]);
    writeLogs('2026-12-12', [log({ message: 'Days ago', lastAt: ago(72) })]);
    const messages = async (query: object) =>
      (await service().systemLogs(query)).items.map((i) => i.message);
    expect(await messages({})).toEqual(['Newest', 'Queue TIMEOUT', 'Older']);
    expect(await messages({ period: '1' })).toEqual([
      'Newest',
      'Queue TIMEOUT',
    ]);
    expect(await messages({ period: '168' })).toHaveLength(4);
    expect(await messages({ service: 'worker' })).toEqual(['Queue TIMEOUT']);
    expect(await messages({ level: 'error' })).toEqual(['Newest', 'Older']);
    expect(await messages({ search: 'timeout' })).toEqual(['Queue TIMEOUT']);
    expect(await service().systemLogs({})).toMatchObject({
      state: 'ok',
      complete: true,
      nextCursor: null,
    });
  });

  it('pages through every entry once, even with equal times', async () => {
    writeStatus();
    writeLogs(
      '2026-12-15',
      Array.from({ length: 120 }, (_, i) => log({ message: `Row ${i}` })),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service().systemLogs({ cursor });
      expect(page.items.length).toBeLessThanOrEqual(50);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
  });

  it('pages across a month and reads only the days a page needs', async () => {
    writeStatus();
    for (let day = 0; day < 30; day++)
      writeLogs(
        ago(day * 24).slice(0, 10),
        Array.from({ length: 10 }, (_, i) =>
          log({
            message: day === 29 && i === 0 ? 'Rare problem' : `Day ${day}`,
            lastAt: ago(day * 24 + i / 100),
          }),
        ),
      );
    let opened = 0;
    class Counting extends OpsReports {
      override async *logDays(from: string, to?: string) {
        for await (const day of super.logDays(from, to)) {
          opened++;
          yield day;
        }
      }
    }
    const s = new EngineeringService(new Counting(dir), () => NOW);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      opened = 0;
      const page = await s.systemLogs({ period: '720', cursor });
      expect(opened).toBeLessThanOrEqual(7);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(300);
    expect(new Set(seen).size).toBe(300);
    const rare = { period: '720', search: 'rare' };
    expect((await s.systemLogs(rare)).items).toHaveLength(1);
    expect((await s.systemLogs({ ...rare, period: '168' })).items).toEqual([]);
  });

  it('refuses unknown filters, big pages and made-up cursors', async () => {
    writeStatus();
    for (const query of [
      { service: 'other' },
      { level: 'info' },
      { period: '9999' },
      { limit: '51' },
      { path: '../../etc/passwd' },
      { cursor: 'not-a-cursor' },
    ])
      await expect(service().systemLogs(query)).rejects.toMatchObject({
        status: 400,
      });
  });

  it('skips damaged lines and masks anything the server missed', async () => {
    writeStatus();
    writeLogs('2026-12-15', [
      '{"half":',
      '',
      log({ service: 'unknown' }),
      log({ message: 'Mail to ada@example.com failed' }),
    ]);
    const page = await service().systemLogs({});
    expect(page.items.map((i) => i.message)).toEqual([
      'Mail to [email] failed',
    ]);
  });

  it('shows new entries as soon as the file changes', async () => {
    writeStatus();
    const s = service();
    writeLogs('2026-12-15', [log()]);
    expect((await s.systemLogs({})).items).toHaveLength(1);
    writeLogs('2026-12-15', [log(), log()]);
    expect((await s.systemLogs({})).items).toHaveLength(2);
  });

  it('says when the server has never reported, or has stopped', async () => {
    for (const reports of [new OpsReports(''), new OpsReports(dir)])
      expect(
        await new EngineeringService(reports, () => NOW).systemLogs({}),
      ).toMatchObject({ state: 'not-set-up', items: [], collectedAt: null });
    writeStatus({}, { collectedAt: ago(1), logsOk: false });
    expect(await service().systemLogs({})).toMatchObject({
      state: 'stale',
      complete: false,
    });
    writeFileSync(join(dir, 'status.json'), '{"collectedAt":');
    expect((await service().systemLogs({})).state).toBe('not-set-up');
  });
});

describe('Database backups', () => {
  it('summarises the last daily backup and lists every type', async () => {
    writeStatus({
      items: [
        backup(1, 'pre-deploy', 'pending'),
        backup(2, 'before-bid-fix', 'unknown'),
        backup(10),
      ],
    });
    const page = await service().databaseBackups({});
    expect(page.summary).toMatchObject({
      problems: [],
      keepDays: 14,
      lastDaily: { at: ago(10), offsite: 'yes' },
    });
    expect(page.items.map((i) => [i.kind, i.label])).toEqual([
      ['pre-deploy', 'pre-deploy'],
      ['manual', 'before-bid-fix'],
      ['daily', 'daily'],
    ]);
    expect(
      (await service().databaseBackups({ kind: 'manual' })).items,
    ).toHaveLength(1);
  });

  it('pages through more than fifty backups', async () => {
    writeStatus({
      items: Array.from({ length: 70 }, (_, i) => backup(i + 1)),
    });
    const first = await service().databaseBackups({});
    expect(first.items).toHaveLength(50);
    const second = await service().databaseBackups({
      cursor: first.nextCursor ?? '',
    });
    expect(second.items).toHaveLength(20);
    expect(second.nextCursor).toBeNull();
  });
});

describe('Backup alert', () => {
  const keys: string[] = [];
  beforeEach(() => void keys.splice(0));
  const db = {
    staffActivityEvent: {
      async createMany(args: { data: { sourceKey: string }[] }) {
        const fresh = args.data.filter((d) => !keys.includes(d.sourceKey));
        keys.push(...fresh.map((d) => d.sourceKey));
        return { count: fresh.length };
      },
    },
  };
  const run = (at = NOW) =>
    new BackupCheckService(db, new OpsReports(dir), () => new Date(at)).run();

  it('stays quiet before the first report and while all is well', async () => {
    expect(await run()).toEqual({ problems: [], alerted: 0 });
    writeStatus();
    expect(await run()).toEqual({ problems: [], alerted: 0 });
    // Never tested yet: shown on the page, not an alert.
    writeStatus({ restoreTest: null });
    expect((await run()).problems).toEqual([]);
    expect(keys).toEqual([]);
  });

  it.each([
    ['late', { items: [backup(27)] }],
    ['late', { items: [backup(1, 'pre-deploy')] }],
    ['offsite-failed', { items: [backup(2, 'daily', 'failed')] }],
    ['run-failed', { lastRunFailed: true }],
    ['restore-failed', { restoreTest: { at: ago(1), ok: false, backup: '' } }],
    [
      'restore-late',
      { restoreTest: { at: ago(24 * 9), ok: true, backup: '' } },
    ],
  ])('reports %s once a day', async (problem, backups) => {
    writeStatus(backups);
    expect(await run()).toEqual({ problems: [problem], alerted: 1 });
    expect((await run()).alerted).toBe(0);
    expect(keys).toEqual([`system.backup:2026-12-15:${problem}`]);
  });

  it('reports one problem when the server has stopped reporting', async () => {
    writeStatus({ items: [] }, { collectedAt: ago(3) });
    expect((await run()).problems).toEqual(['not-reporting']);
  });

  it('gives every problem its own valid notice', () => {
    for (const problem of backupProblems) {
      expect(backupProblemOf(backupEventId('key', problem))).toBe(problem);
      const message = backupMessage(problem);
      expect(staffNoticeMessageSchema.parse(message)).toEqual(message);
    }
  });
});

describe('request error log line', () => {
  it('names the request and error, never the message or query', () => {
    const error = Object.assign(new TypeError('ada@example.com is taken'), {
      code: 'P2024',
    });
    const line = errorLogLine(error, {
      method: 'GET',
      url: '/staff/me?token=secret',
    });
    expect(line).toBe('Request error: GET /staff/me (TypeError P2024)');
    expect(errorLogLine('text', {})).toBe('Request error: (string)');
  });
});

describe('Engineering endpoints', () => {
  let app: Awaited<ReturnType<typeof createApi>>;
  let ledger: LedgerService;
  let base = '';
  beforeAll(async () => {
    const url = process.env.SYSTEM_HEALTH_TEST_DATABASE_URL;
    if (
      process.env.NODE_ENV !== 'test' ||
      !url ||
      !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
    )
      throw new Error('Isolated system health database required.');
    app = await createApi({
      databaseUrl: url,
      mode: 'local',
      origins: ['http://localhost:3301'],
      emailProvider: { async sendCode() {} },
      engineering: service(),
      mobileLogs: new MobileLogsService({}),
    });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    ledger = new LedgerService(url);
  }, 120_000);
  afterAll(async () => {
    await ledger?.close();
    await app?.close();
  });
  it('waits for a database connection when the staff portal opens', async () => {
    // The portal sends about thirty reads at once; none may give up waiting.
    const answers = await Promise.all(
      Array.from({ length: 34 }, () =>
        ledger.db.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_sleep(0.8)`;
          return true;
        }),
      ),
    );
    expect(answers).toHaveLength(34);
  }, 30_000);
  async function person(role: string) {
    const email = `${randomUUID()}@example.test`;
    const token = randomBytes(32).toString('base64url');
    const device = randomUUID();
    const user = await ledger.db.user.create({
      data: {
        name: `Test ${role}`,
        role,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
        staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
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
    return {
      id: user.id,
      get: (path: string) =>
        fetch(base + path, {
          headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': device },
        }),
    };
  }

  it('opens for admins only by default', async () => {
    writeStatus();
    writeLogs('2026-12-15', [log()]);
    const admin = await person('admin');
    const paths = [
      '/admin/system-logs',
      '/admin/database-backups',
      '/admin/mobile-logs',
      '/admin/mobile-logs/101',
    ];
    const [logs, backups] = await Promise.all(paths.map((p) => admin.get(p)));
    expect(logs?.status).toBe(200);
    expect(logs?.headers.get('cache-control')).toBe('no-store');
    expect(systemLogPageSchema.parse(await logs?.json()).items).toHaveLength(1);
    expect(backups?.status).toBe(200);
    expect(
      databaseBackupPageSchema.parse(await backups?.json()).summary?.lastDaily,
    ).toBeTruthy();
    expect((await admin.get('/admin/system-logs?service=x')).status).toBe(400);
    const mobile = await admin.get('/admin/mobile-logs');
    expect(mobile.headers.get('cache-control')).toBe('no-store');
    expect(await mobile.json()).toMatchObject({ state: 'not-set-up' });
    expect((await admin.get('/admin/mobile-logs/101')).status).toBe(404);
    for (const role of ['manager', 'finance', 'support', 'intake', 'warehouse'])
      for (const path of paths)
        expect((await (await person(role)).get(path)).status).toBe(403);
    for (const path of paths)
      expect((await fetch(base + path)).status).toBe(401);
  });

  it('tells people who can open the page, and nobody else', async () => {
    const admin = await person('admin');
    const support = await person('support');
    writeStatus({ items: [backup(30)] });
    // A far-off day, so reruns on a kept database start fresh.
    const day = new Date(
      Date.UTC(2100 + Math.floor(Math.random() * 7000), 0, 5, 12),
    );
    writeStatus({ items: [backup(30)] }, { collectedAt: day.toISOString() });
    const check = new BackupCheckService(
      ledger.db,
      new OpsReports(dir),
      () => day,
    );
    const result = await check.run();
    expect(result.problems).toContain('late');
    expect(result.alerted).toBe(result.problems.length);
    expect((await check.run()).alerted).toBe(0);
    const event = await ledger.db.staffActivityEvent.findFirstOrThrow({
      where: {
        kind: 'system.backup',
        sourceKey: {
          startsWith: 'system.backup:' + day.toISOString().slice(0, 10),
          endsWith: ':late',
        },
      },
    });
    await new StaffActivityService(ledger).flush();
    const notices = await ledger.db.notification.findMany({
      where: { reference: { startsWith: 'staff:' + event.id + ':' } },
    });
    expect(notices.map((n) => n.userId)).toContain(admin.id);
    expect(notices.map((n) => n.userId)).not.toContain(support.id);
    expect(notices[0]?.staffPermission).toBe('system.view');
  });
});
