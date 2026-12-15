import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  databaseBackupPageSchema,
  databaseBackupQuerySchema,
  systemLogPageSchema,
  systemLogQuerySchema,
  type DatabaseBackupPage,
  type SystemLogEntry,
  type SystemLogPage,
} from '@auction-ng/shared';
import { findBackupProblems } from './backup-check';
import { newestFirst, OpsReports, type OpsStatus } from './ops-reports';

const STALE_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
/** backup.sh keeps two weeks on the server. */
const KEEP_DAYS = 14;

const logCursorSchema = z
  .object({ lastAt: z.iso.datetime(), id: z.string().max(40) })
  .strict();
const backupCursorSchema = z.object({ id: z.string().max(60) }).strict();

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BadRequestException('Check the filters and try again.');
  return result.data;
}
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
function decode<T extends z.ZodType>(schema: T, value: string): z.infer<T> {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(value, 'base64url').toString());
  } catch {
    throw new BadRequestException('Reload this list.');
  }
  return parse(schema, json);
}

// Engineering › System logs and Database backups (2026-12-15). Read-only.
export class EngineeringService {
  constructor(
    private readonly reports: OpsReports = new OpsReports(),
    private readonly now: () => number = Date.now,
  ) {}

  private head(status: OpsStatus | undefined) {
    if (!status) return { state: 'not-set-up', collectedAt: null } as const;
    const stale = this.now() - Date.parse(status.collectedAt) > STALE_MS;
    return {
      state: stale ? ('stale' as const) : ('ok' as const),
      collectedAt: status.collectedAt,
    };
  }

  async systemLogs(input: unknown): Promise<SystemLogPage> {
    const q = parse(systemLogQuerySchema, input);
    const after = q.cursor ? decode(logCursorSchema, q.cursor) : undefined;
    const status = await this.reports.status();
    const since = new Date(
      this.now() - Number(q.period) * HOUR_MS,
    ).toISOString();
    const search = q.search?.toLocaleLowerCase('en-NG');
    const matches: SystemLogEntry[] = [];
    for await (const day of this.reports.logDays(since, after?.lastAt)) {
      matches.push(
        ...day.filter(
          (e) =>
            e.lastAt >= since &&
            (!q.service || e.service === q.service) &&
            (!q.level || e.level === q.level) &&
            (!search ||
              e.message.toLocaleLowerCase('en-NG').includes(search)) &&
            (!after || newestFirst(after, e) < 0),
        ),
      );
      // One more than a page is enough to know there is an older one.
      if (matches.length > q.limit) break;
    }
    const items = matches.slice(0, q.limit);
    const last = items.at(-1);
    return systemLogPageSchema.parse({
      ...this.head(status),
      complete: status?.logsOk ?? false,
      items,
      nextCursor:
        matches.length > q.limit && last
          ? encode({ lastAt: last.lastAt, id: last.id })
          : null,
    });
  }

  async databaseBackups(input: unknown): Promise<DatabaseBackupPage> {
    const q = parse(databaseBackupQuerySchema, input);
    const after = q.cursor ? decode(backupCursorSchema, q.cursor) : undefined;
    const status = await this.reports.status();
    if (!status)
      return {
        ...this.head(undefined),
        summary: null,
        items: [],
        nextCursor: null,
      };
    const b = status.backups;
    // Ids start with the backup time, so they sort newest first as text.
    const matches = b.items.filter(
      (i) => (!q.kind || i.kind === q.kind) && (!after || i.id < after.id),
    );
    const items = matches.slice(0, q.limit);
    const last = items.at(-1);
    return databaseBackupPageSchema.parse({
      ...this.head(status),
      summary: {
        problems: findBackupProblems(status, this.now()),
        running: b.running,
        lastDaily: b.items.find((i) => i.kind === 'daily') ?? null,
        nextDailyAt: b.nextDailyAt,
        restoreTest: b.restoreTest,
        nextRestoreTestAt: b.nextRestoreTestAt,
        usedBytes: b.usedBytes,
        keepDays: KEEP_DAYS,
      },
      items,
      nextCursor:
        matches.length > q.limit && last ? encode({ id: last.id }) : null,
    });
  }
}
