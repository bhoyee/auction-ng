'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { readSystemHealth } from '@auction-ng/api-client/system-health';
import type {
  SystemHealth as Health,
  SystemHealthCheckId,
  SystemHealthStatus,
} from '@auction-ng/shared/system-health';
import { Button } from '@auction-ng/ui/web/button';
import {
  StaffHeading,
  StaffMessage,
} from '@auction-ng/ui/web/staff-dashboard-view';
import {
  Clock,
  Cog,
  CreditCard,
  Cpu,
  Database,
  Gauge,
  HardDrive,
  ImageIcon,
  Mail,
  MemoryStick,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  Timer,
} from '@auction-ng/ui/web/icons';

// Engineering › System health (2026-12-14). Refreshes itself every 30 seconds
// without a loading flash; a failed silent refresh keeps the last result and
// says how old it is. Refresh checks again now.
const EVERY_MS = 30_000;

const labels: Record<SystemHealthCheckId, string> = {
  api: 'API',
  database: 'Database',
  redis: 'Redis',
  search: 'Search',
  realtime: 'Live prices',
  worker: 'Background worker',
  'bid-saving': 'Saving bids',
  closing: 'Auction closing',
  email: 'Email',
  payments: 'Payments',
  storage: 'Photo storage',
};
const icons: Record<SystemHealthCheckId, typeof Server> = {
  api: Server,
  database: Database,
  redis: MemoryStick,
  search: Search,
  realtime: Radio,
  worker: Cog,
  'bid-saving': Save,
  closing: Timer,
  email: Mail,
  payments: CreditCard,
  storage: ImageIcon,
};
const statusWords: Record<SystemHealthStatus, string> = {
  ok: 'OK',
  warning: 'Needs attention',
  down: 'Down',
  off: 'Off',
};
const pageWords: Record<SystemHealthStatus, string> = {
  ok: 'All systems working',
  warning: 'Something needs attention',
  down: 'Something is down',
  off: 'All systems working',
};

const lagosTime = (iso: string) =>
  new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso));
const lagosDay = (at: Date) =>
  new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
  }).format(at);
/** "today, 5:27 am" or "29 Nov, 11:18 am". */
const lagosMoment = (iso: string, now: string) => {
  const at = new Date(iso);
  const day = lagosDay(at);
  const time = new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at);
  return `${day === lagosDay(new Date(now)) ? 'today' : day}, ${time}`;
};
const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const duration = (seconds: number) => {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} ${d === 1 ? 'day' : 'days'} ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return m > 0 ? `${m} min` : 'under a minute';
};
const ms = (value: number | null) =>
  value === null
    ? '–'
    : `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;

function Pill({
  status,
  children = statusWords[status],
}: {
  status: SystemHealthStatus;
  children?: string;
}) {
  return (
    <span className={`lv-sh-pill lv-sh-pill--${status}`}>
      <span className="lv-sh-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

function Meter({
  label,
  percent,
  detail,
  icon: Icon,
}: {
  label: string;
  percent: number | null;
  detail: string;
  icon: typeof Server;
}) {
  const level =
    percent === null
      ? 'ok'
      : percent >= 90
        ? 'down'
        : percent >= 80
          ? 'warning'
          : 'ok';
  return (
    <div className="lv-sh-meter">
      <div className="lv-sh-meter-head">
        <Icon size={18} aria-hidden="true" />
        <span>{label}</span>
        <strong>{percent === null ? '–' : `${percent}%`}</strong>
      </div>
      <div
        className="lv-sh-bar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? 0}
      >
        <span
          className={`lv-sh-bar-fill lv-sh-bar-fill--${level}`}
          style={{ width: `${Math.min(100, percent ?? 0)}%` }}
        />
      </div>
      <p>{detail}</p>
    </div>
  );
}

export function SystemHealthPage({
  credentials,
  onUnauthorized,
}: {
  credentials: {
    apiUrl: string;
    accessToken: string;
    deviceId: string;
    online: boolean;
  };
  onUnauthorized: (token: string) => void;
}) {
  const [health, setHealth] = useState<Health>();
  const [failed, setFailed] = useState<'forbidden' | 'error'>();
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);
  const { apiUrl, accessToken, deviceId, online } = credentials;

  const load = useCallback(
    async (manual: boolean) => {
      if (running.current) return;
      running.current = true;
      if (manual) setRefreshing(true);
      try {
        setHealth(await readSystemHealth(apiUrl, { accessToken, deviceId }));
        setFailed(undefined);
      } catch (error) {
        const status =
          typeof error === 'object' && error && 'status' in error
            ? (error as { status: unknown }).status
            : undefined;
        if (status === 401) onUnauthorized(accessToken);
        setFailed(status === 403 ? 'forbidden' : 'error');
      } finally {
        running.current = false;
        if (manual) setRefreshing(false);
      }
    },
    [apiUrl, accessToken, deviceId, onUnauthorized],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine) void load(false);
    }, EVERY_MS);
    const visible = () => {
      if (!document.hidden) void load(false);
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load]);

  const heading = (
    <StaffHeading
      title="System health"
      description="Live status of the services, queues and server behind GiddyDeal."
    >
      <span className="lv-sh-auto">
        <Clock size={16} aria-hidden="true" />
        Updates every 30 seconds
      </span>
      <Button
        variant="secondary"
        onClick={() => void load(true)}
        disabled={refreshing || !online}
        aria-label="Refresh now"
      >
        <RefreshCw
          size={16}
          aria-hidden="true"
          className={refreshing ? 'lv-sh-spin' : undefined}
        />
        {refreshing ? 'Checking…' : 'Refresh'}
      </Button>
    </StaffHeading>
  );

  if (failed === 'forbidden')
    return (
      <>
        {heading}
        <StaffMessage>
          You do not have permission to see system health. Ask an admin to give
          your role “See system health, logs and backups”.
        </StaffMessage>
      </>
    );

  if (!health)
    return (
      <>
        {heading}
        {!online && (
          <StaffMessage tone="warning">
            You are offline. System health will load when you reconnect.
          </StaffMessage>
        )}
        {failed === 'error' ? (
          <StaffMessage>
            System health could not be loaded. Check your connection, then press
            Refresh.
          </StaffMessage>
        ) : (
          <div className="lv-sh-grid" aria-busy="true" aria-label="Loading">
            {Array.from({ length: 8 }, (_, i) => (
              <div className="lv-sh-card lv-sh-skeleton" key={i} />
            ))}
          </div>
        )}
      </>
    );

  const { server, bids } = health;
  // Real CPU use. The load average also counts programs waiting on the disk,
  // so it is shown as detail only, never as the percentage.
  const cpuPercent = server.cpuBusyPercent;
  const slow = bids.p95Ms !== null && bids.p95Ms > bids.targetMs;
  return (
    <>
      {heading}
      <div className="lv-sh" aria-live="polite">
        <div className={`lv-sh-summary lv-sh-summary--${health.status}`}>
          <Pill status={health.status} />
          <strong>{pageWords[health.status]}</strong>
          <span>
            Last checked {lagosTime(health.checkedAt)}
            {failed === 'error' &&
              ' · the latest refresh failed, showing these results'}
            {!online && ' · you are offline'}
          </span>
        </div>

        <section aria-labelledby="sh-services">
          <h2 id="sh-services">Services</h2>
          <div className="lv-sh-grid">
            {health.checks.map((c) => {
              const Icon = icons[c.id];
              return (
                <article
                  className={`lv-sh-card lv-sh-card--${c.status}`}
                  key={c.id}
                >
                  <div className="lv-sh-card-head">
                    <span className="lv-sh-icon">
                      <Icon size={20} aria-hidden="true" />
                    </span>
                    <h3>{labels[c.id]}</h3>
                    <Pill status={c.status} />
                  </div>
                  <p className="lv-sh-card-summary">{c.summary}</p>
                  {(c.detail ||
                    (c.latencyMs !== undefined && c.latencyMs !== null)) && (
                    <p className="lv-sh-card-detail">
                      {c.detail}
                      {c.detail && c.latencyMs != null && ' · '}
                      {c.latencyMs != null && `Answered in ${c.latencyMs} ms`}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        </section>

        <div className="lv-sh-two">
          <section className="lv-sh-panel" aria-labelledby="sh-bids">
            <div className="lv-sh-panel-head">
              <h2 id="sh-bids">
                <Gauge size={18} aria-hidden="true" /> Bid speed
              </h2>
              <Pill
                status={bids.samples === 0 ? 'off' : slow ? 'warning' : 'ok'}
              />
            </div>
            {bids.samples === 0 ? (
              <p className="lv-sh-muted">
                No bids in the last {bids.windowMinutes} minutes. Times appear
                after the next bid.
              </p>
            ) : (
              <>
                <dl className="lv-sh-stats">
                  <div>
                    <dt>Typical</dt>
                    <dd>{ms(bids.p50Ms)}</dd>
                  </div>
                  <div>
                    <dt>Slowest 5%</dt>
                    <dd className={slow ? 'lv-sh-bad' : undefined}>
                      {ms(bids.p95Ms)}
                    </dd>
                  </div>
                  <div>
                    <dt>Slowest</dt>
                    <dd>{ms(bids.maxMs)}</dd>
                  </div>
                  <div>
                    <dt>Bids timed</dt>
                    <dd>{bids.samples.toLocaleString('en-NG')}</dd>
                  </div>
                </dl>
                <p className="lv-sh-muted">
                  Target: slowest 5% under {bids.targetMs} ms. Last{' '}
                  {bids.windowMinutes} minutes, since the API last started.
                </p>
              </>
            )}
          </section>

          <section className="lv-sh-panel" aria-labelledby="sh-server">
            <div className="lv-sh-panel-head">
              <h2 id="sh-server">
                <Server size={18} aria-hidden="true" /> Server
              </h2>
              <span className="lv-sh-muted">
                Up {duration(server.uptimeSeconds)} · API up{' '}
                {duration(server.apiUptimeSeconds)}
              </span>
            </div>
            <Meter
              label="Disk"
              icon={HardDrive}
              percent={server.diskUsedPercent}
              detail={
                server.diskFreeBytes !== null && server.diskTotalBytes !== null
                  ? `${gigabytes(server.diskFreeBytes)} free of ${gigabytes(server.diskTotalBytes)}`
                  : 'Could not read the disk.'
              }
            />
            <Meter
              label="Memory"
              icon={MemoryStick}
              percent={server.memoryUsedPercent}
              detail={`${gigabytes(server.memoryTotalBytes)} in total`}
            />
            <Meter
              label="CPU"
              icon={Cpu}
              percent={cpuPercent}
              detail={`${server.cpus} cores. Load ${server.load.join(', ')} (1, 5 and 15 minutes) also counts disk waits.`}
            />
          </section>
        </div>

        <section className="lv-sh-panel" aria-labelledby="sh-queues">
          <div className="lv-sh-panel-head">
            <h2 id="sh-queues">Background jobs</h2>
            <span className="lv-sh-muted">
              Status shows how each job’s latest run went.
            </span>
          </div>
          {health.queues.length === 0 ? (
            <p className="lv-sh-muted">
              Job queues could not be read. Check Redis above.
            </p>
          ) : (
            <div className="lv-sh-table-wrap">
              <table className="lv-sh-table">
                <thead>
                  <tr>
                    <th scope="col">Queue</th>
                    <th scope="col" className="lv-sh-job">
                      Status
                    </th>
                    <th scope="col">Waiting</th>
                    <th scope="col" className="lv-sh-sched">
                      Running
                    </th>
                    <th scope="col" className="lv-sh-sched">
                      Scheduled
                    </th>
                    <th scope="col">Past failures</th>
                  </tr>
                </thead>
                <tbody>
                  {health.queues.map((q) => (
                    <tr key={q.id}>
                      <th scope="row">{q.label}</th>
                      <td className="lv-sh-job">
                        <Pill status={q.failing ? 'warning' : 'ok'}>
                          {q.failing ? 'Failing' : 'Working'}
                        </Pill>
                        {q.lastFailedAt && (
                          <small>
                            Last failed{' '}
                            {lagosMoment(q.lastFailedAt, health.checkedAt)}
                          </small>
                        )}
                      </td>
                      <td>{q.waiting}</td>
                      <td className="lv-sh-sched">{q.active}</td>
                      <td className="lv-sh-sched">{q.delayed}</td>
                      <td>{q.failed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="lv-sh-muted">
                Past failures are kept for review, so the number stays after a
                job recovers. Each job keeps only its newest ones.
              </p>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
