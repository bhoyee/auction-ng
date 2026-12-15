import { createHash } from 'node:crypto';
import { backupProblems, type BackupProblem } from '@auction-ng/shared';
import { lagosDay } from '../alerts/disk-check';
import { OpsReports, type OpsStatus } from './ops-reports';

// Backup alert (2026-12-15): staff who can open Engineering hear in the bell
// and by email, at most once a Lagos day for each problem. It runs with the
// hourly disk check and stays quiet until the server script has reported.
const HOUR_MS = 3_600_000;
const DAILY_LATE_MS = 26 * HOUR_MS;
const RESTORE_LATE_MS = 8 * 24 * HOUR_MS;
const NOT_REPORTING_MS = 2 * HOUR_MS;

export function findBackupProblems(
  status: OpsStatus,
  now: number,
): BackupProblem[] {
  const age = (at: string) => now - Date.parse(at);
  // Old information cannot say whether backups are fine today.
  if (age(status.collectedAt) > NOT_REPORTING_MS) return ['not-reporting'];
  const b = status.backups;
  const daily = b.items.find((i) => i.kind === 'daily');
  const problems: BackupProblem[] = [];
  if (!daily || age(daily.at) > DAILY_LATE_MS) problems.push('late');
  if (daily?.offsite === 'failed') problems.push('offsite-failed');
  else if (b.lastRunFailed && !problems.length) problems.push('run-failed');
  // No result yet is shown on the page, not raised as a problem.
  if (b.restoreTest && !b.restoreTest.ok) problems.push('restore-failed');
  else if (b.restoreTest && age(b.restoreTest.at) > RESTORE_LATE_MS)
    problems.push('restore-late');
  return problems;
}

const messages: Record<BackupProblem, { title: string; description: string }> =
  {
    late: {
      title: 'The daily database backup is late',
      description:
        'No daily backup has finished in the last 26 hours. Ask the technical team to check the server’s backup job today.',
    },
    'offsite-failed': {
      title: 'The database backup was not copied off the server',
      description:
        'The backup was made, but its copy to separate storage failed. Ask the technical team to check the upload today.',
    },
    'run-failed': {
      title: 'The last database backup run failed',
      description:
        'The backup job stopped with an error. Ask the technical team to check it today.',
    },
    'restore-failed': {
      title: 'The weekly backup test failed',
      description:
        'The newest backup could not be restored into a test database, so it may not be usable. Ask the technical team to check it now.',
    },
    'restore-late': {
      title: 'The weekly backup test is late',
      description:
        'No test restore has run in the last 8 days. Ask the technical team to check the weekly test.',
    },
    'not-reporting': {
      title: 'Backup status has stopped updating',
      description:
        'The server has not reported its backups for over two hours. Ask the technical team to check the status script.',
    },
  };
export const backupMessage = (problem: BackupProblem) => ({
  ...messages[problem],
  href: '/?section=database-backups',
});

/** The event's id ends with the problem, so its notice can name it later. */
export function backupEventId(sourceKey: string, problem: BackupProblem) {
  const hex = createHash('sha256').update(sourceKey).digest('hex');
  const code = backupProblems.indexOf(problem).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 30)}${code}`;
}
export const backupProblemOf = (eventId: string): BackupProblem | undefined =>
  backupProblems[parseInt(eventId.slice(-2), 16)];

type EventStore = {
  staffActivityEvent: {
    createMany(args: {
      data: { sourceKey: string; kind: string; entityId: string }[];
      skipDuplicates: boolean;
    }): Promise<{ count: number }>;
  };
};

export class BackupCheckService {
  constructor(
    private readonly db: EventStore,
    private readonly reports: OpsReports = new OpsReports(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async run() {
    const status = await this.reports.status();
    if (!status) return { problems: [], alerted: 0 };
    const now = this.now();
    const problems = findBackupProblems(status, now.getTime());
    if (!problems.length) return { problems, alerted: 0 };
    const { count } = await this.db.staffActivityEvent.createMany({
      data: problems.map((problem) => {
        const sourceKey = `system.backup:${lagosDay(now)}:${problem}`;
        return {
          sourceKey,
          kind: 'system.backup',
          entityId: backupEventId(sourceKey, problem),
        };
      }),
      skipDuplicates: true,
    });
    return { problems, alerted: count };
  }
}
