import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { systemHealthSchema } from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { BidTimings } from '../src/bids/bid-timings';
import {
  jobOutcome,
  SYSTEM_QUEUES,
  SystemHealthService,
  type SystemHealthEnv,
  type SystemHealthProbes,
} from '../src/system-health/system-health-service';
import { confirmStaffFixture } from './confirmed-staff';

// Engineering › System health (2026-12-14).
const NOW = Date.parse('2026-12-14T10:00:00Z');
const GB = 1024 ** 3;
const machine = {
  totalmem: () => 24 * GB,
  freemem: () => 21 * GB,
  loadavg: () => [0.5, 0.8, 0.96],
  cpus: () => 8,
  uptime: () => 1_000_000,
  processUptime: () => 7200,
  // Each reading adds 1,000 ms of core time, 600 of it idle: 40% busy.
  cpuTimes: (() => {
    let n = 0;
    return () => {
      n += 1;
      return { idle: n * 600, total: n * 1000 };
    };
  })(),
  wait: async () => {},
};
const healthyEnv: SystemHealthEnv = {
  BIDS_ENABLED: 'true',
  MEILISEARCH_URL: 'http://search',
  REALTIME_INTERNAL_URL: 'http://realtime',
  AUTH_MODE: 'smtp',
  SMTP_HOST: 'smtp.resend.com',
  PAYSTACK_SECRET_KEY: 'sk_test_' + 'x'.repeat(40),
  R2_ACCOUNT_ID: 'acc',
  R2_PUBLIC_BUCKET: 'public',
};
const quiet = {
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  ...jobOutcome(0, 0),
};
function probes(over: Partial<SystemHealthProbes> = {}): SystemHealthProbes {
  return {
    pingDatabase: async () => undefined,
    overdueLots: async () => 0,
    pingRedis: async () => undefined,
    redisMemoryBytes: async () => 32 * 1024 ** 2,
    workerHeartbeat: async () => NOW - 20_000,
    bidBacklog: async () => ({ pending: 0, lag: 0 }),
    queueCounts: async (ids) => ids.map(() => quiet),
    httpOk: async () => true,
    disk: async () => ({ total: 145 * GB, free: 130 * GB }),
    bidSpeed: () => ({ samples: 0, p50Ms: null, p95Ms: null, maxMs: null }),
    biddingPausedSince: () => null,
    ...over,
  };
}
const read = (p: SystemHealthProbes, env = healthyEnv) =>
  new SystemHealthService(p, env, () => NOW, machine).read();
const check = (h: Awaited<ReturnType<typeof read>>, id: string) =>
  h.checks.find((c) => c.id === id);

describe('System health checks', () => {
  it('is all OK when every service answers', async () => {
    const h = await read(probes());
    expect(systemHealthSchema.parse(h)).toEqual(h);
    expect(h.status).toBe('ok');
    expect(h.checks.every((c) => c.status === 'ok')).toBe(true);
    expect(check(h, 'payments')?.summary).toBe('Test mode');
    expect(check(h, 'email')?.detail).toBe('Resend');
    expect(check(h, 'worker')?.detail).toBe('Last heartbeat 20 seconds ago');
    expect(check(h, 'redis')?.detail).toBe('32 MB memory used');
    expect(h.queues).toHaveLength(SYSTEM_QUEUES.length);
    expect(h.server.diskUsedPercent).toBe(10.3);
    expect(h.server.memoryUsedPercent).toBe(12.5);
    expect(h.server.cpus).toBe(8);
    expect(h.server.cpuBusyPercent).toBe(40);
  });

  it('shows CPU use as unknown when the core times cannot be read', async () => {
    const h = await new SystemHealthService(probes(), healthyEnv, () => NOW, {
      ...machine,
      cpuTimes: () => {
        throw new Error('no /proc/stat');
      },
    }).read();
    expect(h.server.cpuBusyPercent).toBeNull();
    expect(h.server.load).toEqual([0.5, 0.8, 0.96]);
  });

  it('marks a service down when it fails or takes over two seconds', async () => {
    const h = await read(
      probes({
        pingDatabase: async () => {
          throw new Error('refused');
        },
        httpOk: async (url) => !url.startsWith('http://realtime'),
        pingRedis: () => new Promise(() => undefined),
      }),
    );
    expect(h.status).toBe('down');
    expect(check(h, 'database')?.status).toBe('down');
    expect(check(h, 'realtime')?.status).toBe('down');
    expect(check(h, 'redis')?.status).toBe('down');
    expect(check(h, 'search')?.status).toBe('ok');
  }, 10_000);

  it('warns about a late worker and is down after ten minutes', async () => {
    const late = await read(
      probes({ workerHeartbeat: async () => NOW - 5 * 60_000 }),
    );
    expect(check(late, 'worker')).toMatchObject({
      status: 'warning',
      detail: 'Last heartbeat 5 minutes ago',
    });
    const gone = await read(
      probes({ workerHeartbeat: async () => NOW - 11 * 60_000 }),
    );
    expect(check(gone, 'worker')?.status).toBe('down');
    const never = await read(probes({ workerHeartbeat: async () => null }));
    expect(check(never, 'worker')?.summary).toBe('No heartbeat yet');
  });

  it('shows bidding as down while the bid engine has stopped itself', async () => {
    const h = await read(
      probes({ biddingPausedSince: () => new Date(NOW - 5 * 60_000) }),
    );
    expect(h.status).toBe('down');
    expect(check(h, 'bid-saving')).toMatchObject({
      status: 'down',
      summary: 'Bidding paused by the system',
      detail:
        'The bid engine stopped itself 5 minutes ago. It needs a technical review.',
    });
  });

  it('flags bids waiting to be saved and overdue closings', async () => {
    const h = await read(
      probes({
        bidBacklog: async () => ({ pending: 15, lag: 10 }),
        overdueLots: async () => 2,
      }),
    );
    expect(check(h, 'bid-saving')).toMatchObject({
      status: 'warning',
      summary: '25 bids waiting',
    });
    expect(check(h, 'closing')).toMatchObject({
      status: 'warning',
      summary: '2 lots overdue',
    });
    const off = await read(probes(), { ...healthyEnv, BIDS_ENABLED: 'false' });
    expect(check(off, 'bid-saving')?.status).toBe('off');
    expect(check(off, 'closing')?.status).toBe('off');
    expect(off.status).toBe('ok');
  });

  it('warns when bids are slower than 50 ms or the disk is 80% full', async () => {
    const slow = await read(
      probes({
        bidSpeed: () => ({ samples: 40, p50Ms: 12, p95Ms: 61, maxMs: 90 }),
      }),
    );
    expect(slow.status).toBe('warning');
    expect(slow.bids).toMatchObject({
      p95Ms: 61,
      targetMs: 50,
      windowMinutes: 60,
    });
    const full = await read(
      probes({ disk: async () => ({ total: 100, free: 15 }) }),
    );
    expect(full.status).toBe('warning');
    const fuller = await read(
      probes({ disk: async () => ({ total: 100, free: 5 }) }),
    );
    expect(fuller.status).toBe('down');
  });

  it('shows live payments, missing email and local setups plainly', async () => {
    const h = await read(probes(), {
      ...healthyEnv,
      PAYSTACK_SECRET_KEY: 'sk_live_' + 'y'.repeat(40),
      SMTP_HOST: undefined,
      R2_ACCOUNT_ID: undefined,
      LOCAL_IMAGE_DIR: '/tmp/x',
    });
    expect(check(h, 'payments')?.summary).toBe('Live mode');
    expect(check(h, 'email')?.status).toBe('down');
    expect(check(h, 'storage')?.summary).toBe('Local folder');
  });

  it('warns about a job only while its latest run failed', async () => {
    const jobs = (failedAt: number, completedAt: number) =>
      read(
        probes({
          queueCounts: async (ids) =>
            ids.map((_, i) =>
              i
                ? quiet
                : {
                    ...quiet,
                    failed: 100,
                    ...jobOutcome(failedAt, completedAt),
                  },
            ),
        }),
      );
    const recovered = await jobs(NOW - 60_000, NOW - 1000);
    expect(recovered.status).toBe('ok');
    expect(recovered.queues[0]).toMatchObject({
      failed: 100,
      failing: false,
      lastFailedAt: '2026-12-14T09:59:00.000Z',
    });
    const failing = await jobs(NOW - 1000, NOW - 60_000);
    expect(failing.status).toBe('warning');
    expect(failing.queues[0]?.failing).toBe(true);
    expect(failing.queues[1]).toMatchObject({
      failing: false,
      lastFailedAt: null,
    });
  });

  it('never returns a secret', async () => {
    const key = 'sk_live_' + 'S3CRET'.repeat(8);
    const text = JSON.stringify(
      await read(probes(), { ...healthyEnv, PAYSTACK_SECRET_KEY: key }),
    );
    expect(text).not.toContain('S3CRET');
    expect(text).not.toContain('sk_live');
  });

  it('checks at most every ten seconds', async () => {
    let calls = 0;
    let now = NOW;
    const svc = new SystemHealthService(
      probes({
        pingDatabase: async () => {
          calls++;
        },
      }),
      healthyEnv,
      () => now,
      machine,
    );
    await svc.read();
    await svc.read();
    now += 9_000;
    await svc.read();
    expect(calls).toBe(1);
    now += 2_000;
    await svc.read();
    expect(calls).toBe(2);
  });
});

describe('bid speed', () => {
  it('reports typical and slowest times over the last hour only', () => {
    let now = NOW;
    const t = new BidTimings(() => now);
    expect(t.summary()).toEqual({
      samples: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
    });
    for (let i = 1; i <= 100; i++) t.record(i);
    expect(t.summary()).toEqual({
      samples: 100,
      p50Ms: 50,
      p95Ms: 95,
      maxMs: 100,
    });
    t.record(Number.NaN);
    t.record(-1);
    expect(t.summary().samples).toBe(100);
    now += 61 * 60_000;
    t.record(7);
    expect(t.summary()).toEqual({ samples: 1, p50Ms: 7, p95Ms: 7, maxMs: 7 });
  });
});

describe('System health endpoint', () => {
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
      systemHealth: new SystemHealthService(
        probes(),
        healthyEnv,
        () => NOW,
        machine,
      ),
    });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    ledger = new LedgerService(url);
  }, 120_000);
  afterAll(async () => {
    await ledger?.close();
    await app?.close();
  });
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
    return (path: string) =>
      fetch(base + path, {
        headers: { Authorization: `Bearer ${token}`, 'X-Device-Id': device },
      });
  }

  it('opens for admins only by default', async () => {
    const admin = await person('admin');
    const res = await admin('/admin/system-health');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(systemHealthSchema.parse(await res.json()).status).toBe('ok');
    for (const role of ['manager', 'finance', 'support', 'intake', 'warehouse'])
      expect((await (await person(role))('/admin/system-health')).status).toBe(
        403,
      );
    expect((await fetch(base + '/admin/system-health')).status).toBe(401);
  });
});
