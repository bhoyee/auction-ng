'use client';
import { useEffect, useState } from 'react';
import { readSystemLogs } from '@auction-ng/api-client/engineering-records';
import {
  systemLogKeepDays,
  type SystemLogEntry,
  type SystemLogLevel,
  type SystemLogPeriod,
  type SystemLogService,
} from '@auction-ng/shared/engineering-records';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { StaffMessage } from '@auction-ng/ui/web/staff-dashboard-view';
import {
  EngineeringFreshness,
  EngineeringHeading,
  EngineeringScroll,
  EngineeringPill,
  EngineeringWaiting,
  lagosMoment,
  useSilentList,
  type EngineeringCredentials,
} from './engineering-shared';

// Engineering › System logs (2026-12-15): warnings and errors only, prepared
// on the server with personal data masked. View only.
const services: Record<SystemLogService, string> = {
  api: 'API',
  worker: 'Background worker',
  realtime: 'Live prices',
  web: 'Website',
  admin: 'Staff site',
  postgres: 'Database',
  redis: 'Redis',
  meilisearch: 'Search',
  caddy: 'Web server',
};
const periods: [SystemLogPeriod, string][] = [
  ['1', 'Last hour'],
  ['24', 'Last 24 hours'],
  ['168', 'Last 7 days'],
  ['720', `Last ${systemLogKeepDays} days`],
];

function Message({ entry }: { entry: SystemLogEntry }) {
  const [first = '', ...rest] = entry.message.split('\n');
  if (!rest.length && first.length <= 160)
    return <p className="lv-eng-message">{first}</p>;
  return (
    <details className="lv-eng-message">
      <summary>
        {first.length > 160 ? first.slice(0, 160) + '…' : first}
      </summary>
      <pre>{entry.message}</pre>
    </details>
  );
}

export function SystemLogsPage({
  credentials,
  onUnauthorized,
}: {
  credentials: EngineeringCredentials;
  onUnauthorized: (token: string) => void;
}) {
  const { apiUrl, accessToken, deviceId, online } = credentials;
  const [service, setService] = useState<SystemLogService | ''>('');
  const [level, setLevel] = useState<SystemLogLevel | ''>('');
  const [period, setPeriod] = useState<SystemLogPeriod>('24');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 400);
    return () => clearTimeout(timer);
  }, [typed]);
  const list = useSilentList({
    read: (cursor) =>
      readSystemLogs(
        apiUrl,
        { accessToken, deviceId },
        {
          service: service || undefined,
          level: level || undefined,
          period,
          search: search || undefined,
          cursor,
        },
      ),
    filters: JSON.stringify([service, level, period, search]),
    everyMs: 30_000,
    credentials,
    onUnauthorized,
  });
  const { data } = list;
  const filtered = !!(service || level || search);
  return (
    <>
      <EngineeringHeading
        title="System logs"
        description={`Warnings and errors from every service, kept for ${systemLogKeepDays} days.`}
        every="30 seconds"
        list={list}
        online={online}
      />
      <div className="lv-sh">
        {list.failed !== 'forbidden' && data?.state !== 'not-set-up' && (
          <div className="lv-eng-filters">
            <Select
              label="Service"
              value={service}
              onChange={(e) =>
                setService(e.target.value as SystemLogService | '')
              }
            >
              <option value="">All services</option>
              {Object.entries(services).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
            <Select
              label="Level"
              value={level}
              onChange={(e) => setLevel(e.target.value as SystemLogLevel | '')}
            >
              <option value="">Errors and warnings</option>
              <option value="error">Errors only</option>
              <option value="warning">Warnings only</option>
            </Select>
            <Select
              label="Time"
              value={period}
              onChange={(e) => setPeriod(e.target.value as SystemLogPeriod)}
            >
              {periods.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
            <Input
              type="search"
              label="Search messages"
              placeholder="For example, timeout"
              maxLength={100}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
        )}
        {!data ? (
          <EngineeringWaiting
            name="system logs"
            failed={list.failed}
            online={online}
          />
        ) : data.state === 'not-set-up' ? (
          <EmptyState title="Log collection is not set up here">
            This server has not sent any log summaries yet. They appear within a
            minute of the collector being installed.
          </EmptyState>
        ) : (
          <>
            {data.state === 'stale' && data.collectedAt && (
              <StaffMessage tone="warning">
                The server last sent logs on {lagosMoment(data.collectedAt)}.
                Anything newer is missing here until it reports again.
              </StaffMessage>
            )}
            {data.state === 'ok' && !data.complete && (
              <StaffMessage tone="warning">
                Some logs could not be read on the last check, so this list may
                be missing entries. It tries again every minute.
              </StaffMessage>
            )}
            <section className="lv-sh-panel" aria-label="Log messages">
              <EngineeringFreshness
                collectedAt={data.collectedAt}
                failed={list.failed}
                online={online}
              />
              {data.items.length ? (
                <EngineeringScroll
                  list={list}
                  label="Warnings and errors"
                  end={`That is everything. Entries are deleted after ${systemLogKeepDays} days.`}
                >
                  <table className="lv-eng-table">
                    <caption className="sr-only">
                      Warnings and errors, newest first
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Last seen</th>
                        <th scope="col">Service</th>
                        <th scope="col">Level</th>
                        <th scope="col">Message</th>
                        <th scope="col">Times that day</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((entry) => (
                        <tr key={entry.id}>
                          <td data-label="Last seen">
                            {lagosMoment(entry.lastAt)}
                          </td>
                          <td data-label="Service">
                            {services[entry.service]}
                          </td>
                          <td data-label="Level">
                            <EngineeringPill
                              tone={
                                entry.level === 'error' ? 'down' : 'warning'
                              }
                            >
                              {entry.level === 'error' ? 'Error' : 'Warning'}
                            </EngineeringPill>
                          </td>
                          <td className="lv-eng-wide">
                            <Message entry={entry} />
                            {entry.slowestMs !== undefined && (
                              <small>
                                Slowest{' '}
                                {entry.slowestMs >= 1000
                                  ? `${(entry.slowestMs / 1000).toFixed(1)} seconds`
                                  : `${entry.slowestMs} ms`}
                              </small>
                            )}
                          </td>
                          <td data-label="Times that day">
                            {entry.count.toLocaleString('en-NG')}
                            {entry.count > 1 && (
                              <small>since {lagosMoment(entry.firstAt)}</small>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </EngineeringScroll>
              ) : (
                <EmptyState
                  title={
                    filtered
                      ? 'No messages match these filters'
                      : 'No warnings or errors'
                  }
                >
                  {filtered
                    ? 'Try a longer time, another service or fewer words.'
                    : 'Nothing was recorded in this period. Choose a longer time to look further back.'}
                </EmptyState>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
