import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemLogKeepDays } from '../packages/shared/src/engineering-records';
import { scrubText } from '../packages/shared/src/error-report-scrub';

// infra/ops/collect-ops.py, run for real against a stand-in docker.
const python = process.platform === 'win32' ? 'python' : 'python3';
const script = resolve('infra/ops/collect-ops.py');
const fakeDocker = resolve('tests/fixtures/ops/fake-docker.mjs');
type Line = ['stdout' | 'stderr', string, string];
type Entry = {
  id: string;
  service: string;
  level: string;
  message: string;
  count: number;
  firstAt: string;
  lastAt: string;
  slowestMs?: number;
};
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ops-'));
  mkdirSync(join(dir, 'backups'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Docker-style timestamp, a number of seconds ago. */
const ago = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString().replace('Z', '000000Z');
const stamp = (hoursAgo: number) =>
  new Date(Date.now() - hoursAgo * 3_600_000)
    .toISOString()
    .replace(/[-:]|\.\d+/g, '');
function collect(
  containers: {
    id: string;
    service: string;
    lines: Line[];
    broken?: boolean;
  }[],
  extra: object = {},
) {
  writeFileSync(
    join(dir, 'fake.json'),
    JSON.stringify({ containers, ...extra }),
  );
  const command = JSON.stringify([process.execPath, fakeDocker]);
  const run = spawnSync(python, [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      OPS_DIR: join(dir, 'ops'),
      OPS_STATE_FILE: join(dir, 'state', 'state.json'),
      BACKUP_DIR: join(dir, 'backups'),
      OPS_DOCKER: command,
      OPS_SYSTEMCTL: command,
      FAKE_OPS: join(dir, 'fake.json'),
      // Never hand test files to another account when run as root.
      OPS_READER_GID: '0',
    },
  });
  if (run.error) throw run.error;
  return run;
}
const status = () =>
  JSON.parse(readFileSync(join(dir, 'ops/status.json'), 'utf8'));
const entries = (): Entry[] =>
  readdirSync(join(dir, 'ops/logs'))
    .sort()
    .flatMap((f) =>
      readFileSync(join(dir, 'ops/logs', f), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Entry),
    );
const caddy = (status: number, over: object = {}) =>
  JSON.stringify({
    level: 'error',
    logger: 'http.log.access.log3',
    msg: 'handled request',
    status,
    duration: 0.25,
    request: {
      method: 'GET',
      host: 'api.giddydeal.ng',
      uri: '/staff/me?token=abc#x',
      client_ip: '194.207.252.2',
      headers: { 'X-Device-Id': ['d0e7e7ef'], Cookie: ['secret'] },
    },
    ...over,
  });

describe('server log collector', () => {
  it('keeps warnings and errors from every service, without routine lines', () => {
    collect([
      {
        id: 'a1',
        service: 'api',
        lines: [
          [
            'stdout',
            ago(90),
            '\u001b[32m[Nest] 19  - \u001b[39m12/15/2026, 5:53:34 AM \u001b[32m    LOG\u001b[39m [RouterExplorer] Mapped {/x, GET} route +0ms',
          ],
          [
            'stdout',
            ago(89),
            '\u001b[31m[Nest] 19  - \u001b[39m12/15/2026, 5:53:34 AM \u001b[31m  ERROR\u001b[39m [App] Boom +3ms',
          ],
          ['stderr', ago(88), '../../.env not found. Continuing without it.'],
          ['stderr', ago(87), 'Admin alerts will retry.'],
          ['stderr', ago(86), 'TypeError: x is undefined'],
          ['stderr', ago(86), '    at run (/workspace/a.ts:1:2)'],
          ['stdout', ago(85), 'Worker ready.'],
        ],
      },
      {
        id: 'p1',
        service: 'postgres',
        lines: [
          ['stderr', ago(80), '2026 UTC [27] LOG:  checkpoint complete: ERROR'],
          ['stderr', ago(79), '2026 UTC [9] ERROR:  duplicate key value'],
          [
            'stderr',
            ago(79),
            '2026 UTC [9] DETAIL:  Key (name)=(Ada) ERROR: x',
          ],
          ['stderr', ago(79), '2026 UTC [9] STATEMENT:  insert ERROR:  y'],
        ],
      },
      {
        id: 'r1',
        service: 'redis',
        lines: [
          ['stdout', ago(70), '1:M 15 Dec 2026 06:24:19.310 * Saving'],
          ['stdout', ago(69), '1:M 15 Dec 2026 06:24:19.310 # Failed saving'],
        ],
      },
      {
        id: 'm1',
        service: 'meilisearch',
        lines: [
          [
            'stdout',
            ago(60),
            '\u001b[2m2026-12-15T06:25:18Z\u001b[0m \u001b[32m INFO\u001b[0m HTTP request ERROR',
          ],
          ['stdout', ago(59), '2026-12-15T06:25:18Z  WARN index slow'],
        ],
      },
      {
        id: 'c1',
        service: 'caddy',
        lines: [
          ['stderr', ago(50), caddy(200)],
          ['stderr', ago(49), caddy(404)],
          ['stderr', ago(48), caddy(502)],
          ['stderr', ago(47), caddy(502, { duration: 12 })],
          ['stderr', ago(46), caddy(503)],
        ],
      },
      { id: 'x1', service: 'stranger', lines: [['stderr', ago(1), 'Error']] },
    ]);
    const seen = entries().map((e) => [e.service, e.level, e.message]);
    expect(seen).toEqual([
      ['api', 'error', '[App] Boom'],
      ['api', 'warning', 'Admin alerts will retry.'],
      [
        'api',
        'error',
        'TypeError: x is undefined\n    at run (/workspace/a.ts:1:2)',
      ],
      ['postgres', 'error', 'ERROR: duplicate key value'],
      ['redis', 'error', 'Failed saving'],
      ['meilisearch', 'warning', 'index slow'],
      ['caddy', 'error', 'GET api.giddydeal.ng/staff/me answered 502'],
      ['caddy', 'warning', 'GET api.giddydeal.ng/staff/me answered 503'],
    ]);
    expect(entries().find((e) => e.message.endsWith('502'))).toMatchObject({
      count: 2,
      slowestMs: 12000,
    });
    const all = JSON.stringify(entries());
    for (const secret of ['194.207', 'd0e7e7ef', 'secret', 'token=abc', 'Ada'])
      expect(all).not.toContain(secret);
    expect(status().logsOk).toBe(true);
  }, 30_000);

  it('masks personal data and secrets, the same way as error reports', () => {
    const samples = [
      'mail ada.obi@example.com now',
      'call +2348031234567 or 08031234567',
      'Bearer abcdefghijkl.mnop',
      'key sk_test_abcdefghij1234',
      'card 4084 0840 8408 4081',
      'bvn 12345678901 otp 123456',
      'session ' + 'a1B2'.repeat(10),
      'postgresql://user:p4ss@postgres:5432/db',
      'plain words stay as they are 12 34',
    ];
    const raw = [
      'from 194.207.252.2 and 2a02:4780:1:2::5 and 2001:db8:1:2:3:4:5:6',
      'GET /reset-password?code=hello failed at 05:21:36',
      'GET https://giddydeal.ng/a?b=c',
    ];
    const lines = [...samples, ...raw].map((text, i): Line => [
      'stderr',
      ago(100 - i),
      text,
    ]);
    collect([{ id: 'a1', service: 'api', lines }]);
    const seen = entries().map((e) => e.message);
    expect(seen.slice(0, samples.length)).toEqual(samples.map(scrubText));
    expect(seen.slice(samples.length)).toEqual([
      'from [ip] and [ip] and [ip]',
      'GET /reset-password failed at 05:21:36',
      'GET https://giddydeal.ng/a',
    ]);
    expect(seen.join()).not.toMatch(
      /ada\.obi|803123|abcdefghij|4084|12345|a1B2|p4ss/,
    );
  }, 30_000);

  it('groups repeats, resumes without counting twice and follows new containers', () => {
    const first: Line[] = [
      ['stderr', ago(60), 'Queue unavailable.'],
      ['stderr', ago(50), 'Queue unavailable.'],
    ];
    collect([{ id: 'old', service: 'worker', lines: first }]);
    collect([{ id: 'old', service: 'worker', lines: first }]);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]?.count).toBe(2);
    // A deploy replaces the container; its first lines are all read.
    collect([
      {
        id: 'new',
        service: 'worker',
        lines: [['stderr', ago(40), 'Queue unavailable.']],
      },
    ]);
    const [entry] = entries();
    expect(entry?.count).toBe(3);
    expect(entry && entry.firstAt < entry.lastAt).toBe(true);
  }, 30_000);

  it('misses nothing when thousands of lines arrive between runs', () => {
    const start: Line = ['stderr', ago(60), 'Queue unavailable.'];
    collect([{ id: 'a1', service: 'api', lines: [start] }]);
    const at = ago(30);
    const burst = Array.from({ length: 4000 }, (): Line => [
      'stderr',
      at,
      'Queue unavailable.',
    ]);
    collect([{ id: 'a1', service: 'api', lines: [start, ...burst] }]);
    expect(entries()[0]?.count).toBe(4001);
  }, 30_000);

  it('caps different messages per service and deletes days older than a month', () => {
    mkdirSync(join(dir, 'ops/logs'), { recursive: true });
    const daysAgo = (days: number) =>
      join(
        dir,
        'ops/logs',
        // Files are named by the day in Lagos.
        new Date(Date.now() + 3_600_000 - days * 86_400_000)
          .toISOString()
          .slice(0, 10) + '.jsonl',
      );
    const kept = daysAgo(systemLogKeepDays - 1);
    const expired = daysAgo(systemLogKeepDays);
    for (const path of [kept, expired]) writeFileSync(path, '');
    const at = ago(5);
    collect([
      {
        id: 'a1',
        service: 'api',
        lines: Array.from({ length: 420 }, (_, i): Line => [
          'stderr',
          at,
          `Problem ${i} happened`,
        ]),
      },
    ]);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(expired)).toBe(false);
    expect(entries()).toHaveLength(301);
    expect(
      entries().find((e) => e.message.startsWith('More different'))?.count,
    ).toBe(120);
  }, 30_000);

  it('keeps reporting the rest when one service or Docker cannot be read', () => {
    const run = collect([
      { id: 'b1', service: 'redis', lines: [], broken: true },
      {
        id: 'a1',
        service: 'api',
        lines: [['stderr', ago(5), 'Error here']],
      },
    ]);
    expect(run.status).toBe(0);
    expect(entries()).toHaveLength(1);
    expect(status().logsOk).toBe(false);
    expect(collect([], { dockerDown: true }).status).toBe(1);
    expect(status()).toMatchObject({ logsOk: false, backups: { items: [] } });
  }, 30_000);
});

describe('backup summary', () => {
  it('reads backups, off-site copies, the restore test and the schedule', () => {
    const file = (name: string, text = 'x') =>
      writeFileSync(join(dir, 'backups', name), text);
    const daily = `postgres-${stamp(2)}-daily.dump`;
    const deploy = `postgres-${stamp(5)}-pre-deploy.dump`;
    const old = `postgres-${stamp(30)}-daily.dump`;
    const now = `postgres-${stamp(0)}-manual.dump`;
    file(daily, '12345');
    file(daily + '.sha256');
    file(daily + '.offsite', 'yes\n');
    file(deploy);
    file(deploy + '.offsite', 'pending\n');
    file(now);
    file(now + '.offsite', 'pending\n');
    file(old);
    file(`postgres-${stamp(1)}-daily.dump.partial`);
    file(`redis-${stamp(2)}-daily.rdb`);
    file(
      'last-restore-check.json',
      JSON.stringify({
        at: '2026-12-13T03:00:50.000Z',
        ok: true,
        backup: daily,
      }),
    );
    collect([], {
      systemd: {
        'lotvanta-backup.timer': {
          NextElapseUSecRealtime: 'Wed 2026-12-16 01:34:03 UTC',
        },
        'lotvanta-backup.service': {
          Result: 'exit-code',
          ActiveState: 'failed',
        },
      },
    });
    const { backups } = status();
    expect(
      backups.items.map((i: Record<string, unknown>) => [
        i.label,
        i.offsite,
        i.checksum,
        i.bytes,
      ]),
    ).toEqual([
      ['manual', 'pending', false, 1],
      ['daily', 'yes', true, 5],
      ['pre-deploy', 'failed', false, 1],
      ['daily', 'unknown', false, 1],
    ]);
    expect(backups).toMatchObject({
      nextDailyAt: '2026-12-16T01:34:03.000Z',
      nextRestoreTestAt: null,
      lastRunFailed: true,
      running: false,
      restoreTest: { ok: true, at: '2026-12-13T03:00:50.000Z' },
    });
  }, 30_000);
});
