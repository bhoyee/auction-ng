'use client';
import { useState } from 'react';
import { readDatabaseBackups } from '@auction-ng/api-client/engineering-records';
import type {
  BackupProblem,
  DatabaseBackup,
  DatabaseBackupKind,
  OffsiteState,
} from '@auction-ng/shared/engineering-records';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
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

// Engineering › Database backups (2026-12-15). View only: restoring replaces
// the live database, so it stays a command on the server.
const kinds: Record<DatabaseBackupKind, string> = {
  daily: 'Daily',
  'pre-deploy': 'Before an update',
  manual: 'Manual',
};
const offsite: Record<
  OffsiteState,
  { tone: 'ok' | 'warning' | 'down' | 'off'; text: string; summary: string }
> = {
  yes: { tone: 'ok', text: 'Copied', summary: 'Safe if this server is lost' },
  pending: {
    tone: 'off',
    text: 'Copying',
    summary: 'Copying to separate storage',
  },
  failed: {
    tone: 'down',
    text: 'Failed',
    summary: 'Kept on this server only',
  },
  off: {
    tone: 'warning',
    text: 'Not set up',
    summary: 'Kept on this server only',
  },
  unknown: {
    tone: 'off',
    text: 'Not recorded',
    summary: 'Made before copies were recorded',
  },
};
const problemText: Record<BackupProblem, string> = {
  late: 'No daily backup has finished in the last 26 hours.',
  'offsite-failed': 'The last daily backup was not copied off the server.',
  'run-failed': 'The last backup run stopped with an error.',
  'restore-failed':
    'The weekly test could not restore the backup, so it may not be usable.',
  'restore-late': 'The weekly test restore has not run in the last 8 days.',
  'not-reporting':
    'The server has not reported its backups for over two hours, so this page may be out of date.',
};
const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function Offsite({ backup }: { backup: DatabaseBackup }) {
  const { tone, text } = offsite[backup.offsite];
  return <EngineeringPill tone={tone}>{text}</EngineeringPill>;
}

export function DatabaseBackupsPage({
  credentials,
  onUnauthorized,
}: {
  credentials: EngineeringCredentials;
  onUnauthorized: (token: string) => void;
}) {
  const { apiUrl, accessToken, deviceId, online } = credentials;
  const [kind, setKind] = useState<DatabaseBackupKind | ''>('');
  const list = useSilentList({
    read: (cursor) =>
      readDatabaseBackups(
        apiUrl,
        { accessToken, deviceId },
        { kind: kind || undefined, cursor },
      ),
    filters: kind,
    everyMs: 60_000,
    credentials,
    onUnauthorized,
  });
  const { data } = list;
  const summary = data?.summary;
  const daily = summary?.lastDaily;
  const test = summary?.restoreTest;
  const has = (problem: BackupProblem) => summary?.problems.includes(problem);
  return (
    <>
      <EngineeringHeading
        title="Database backups"
        description="When the database was last backed up, tested and copied off the server."
        every="minute"
        list={list}
        online={online}
      />
      <div className="lv-sh">
        {!data ? (
          <EngineeringWaiting
            name="database backups"
            failed={list.failed}
            online={online}
          />
        ) : !summary ? (
          <EmptyState title="Backup reporting is not set up here">
            This server has not reported its backups yet. They appear within a
            minute of the collector being installed.
          </EmptyState>
        ) : (
          <>
            {summary.problems.length > 0 && (
              <StaffMessage>
                {summary.problems.map((p) => problemText[p]).join(' ')} Ask the
                technical team to check it today.
              </StaffMessage>
            )}
            {data.state === 'stale' &&
              data.collectedAt &&
              !has('not-reporting') && (
                <StaffMessage tone="warning">
                  The server last reported on {lagosMoment(data.collectedAt)}.
                  Newer backups are missing here until it reports again.
                </StaffMessage>
              )}
            <div className="lv-eng-cards">
              <article className="lv-sh-card">
                <div className="lv-sh-card-head">
                  <h3>Last daily backup</h3>
                  {summary.running ? (
                    <EngineeringPill tone="off">Running now</EngineeringPill>
                  ) : has('not-reporting') ? (
                    <EngineeringPill tone="off">Unknown</EngineeringPill>
                  ) : has('late') ? (
                    <EngineeringPill tone="down">Late</EngineeringPill>
                  ) : (
                    <EngineeringPill tone="ok">On time</EngineeringPill>
                  )}
                </div>
                <p className="lv-sh-card-summary">
                  {daily ? lagosMoment(daily.at) : 'None yet'}
                </p>
                <p className="lv-sh-card-detail">
                  {daily && `${size(daily.bytes)} · `}
                  {summary.nextDailyAt
                    ? `Next one ${lagosMoment(summary.nextDailyAt)}`
                    : 'Next one not scheduled'}
                </p>
              </article>
              <article className="lv-sh-card">
                <div className="lv-sh-card-head">
                  <h3>Off-site copy</h3>
                  {daily && <Offsite backup={daily} />}
                </div>
                <p className="lv-sh-card-summary">
                  {daily
                    ? offsite[daily.offsite].summary
                    : 'No backup to copy yet'}
                </p>
                <p className="lv-sh-card-detail">For the last daily backup</p>
              </article>
              <article className="lv-sh-card">
                <div className="lv-sh-card-head">
                  <h3>Weekly restore test</h3>
                  {!test ? (
                    <EngineeringPill tone="off">Not recorded</EngineeringPill>
                  ) : !test.ok ? (
                    <EngineeringPill tone="down">Failed</EngineeringPill>
                  ) : has('restore-late') ? (
                    <EngineeringPill tone="down">Late</EngineeringPill>
                  ) : (
                    <EngineeringPill tone="ok">Passed</EngineeringPill>
                  )}
                </div>
                <p className="lv-sh-card-summary">
                  {test ? lagosMoment(test.at) : 'No result yet'}
                </p>
                <p className="lv-sh-card-detail">
                  {summary.nextRestoreTestAt
                    ? `Next one ${lagosMoment(summary.nextRestoreTestAt)}`
                    : 'Next one not scheduled'}
                </p>
              </article>
              <article className="lv-sh-card">
                <div className="lv-sh-card-head">
                  <h3>Space used</h3>
                </div>
                <p className="lv-sh-card-summary">{size(summary.usedBytes)}</p>
                <p className="lv-sh-card-detail">
                  Backups stay on the server for {summary.keepDays} days
                </p>
              </article>
            </div>
            <section className="lv-sh-panel" aria-labelledby="backups-list">
              <div className="lv-sh-panel-head">
                <h2 id="backups-list">Backups on the server</h2>
                <Select
                  label="Type"
                  value={kind}
                  onChange={(e) =>
                    setKind(e.target.value as DatabaseBackupKind | '')
                  }
                >
                  <option value="">All types</option>
                  {Object.entries(kinds).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              </div>
              <EngineeringFreshness
                collectedAt={data.collectedAt}
                failed={list.failed}
                online={online}
              />
              {data.items.length ? (
                <EngineeringScroll
                  list={list}
                  label="Backups"
                  end="That is every backup on the server."
                >
                  <table className="lv-eng-table">
                    <caption className="sr-only">
                      Database backups, newest first
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Made</th>
                        <th scope="col">Type</th>
                        <th scope="col">Size</th>
                        <th scope="col">Off-site copy</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((backup) => (
                        <tr key={backup.id}>
                          <td data-label="Made">{lagosMoment(backup.at)}</td>
                          <td data-label="Type">
                            {kinds[backup.kind]}
                            {backup.kind === 'manual' && (
                              <small>{backup.label}</small>
                            )}
                          </td>
                          <td data-label="Size">{size(backup.bytes)}</td>
                          <td data-label="Off-site copy">
                            <Offsite backup={backup} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </EngineeringScroll>
              ) : (
                <EmptyState title="No backups of this type">
                  Choose another type to see the rest.
                </EmptyState>
              )}
              <p className="lv-sh-muted">
                This page is view only. Restoring a backup replaces the live
                database, so the technical team does it on the server.
              </p>
            </section>
          </>
        )}
      </div>
    </>
  );
}
