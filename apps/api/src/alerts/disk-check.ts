import { createHash } from 'node:crypto';
import { statfs } from 'node:fs/promises';

// Server disk check (owner, 2026-12-02): every admin is told in the staff
// bell and by email when the disk passes 80% full, and again at 90%, at most
// once a Lagos day for each level. The API runs in Docker on the server's
// disk, so "/" inside the container reports the disk that holds the
// database, images and logs.

export const DISK_WARN_PERCENT = 80;
export const DISK_URGENT_PERCENT = 90;

export type DiskUsage = { usedPercent: number; freeBytes: number };
export type ReadDisk = () => Promise<DiskUsage>;

export const readServerDisk: ReadDisk = async () => {
  const s = await statfs('/');
  const total = s.blocks * s.bsize;
  const free = s.bavail * s.bsize;
  return {
    usedPercent: total > 0 ? Math.round(((total - free) / total) * 100) : 0,
    freeBytes: free,
  };
};

export function diskLevel(usedPercent: number) {
  return usedPercent >= DISK_URGENT_PERCENT
    ? DISK_URGENT_PERCENT
    : usedPercent >= DISK_WARN_PERCENT
      ? DISK_WARN_PERCENT
      : null;
}

export function diskMessage(usage: DiskUsage) {
  const gb = (usage.freeBytes / 1024 ** 3).toFixed(1);
  return {
    title:
      usage.usedPercent >= DISK_URGENT_PERCENT
        ? `Server disk is ${usage.usedPercent}% full`
        : `Server disk is getting full (${usage.usedPercent}%)`,
    description: `${gb} GB left. Ask the technical team to clear old files soon. If the disk fills up, the site stops working.`,
    href: '/?section=overview',
  };
}

/** Lagos date (UTC+1). */
export function lagosDay(now: Date) {
  return new Date(now.getTime() + 3_600_000).toISOString().slice(0, 10);
}

type EventStore = {
  staffActivityEvent: {
    createMany(args: {
      data: { sourceKey: string; kind: string; entityId: string }[];
      skipDuplicates: boolean;
    }): Promise<{ count: number }>;
  };
};

export class DiskCheckService {
  constructor(
    private readonly db: EventStore,
    private readonly read: ReadDisk = readServerDisk,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async run() {
    const usage = await this.read();
    const level = diskLevel(usage.usedPercent);
    if (!level) return { ...usage, alerted: false };
    // The unique source key keeps it to one alert per level per day, however
    // often the check runs or retries.
    const sourceKey = `system.disk:${lagosDay(this.now())}:${level}`;
    const hex = createHash('sha256').update(sourceKey).digest('hex');
    const { count } = await this.db.staffActivityEvent.createMany({
      data: [
        {
          sourceKey,
          kind: 'system.disk',
          entityId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
        },
      ],
      skipDuplicates: true,
    });
    return { ...usage, alerted: count > 0 };
  }
}
