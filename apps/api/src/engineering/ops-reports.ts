import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToBids } from 'node:timers/promises';
import { z } from 'zod';
import {
  databaseBackupSchema,
  scrubText,
  systemLogEntrySchema,
  type DatabaseBackup,
  type SystemLogEntry,
} from '@auction-ng/shared';

// Reads what infra/ops/collect-ops.py left for us (2026-12-15). The folder is
// mounted read-only, and every file is checked before use: a missing, partly
// written or damaged file gives less data, never an error page.
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const at = z.iso.datetime();
const reportedBackupSchema = databaseBackupSchema
  .omit({ kind: true })
  .transform((b): DatabaseBackup => ({
    ...b,
    kind: b.label === 'daily' || b.label === 'pre-deploy' ? b.label : 'manual',
  }));
const statusSchema = z.object({
  collectedAt: at,
  logsOk: z.boolean(),
  backups: z.object({
    usedBytes: z.number().int().nonnegative(),
    lastRunFailed: z.boolean(),
    running: z.boolean(),
    nextDailyAt: at.nullable(),
    restoreTest: z
      .object({ at, ok: z.boolean(), backup: z.string().max(120) })
      .nullable(),
    nextRestoreTestAt: at.nullable(),
    items: z.array(reportedBackupSchema).max(500),
  }),
});
export type OpsStatus = z.infer<typeof statusSchema>;

type CachedDay = { version: string; entries: Promise<SystemLogEntry[]> };

export class OpsReports {
  private readonly days = new Map<string, CachedDay>();
  constructor(
    private readonly folder: string | undefined = process.env.OPS_STATUS_DIR,
  ) {}

  /** Undefined when the server script has never reported here. */
  async status(): Promise<OpsStatus | undefined> {
    if (!this.folder) return;
    try {
      const text = await readFile(join(this.folder, 'status.json'), 'utf8');
      return statusSchema.safeParse(JSON.parse(text)).data;
    } catch {
      return;
    }
  }

  /** Every kept entry, newest first. Unchanged days stay in memory. */
  async logs(): Promise<SystemLogEntry[]> {
    if (!this.folder) return [];
    const folder = join(this.folder, 'logs');
    const names = (await readdir(folder).catch(() => [] as string[]))
      .filter((name) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(name))
      .sort()
      .reverse()
      .slice(0, 8);
    for (const name of this.days.keys())
      if (!names.includes(name)) this.days.delete(name);
    const days = await Promise.all(
      names.map((name) => this.day(folder, name).catch(() => [])),
    );
    // Days never overlap, and each is already newest first.
    return days.flat();
  }

  private async day(folder: string, name: string) {
    const path = join(folder, name);
    const file = await stat(path);
    if (file.size > MAX_FILE_BYTES) return [];
    const version = `${file.ino}:${file.mtimeMs}:${file.size}`;
    const cached = this.days.get(name);
    if (cached?.version === version) return cached.entries;
    const entries = this.parse(path);
    this.days.set(name, { version, entries });
    entries.catch(() => this.days.delete(name));
    return entries;
  }

  private async parse(path: string) {
    const entries: SystemLogEntry[] = [];
    const lines = (await readFile(path, 'utf8')).split('\n');
    for (const [index, line] of lines.entries()) {
      // This process also takes bids: never hold it for more than a moment.
      if (index % 100 === 99) await yieldToBids();
      if (!line) continue;
      try {
        const entry = systemLogEntrySchema.safeParse(JSON.parse(line)).data;
        // Masked when written; masked again in case the two ever differ.
        if (entry)
          entries.push({ ...entry, message: scrubText(entry.message) });
      } catch {
        // A damaged line is skipped.
      }
    }
    return entries.sort(newestFirst);
  }
}

/** Newest first, then by id; the same entry compares equal. */
export function newestFirst(
  a: { lastAt: string; id: string },
  b: { lastAt: string; id: string },
) {
  if (a.lastAt !== b.lastAt) return a.lastAt < b.lastAt ? 1 : -1;
  return a.id === b.id ? 0 : a.id < b.id ? 1 : -1;
}
