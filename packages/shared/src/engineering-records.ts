import { z } from 'zod';

// Engineering › System logs and Database backups (2026-12-15). Read-only, for
// staff with system.view. infra/ops/collect-ops.py prepares the data on the
// server every minute; the API has no Docker or backup-folder access.
export const systemLogServices = [
  'api',
  'worker',
  'realtime',
  'web',
  'admin',
  'postgres',
  'redis',
  'meilisearch',
  'caddy',
] as const;
export type SystemLogService = (typeof systemLogServices)[number];
export const systemLogLevels = ['error', 'warning'] as const;
export type SystemLogLevel = (typeof systemLogLevels)[number];
/** KEEP_DAYS in infra/ops/collect-ops.py, which deletes older days. */
export const systemLogKeepDays = 30;
/** Hours back: one hour, one day, one week or everything that is kept. */
export const systemLogPeriods = ['1', '24', '168', '720'] as const;
export type SystemLogPeriod = (typeof systemLogPeriods)[number];

/**
 * `not-set-up`: the server script has never reported (local or new servers).
 * `stale`: it reported before but not in the last ten minutes.
 */
export const opsReportStates = ['ok', 'stale', 'not-set-up'] as const;
const count = z.number().int().nonnegative();
const at = z.iso.datetime();
const limit = z.coerce.number().int().min(1).max(50).default(50);
const cursor = z.string().min(1).max(300).optional();

export const systemLogEntrySchema = z
  .object({
    id: z.string().max(40),
    service: z.enum(systemLogServices),
    level: z.enum(systemLogLevels),
    message: z.string().max(1200),
    /** Times this exact message was seen that day (Lagos). */
    count: z.number().int().positive(),
    firstAt: at,
    lastAt: at,
    /** Failed web requests only: the slowest one. */
    slowestMs: count.optional(),
  })
  .strict();
export const systemLogQuerySchema = z
  .object({
    service: z.enum(systemLogServices).optional(),
    level: z.enum(systemLogLevels).optional(),
    period: z.enum(systemLogPeriods).default('24'),
    search: z.string().trim().max(100).optional(),
    cursor,
    limit,
  })
  .strict();
export const systemLogPageSchema = z
  .object({
    state: z.enum(opsReportStates),
    collectedAt: at.nullable(),
    /** False when some service's log could not be read on the last run. */
    complete: z.boolean(),
    items: z.array(systemLogEntrySchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const databaseBackupKinds = ['daily', 'pre-deploy', 'manual'] as const;
export type DatabaseBackupKind = (typeof databaseBackupKinds)[number];
export const offsiteStates = [
  'yes',
  'pending',
  'failed',
  'off',
  'unknown',
] as const;
export type OffsiteState = (typeof offsiteStates)[number];
export const backupProblems = [
  'late',
  'offsite-failed',
  'run-failed',
  'restore-failed',
  'restore-late',
  'not-reporting',
] as const;
export type BackupProblem = (typeof backupProblems)[number];

export const databaseBackupSchema = z
  .object({
    id: z.string().max(60),
    at,
    kind: z.enum(databaseBackupKinds),
    /** The name given to a manual backup. */
    label: z.string().max(40),
    bytes: count,
    checksum: z.boolean(),
    offsite: z.enum(offsiteStates),
  })
  .strict();
export const databaseBackupQuerySchema = z
  .object({ kind: z.enum(databaseBackupKinds).optional(), cursor, limit })
  .strict();
export const databaseBackupPageSchema = z
  .object({
    state: z.enum(opsReportStates),
    collectedAt: at.nullable(),
    summary: z
      .object({
        problems: z.array(z.enum(backupProblems)),
        running: z.boolean(),
        lastDaily: databaseBackupSchema.nullable(),
        nextDailyAt: at.nullable(),
        restoreTest: z
          .object({ at, ok: z.boolean(), backup: z.string().max(120) })
          .strict()
          .nullable(),
        nextRestoreTestAt: at.nullable(),
        usedBytes: count,
        keepDays: z.number().int().positive(),
      })
      .strict()
      .nullable(),
    items: z.array(databaseBackupSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();

export type SystemLogEntry = z.infer<typeof systemLogEntrySchema>;
export type SystemLogQuery = z.input<typeof systemLogQuerySchema>;
export type SystemLogPage = z.infer<typeof systemLogPageSchema>;
export type DatabaseBackup = z.infer<typeof databaseBackupSchema>;
export type DatabaseBackupQuery = z.input<typeof databaseBackupQuerySchema>;
export type DatabaseBackupPage = z.infer<typeof databaseBackupPageSchema>;
