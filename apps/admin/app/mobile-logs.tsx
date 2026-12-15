'use client';
import { useEffect, useState } from 'react';
import {
  readMobileLog,
  readMobileLogs,
} from '@auction-ng/api-client/engineering-records';
import type {
  MobileLogDetail,
  MobileLogEntry,
  MobileLogPeriod,
  MobileLogStatus,
} from '@auction-ng/shared/mobile-logs';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { ExternalLink } from '@auction-ng/ui/web/icons';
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

// Engineering › Mobile logs (2026-12-15): what installed apps report to
// Sentry. View only, and never who the person was.
const periods: [MobileLogPeriod, string][] = [
  ['24h', 'Last 24 hours'],
  ['14d', 'Last 14 days'],
  ['30d', 'Last 30 days'],
];

function Kind({ entry }: { entry: MobileLogEntry }) {
  return (
    <EngineeringPill tone={entry.crash ? 'down' : 'warning'}>
      {entry.crash ? 'Crash' : 'Error'}
    </EngineeringPill>
  );
}

function Details({
  entry,
  credentials,
  onClose,
  onUnauthorized,
}: {
  entry: MobileLogEntry;
  credentials: EngineeringCredentials;
  onClose: () => void;
  onUnauthorized: (token: string) => void;
}) {
  const { apiUrl, accessToken, deviceId } = credentials;
  const [detail, setDetail] = useState<MobileLogDetail>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    readMobileLog(apiUrl, { accessToken, deviceId }, entry.id)
      .then((value) => active && setDetail(value))
      .catch((error: unknown) => {
        if (!active) return;
        if (
          typeof error === 'object' &&
          error &&
          'status' in error &&
          error.status === 401
        )
          onUnauthorized(accessToken);
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [apiUrl, accessToken, deviceId, entry.id, attempt, onUnauthorized]);
  const latest = detail?.latest;
  return (
    <Dialog open onClose={onClose} title="App error" presentation="drawer">
      <div className="lv-eng-detail">
        <div>
          <Kind entry={entry} />
          <p className="lv-eng-message">
            <strong>{entry.title}</strong>
          </p>
          {entry.place && <p className="lv-sh-muted">{entry.place}</p>}
        </div>
        <dl>
          <div>
            <dt>Last seen</dt>
            <dd>{lagosMoment(entry.lastAt)}</dd>
          </div>
          <div>
            <dt>First seen</dt>
            <dd>{lagosMoment(entry.firstAt)}</dd>
          </div>
          {detail && (
            <>
              <div>
                <dt>App version</dt>
                <dd>{latest?.appVersion ?? 'Not recorded'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{latest?.phone ?? 'Not recorded'}</dd>
              </div>
              <div>
                <dt>System</dt>
                <dd>{latest?.system ?? 'Not recorded'}</dd>
              </div>
            </>
          )}
        </dl>
        {!detail && !failed && (
          <div className="lv-eng-loading" aria-busy="true" aria-label="Loading">
            <div className="lv-sh-skeleton" />
            <div className="lv-sh-skeleton" />
          </div>
        )}
        {!detail && failed && (
          <StaffMessage>
            The details could not be loaded.{' '}
            <Button
              variant="secondary"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try again
            </Button>
          </StaffMessage>
        )}
        {detail && (
          <section aria-labelledby="mobile-steps">
            <h3 id="mobile-steps">Where it failed</h3>
            {latest?.steps.length ? (
              <ol className="lv-eng-steps">
                {latest.steps.map((step, i) => (
                  <li key={i} className={step.ours ? 'lv-eng-ours' : undefined}>
                    <span>{step.where}</span>
                    <small>
                      {step.file}
                      {step.line !== null && `:${step.line}`}
                    </small>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="lv-sh-muted">This report has no code location.</p>
            )}
          </section>
        )}
        {detail?.link && (
          <a
            className="lv-eng-link"
            href={detail.link}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Sentry <ExternalLink size={16} aria-hidden="true" />
          </a>
        )}
      </div>
    </Dialog>
  );
}

export function MobileLogsPage({
  credentials,
  onUnauthorized,
}: {
  credentials: EngineeringCredentials;
  onUnauthorized: (token: string) => void;
}) {
  const { apiUrl, accessToken, deviceId, online } = credentials;
  const [status, setStatus] = useState<MobileLogStatus>('unresolved');
  const [period, setPeriod] = useState<MobileLogPeriod>('14d');
  const [open, setOpen] = useState<MobileLogEntry>();
  const list = useSilentList({
    read: (cursor) =>
      readMobileLogs(
        apiUrl,
        { accessToken, deviceId },
        { status, period, cursor },
      ),
    filters: JSON.stringify([status, period]),
    everyMs: 60_000,
    credentials,
    onUnauthorized,
  });
  const { data } = list;
  return (
    <>
      <EngineeringHeading
        title="Mobile logs"
        description="Crashes and errors from the app on people’s phones."
        every="minute"
        list={list}
        online={online}
      />
      <div className="lv-sh">
        {list.failed !== 'forbidden' && (!data || data.state === 'ok') && (
          <div className="lv-eng-filters">
            <Select
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as MobileLogStatus)}
            >
              <option value="unresolved">Open</option>
              <option value="resolved">Resolved</option>
            </Select>
            <Select
              label="Time"
              value={period}
              onChange={(e) => setPeriod(e.target.value as MobileLogPeriod)}
            >
              {periods.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </div>
        )}
        {!data ? (
          <EngineeringWaiting
            name="mobile logs"
            failed={list.failed}
            online={online}
          />
        ) : data.state === 'not-set-up' ? (
          <EmptyState title="Mobile logs are not connected">
            The server needs a read-only Sentry token before app errors can be
            shown here.
          </EmptyState>
        ) : data.state === 'refused' ? (
          <StaffMessage>
            Sentry no longer accepts this server’s token, so app errors cannot
            be shown. Create a new read-only token and ask the technical team to
            replace it.
          </StaffMessage>
        ) : (
          <section className="lv-sh-panel" aria-label="App errors">
            <EngineeringFreshness
              source="Last checked with Sentry"
              collectedAt={data.checkedAt}
              failed={list.failed}
              online={online}
            />
            {data.items.length ? (
              <EngineeringScroll
                list={list}
                label="App errors"
                end="That is everything for this period."
              >
                <table className="lv-eng-table">
                  <caption className="sr-only">
                    App errors, newest first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Last seen</th>
                      <th scope="col">Type</th>
                      <th scope="col">Error</th>
                      <th scope="col">Times</th>
                      <th scope="col">People</th>
                      <th scope="col">
                        <span className="sr-only">Details</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((entry) => (
                      <tr key={entry.id}>
                        <td data-label="Last seen">
                          {lagosMoment(entry.lastAt)}
                          <small>first {lagosMoment(entry.firstAt)}</small>
                        </td>
                        <td data-label="Type">
                          <Kind entry={entry} />
                        </td>
                        <td className="lv-eng-wide">
                          <p className="lv-eng-message">{entry.title}</p>
                          {entry.place && <small>{entry.place}</small>}
                        </td>
                        <td data-label="Times">
                          {entry.count.toLocaleString('en-NG')}
                        </td>
                        <td data-label="People">
                          {entry.people.toLocaleString('en-NG')}
                        </td>
                        <td>
                          <Button
                            variant="secondary"
                            onClick={() => setOpen(entry)}
                            aria-label={`View details: ${entry.title}`}
                          >
                            View
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </EngineeringScroll>
            ) : (
              <EmptyState
                title={
                  status === 'resolved'
                    ? 'No resolved app errors'
                    : 'No open app errors'
                }
              >
                Nothing was reported in this period. Only app version 1.2.0 and
                later sends reports.
              </EmptyState>
            )}
          </section>
        )}
      </div>
      {open && (
        <Details
          key={open.id}
          entry={open}
          credentials={credentials}
          onClose={() => setOpen(undefined)}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
