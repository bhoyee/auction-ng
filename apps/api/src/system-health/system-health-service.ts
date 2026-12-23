import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { createClient } from 'redis';
import {
  BID_STREAM_GROUP,
  BID_STREAM_NAMESPACE,
  overallSystemStatus,
  systemHealthSchema,
  WORKER_HEARTBEAT_KEY,
  type SystemHealth,
  type SystemHealthCheck,
  type SystemHealthQueue,
  type SystemHealthStatus,
} from '@auction-ng/shared';
import {
  BID_TIMING_WINDOW_MINUTES,
  bidTimings,
  type BidTimingSummary,
} from '../bids/bid-timings';

// Engineering › System health (2026-12-14). Read-only: every probe has a
// two-second limit so one slow service cannot hang the page, and the result is
// cached for ten seconds so many open tabs cost one check. Nothing secret
// (keys, passwords, connection strings) is ever returned.

export const BID_TARGET_MS = 50;
const PROBE_MS = 2000;
const CACHE_MS = 10_000;
// CPU use is measured over this window. The load average also counts programs
// waiting on the disk (Redis syncs every write), so it is not a CPU reading.
const CPU_SAMPLE_MS = 500;

/** Busy and idle time of all cores since boot, from /proc/stat (host-wide). */
export function totalCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Queues the worker runs, with the names staff see. */
export const SYSTEM_QUEUES: readonly { id: string; label: string }[] = [
  { id: 'auction-ng-bid-persistence', label: 'Saving bids' },
  { id: 'giddydeal-email', label: 'Emails' },
  { id: 'giddydeal-email-groups', label: 'Group emails' },
  { id: 'auction-ng-withdrawals', label: 'Withdrawals' },
  { id: 'giddydeal-ledger', label: 'Ledger checks' },
  { id: 'giddydeal-risk', label: 'Fraud and risk' },
  { id: 'giddydeal-report-exports', label: 'Report exports' },
  { id: 'giddydeal-report-schedules', label: 'Scheduled reports' },
  { id: 'giddydeal-batches', label: 'Inventory batches' },
  { id: 'giddydeal-buyer-stats', label: 'Buyer stats' },
  { id: 'lotvanta-overview', label: 'Overview figures' },
  { id: 'lotvanta-live-monitor', label: 'Live monitor' },
  { id: 'lotvanta-pickup-storage', label: 'Pickup storage' },
  { id: 'giddydeal-disk-check', label: 'Disk check' },
  { id: 'giddydeal-heartbeat', label: 'Heartbeat' },
  { id: 'auction-ng-skeleton', label: 'Payment reconciliation' },
];

type QueueCounts = Omit<SystemHealthQueue, 'id' | 'label'>;
export type SystemHealthProbes = {
  pingDatabase(): Promise<void>;
  /** Open or closing lots whose end time passed more than two minutes ago. */
  overdueLots(): Promise<number>;
  pingRedis(): Promise<void>;
  redisMemoryBytes(): Promise<number | null>;
  /** Milliseconds since epoch, or null when the worker never wrote one. */
  workerHeartbeat(): Promise<number | null>;
  /** Accepted bids not yet saved (null: no bids stream yet). */
  bidBacklog(): Promise<{ pending: number; lag: number } | null>;
  queueCounts(ids: readonly string[]): Promise<QueueCounts[]>;
  /** True when the URL answers 2xx. */
  httpOk(url: string): Promise<boolean>;
  disk(): Promise<{ total: number; free: number } | null>;
  bidSpeed(): BidTimingSummary;
  /** When the bid engine stopped itself, or null while it runs. */
  biddingPausedSince(): Date | null;
};

export type SystemHealthEnv = Partial<
  Record<
    | 'BIDS_ENABLED'
    | 'MEILISEARCH_URL'
    | 'REALTIME_INTERNAL_URL'
    | 'AUTH_MODE'
    | 'SMTP_HOST'
    | 'PAYSTACK_SECRET_KEY'
    | 'R2_ACCOUNT_ID'
    | 'R2_PUBLIC_BUCKET'
    | 'LOCAL_IMAGE_DIR',
    string
  >
>;

const limit = <T>(work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), PROBE_MS).unref(),
    ),
  ]);
async function timed(work: () => Promise<unknown>) {
  const started = performance.now();
  try {
    await limit(work());
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: null };
  }
}
async function value<T>(work: () => Promise<T>) {
  try {
    return { ok: true as const, value: await limit(work()) };
  } catch {
    return { ok: false as const };
  }
}
const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes ago`;
  return `${Math.round(m / 60)} hours ago`;
};
const megabytes = (bytes: number) => `${Math.round(bytes / 1024 ** 2)} MB`;

export class SystemHealthService {
  private cached: { at: number; result: Promise<SystemHealth> } | undefined;
  constructor(
    private readonly probes: SystemHealthProbes,
    private readonly env: SystemHealthEnv = process.env,
    private readonly now: () => number = Date.now,
    private readonly machine = {
      totalmem: os.totalmem,
      freemem: os.freemem,
      loadavg: os.loadavg,
      cpus: () => os.availableParallelism(),
      uptime: os.uptime,
      processUptime: process.uptime,
      cpuTimes: totalCpuTimes,
      wait: (ms: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, ms)),
    },
  ) {}

  read(): Promise<SystemHealth> {
    const at = this.now();
    if (this.cached && at - this.cached.at < CACHE_MS)
      return this.cached.result;
    const result = this.check();
    this.cached = { at, result };
    // A failed check must not stay cached.
    result.catch(() => {
      if (this.cached?.result === result) this.cached = undefined;
    });
    return result;
  }

  private async check(): Promise<SystemHealth> {
    const p = this.probes;
    const bidsOn = this.env.BIDS_ENABLED === 'true';
    const [database, overdue, redis, memory, beat, backlog, queues, search] =
      await Promise.all([
        timed(() => p.pingDatabase()),
        value(() => p.overdueLots()),
        timed(() => p.pingRedis()),
        value(() => p.redisMemoryBytes()),
        value(() => p.workerHeartbeat()),
        value(() => p.bidBacklog()),
        value(() => p.queueCounts(SYSTEM_QUEUES.map((q) => q.id))),
        this.env.MEILISEARCH_URL
          ? timed(() => this.ok(this.env.MEILISEARCH_URL + '/health'))
          : Promise.resolve(null),
      ]);
    const realtimeUrl =
      this.env.REALTIME_INTERNAL_URL || 'http://localhost:4001';
    const [realtime, disk, cpuBusy] = await Promise.all([
      timed(() => this.ok(realtimeUrl + '/health')),
      value(() => p.disk()),
      this.cpuBusyPercent(),
    ]);
    const now = this.now();
    const checks: SystemHealthCheck[] = [
      {
        id: 'api',
        status: 'ok',
        summary: 'Running',
        detail: `Up for ${ago(this.machine.processUptime() * 1000).replace(' ago', '')}`,
      },
      database.ok
        ? {
            id: 'database',
            status:
              database.ms !== null && database.ms > 200 ? 'warning' : 'ok',
            summary:
              database.ms !== null && database.ms > 200 ? 'Slow' : 'Connected',
            latencyMs: database.ms,
          }
        : { id: 'database', status: 'down', summary: 'Not responding' },
      redis.ok
        ? {
            id: 'redis',
            status: redis.ms !== null && redis.ms > 100 ? 'warning' : 'ok',
            summary: redis.ms !== null && redis.ms > 100 ? 'Slow' : 'Connected',
            latencyMs: redis.ms,
            ...(memory.ok && memory.value !== null
              ? { detail: `${megabytes(memory.value)} memory used` }
              : {}),
          }
        : {
            id: 'redis',
            status: 'down',
            summary: 'Not responding',
            detail: 'Bidding and background jobs need Redis.',
          },
      search === null
        ? { id: 'search', status: 'off', summary: 'Not set up' }
        : search.ok
          ? {
              id: 'search',
              status: 'ok',
              summary: 'Healthy',
              latencyMs: search.ms,
            }
          : {
              id: 'search',
              status: 'down',
              summary: 'Not responding',
              detail: 'Buyers cannot search deals.',
            },
      realtime.ok
        ? {
            id: 'realtime',
            status: 'ok',
            summary: 'Healthy',
            latencyMs: realtime.ms,
          }
        : {
            id: 'realtime',
            status: 'down',
            summary: 'Not responding',
            detail: 'Live prices will not update for buyers.',
          },
      this.worker(beat, now),
      this.bidSaving(bidsOn, backlog, p.biddingPausedSince(), now),
      this.closing(bidsOn, overdue),
      this.email(),
      this.payments(),
      this.storage(),
    ];
    const speed = p.bidSpeed();
    const server = this.server(disk.ok ? disk.value : null, cpuBusy);
    const statuses: SystemHealthStatus[] = checks.map((c) => c.status);
    if (speed.p95Ms !== null && speed.p95Ms > BID_TARGET_MS)
      statuses.push('warning');
    if (server.diskUsedPercent !== null)
      statuses.push(
        server.diskUsedPercent >= 90
          ? 'down'
          : server.diskUsedPercent >= 80
            ? 'warning'
            : 'ok',
      );
    if (server.memoryUsedPercent >= 90) statuses.push('warning');
    if (queues.ok && queues.value.some((q) => q.failing))
      statuses.push('warning');
    return systemHealthSchema.parse({
      status: overallSystemStatus(statuses),
      checkedAt: new Date(now).toISOString(),
      checks,
      queues: queues.ok
        ? SYSTEM_QUEUES.map((q, i) => ({
            ...q,
            ...(queues.value[i] ?? {
              waiting: 0,
              active: 0,
              delayed: 0,
              failed: 0,
              failing: false,
              lastFailedAt: null,
            }),
          }))
        : [],
      bids: {
        ...speed,
        targetMs: BID_TARGET_MS,
        windowMinutes: BID_TIMING_WINDOW_MINUTES,
      },
      server,
    });
  }

  private async ok(url: string) {
    if (!(await this.probes.httpOk(url))) throw new Error('unhealthy');
  }

  private worker(
    beat: { ok: true; value: number | null } | { ok: false },
    now: number,
  ): SystemHealthCheck {
    if (!beat.ok)
      return { id: 'worker', status: 'down', summary: 'Cannot check' };
    if (beat.value === null)
      return {
        id: 'worker',
        status: 'down',
        summary: 'No heartbeat yet',
        detail: 'Auctions will not close if the worker is stopped.',
      };
    const age = now - beat.value;
    const status =
      age <= 3 * 60_000 ? 'ok' : age <= 10 * 60_000 ? 'warning' : 'down';
    return {
      id: 'worker',
      status,
      summary: status === 'ok' ? 'Running' : 'Heartbeat late',
      detail: `Last heartbeat ${ago(age)}`,
    };
  }

  private bidSaving(
    on: boolean,
    backlog:
      | { ok: true; value: { pending: number; lag: number } | null }
      | { ok: false },
    pausedSince: Date | null,
    now: number,
  ): SystemHealthCheck {
    if (!on)
      return { id: 'bid-saving', status: 'off', summary: 'Bidding is off' };
    if (pausedSince)
      return {
        id: 'bid-saving',
        status: 'down',
        summary: 'Bidding paused by the system',
        detail: `The bid engine stopped itself ${ago(now - pausedSince.getTime())}. It needs a technical review.`,
      };
    if (!backlog.ok)
      return { id: 'bid-saving', status: 'down', summary: 'Cannot check' };
    const waiting = backlog.value
      ? backlog.value.pending + backlog.value.lag
      : 0;
    return {
      id: 'bid-saving',
      status: waiting > 200 ? 'down' : waiting > 20 ? 'warning' : 'ok',
      summary: waiting === 0 ? 'Up to date' : `${waiting} bids waiting`,
      detail: 'Accepted bids waiting to be saved to the database.',
    };
  }

  private closing(
    on: boolean,
    overdue: { ok: true; value: number } | { ok: false },
  ): SystemHealthCheck {
    if (!overdue.ok)
      return { id: 'closing', status: 'down', summary: 'Cannot check' };
    if (!on && overdue.value === 0)
      return { id: 'closing', status: 'off', summary: 'Bidding is off' };
    return overdue.value === 0
      ? { id: 'closing', status: 'ok', summary: 'On time' }
      : {
          id: 'closing',
          status: overdue.value > 5 ? 'down' : 'warning',
          summary: `${overdue.value} ${overdue.value === 1 ? 'lot' : 'lots'} overdue`,
          detail: 'Past their end time by 2 minutes or more but not closed.',
        };
  }

  private email(): SystemHealthCheck {
    if (this.env.AUTH_MODE === 'local')
      return {
        id: 'email',
        status: 'ok',
        summary: 'Local test inbox',
        detail: 'Mailpit, for development only.',
      };
    const host = this.env.SMTP_HOST;
    if (!host)
      return {
        id: 'email',
        status: 'down',
        summary: 'Not configured',
        detail: 'Sign-in codes and receipts cannot be sent.',
      };
    const provider = /resend/i.test(host)
      ? 'Resend'
      : /brevo|sendinblue/i.test(host)
        ? 'Brevo'
        : 'SMTP';
    return {
      id: 'email',
      status: 'ok',
      summary: 'Configured',
      detail: provider,
    };
  }

  private payments(): SystemHealthCheck {
    const key = this.env.PAYSTACK_SECRET_KEY ?? '';
    if (key.startsWith('sk_live_'))
      return {
        id: 'payments',
        status: 'ok',
        summary: 'Live mode',
        detail: 'Paystack',
      };
    if (key.startsWith('sk_test_'))
      return {
        id: 'payments',
        status: 'ok',
        summary: 'Test mode',
        detail: 'Paystack',
      };
    return {
      id: 'payments',
      status: 'warning',
      summary: 'Not configured',
      detail: 'Top-ups and card payments are unavailable.',
    };
  }

  private storage(): SystemHealthCheck {
    if (this.env.R2_ACCOUNT_ID && this.env.R2_PUBLIC_BUCKET)
      return {
        id: 'storage',
        status: 'ok',
        summary: 'Configured',
        detail: 'Cloudflare R2',
      };
    if (this.env.LOCAL_IMAGE_DIR)
      return {
        id: 'storage',
        status: 'ok',
        summary: 'Local folder',
        detail: 'For development only.',
      };
    return {
      id: 'storage',
      status: 'warning',
      summary: 'Not configured',
      detail: 'Photo uploads are unavailable.',
    };
  }

  /** Share of all cores busy over a short window, or null if unreadable. */
  private async cpuBusyPercent(): Promise<number | null> {
    try {
      const a = this.machine.cpuTimes();
      await this.machine.wait(CPU_SAMPLE_MS);
      const b = this.machine.cpuTimes();
      const total = b.total - a.total;
      if (!(total > 0)) return null;
      const busy = 1 - (b.idle - a.idle) / total;
      return Math.min(100, Math.max(0, Math.round(busy * 100)));
    } catch {
      return null;
    }
  }

  private server(
    disk: { total: number; free: number } | null,
    cpuBusyPercent: number | null,
  ) {
    const total = this.machine.totalmem();
    const free = this.machine.freemem();
    const load = this.machine.loadavg();
    const round2 = (n: number) => Math.round(n * 100) / 100;
    return {
      diskUsedPercent:
        disk && disk.total > 0
          ? Math.round(((disk.total - disk.free) / disk.total) * 1000) / 10
          : null,
      diskFreeBytes: disk ? disk.free : null,
      diskTotalBytes: disk ? disk.total : null,
      memoryUsedPercent:
        total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : 0,
      memoryTotalBytes: total,
      load: [
        round2(load[0] ?? 0),
        round2(load[1] ?? 0),
        round2(load[2] ?? 0),
      ] as [number, number, number],
      cpus: Math.max(1, this.machine.cpus()),
      cpuBusyPercent,
      uptimeSeconds: Math.round(this.machine.uptime()),
      apiUptimeSeconds: Math.round(this.machine.processUptime()),
    };
  }
}

type Db = {
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  lot: {
    count(args: {
      where: {
        status: { in: string[] };
        endAt: { lt: Date };
        deletedAt: null;
      };
    }): Promise<number>;
  };
};

/** Real probes for the running API. Its own small Redis connection, read-only. */
export function liveSystemHealthProbes(
  db: Db,
  biddingPausedSince: () => Date | null = () => null,
): SystemHealthProbes {
  const redis = createClient({
    url: process.env.REDIS_URL,
    disableOfflineQueue: true,
    commandOptions: { timeout: PROBE_MS },
    socket: {
      connectTimeout: PROBE_MS,
      reconnectStrategy: (retries) => Math.min(retries * 500, 5000),
    },
  });
  redis.on('error', () => undefined);
  let connecting: Promise<unknown> | undefined;
  // Checks run at the same time: all of them wait for one connection.
  const client = async () => {
    if (connecting) await connecting;
    else if (!redis.isOpen) {
      connecting = redis.connect().finally(() => {
        connecting = undefined;
      });
      await connecting;
    }
    return redis;
  };
  const stream = `${process.env.BID_NAMESPACE || BID_STREAM_NAMESPACE}accepted`;
  return {
    biddingPausedSince,
    async pingDatabase() {
      await db.$queryRaw`SELECT 1`;
    },
    overdueLots: () =>
      db.lot.count({
        where: {
          status: { in: ['open', 'closing'] },
          endAt: { lt: new Date(Date.now() - 2 * 60_000) },
          deletedAt: null,
        },
      }),
    async pingRedis() {
      await (await client()).ping();
    },
    async redisMemoryBytes() {
      const info = await (await client()).info('memory');
      const match = /used_memory:(\d+)/.exec(info);
      return match ? Number(match[1]) : null;
    },
    async workerHeartbeat() {
      const raw = await (await client()).get(WORKER_HEARTBEAT_KEY);
      const at = Number(raw);
      return raw && Number.isFinite(at) ? at : null;
    },
    async bidBacklog() {
      const r = await client();
      if (!(await r.exists(stream))) return null;
      const groups = (await r.sendCommand([
        'XINFO',
        'GROUPS',
        stream,
      ])) as unknown;
      if (!Array.isArray(groups)) return null;
      for (const g of groups) {
        if (!Array.isArray(g)) continue;
        const fields = new Map<string, unknown>();
        for (let i = 0; i + 1 < g.length; i += 2)
          fields.set(String(g[i]), g[i + 1]);
        if (fields.get('name') !== BID_STREAM_GROUP) continue;
        const n = (v: unknown) => {
          const x = Number(v);
          return Number.isSafeInteger(x) && x > 0 ? x : 0;
        };
        return { pending: n(fields.get('pending')), lag: n(fields.get('lag')) };
      }
      // No consumer group yet: nothing has been read, so all are waiting.
      return { pending: 0, lag: n0(await r.xLen(stream)) };
    },
    async queueCounts(ids) {
      const r = await client();
      const multi = r.multi();
      for (const id of ids) {
        const k = `bull:${id}:`;
        multi.lLen(k + 'wait');
        multi.zCard(k + 'prioritized');
        multi.lLen(k + 'active');
        multi.zCard(k + 'delayed');
        multi.zCard(k + 'failed');
        // Both sets are scored by the time each run finished.
        multi.zRangeWithScores(k + 'failed', -1, -1);
        multi.zRangeWithScores(k + 'completed', -1, -1);
      }
      const out: unknown[] = await multi.exec();
      return ids.map((_, i) => {
        const o = i * 7;
        return {
          waiting: n0(out[o]) + n0(out[o + 1]),
          active: n0(out[o + 2]),
          delayed: n0(out[o + 3]),
          failed: n0(out[o + 4]),
          ...jobOutcome(lastRun(out[o + 5]), lastRun(out[o + 6])),
        };
      });
    },
    async httpOk(url) {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(PROBE_MS),
      });
      return response.ok;
    },
    async disk() {
      const s = await statfs('/');
      return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    },
    bidSpeed: () => bidTimings.summary(),
  };
}
const lastRun = (v: unknown) => {
  const row: unknown = Array.isArray(v) ? v[0] : undefined;
  return row && typeof row === 'object' && 'score' in row ? n0(row.score) : 0;
};
/** Old failures stay listed, so only the latest run says if a job works. */
export const jobOutcome = (failedAt: number, completedAt: number) => ({
  failing: failedAt > completedAt,
  lastFailedAt: failedAt ? new Date(failedAt).toISOString() : null,
});
const n0 = (v: unknown) => {
  const x = Number(v);
  return Number.isSafeInteger(x) && x > 0 ? x : 0;
};
