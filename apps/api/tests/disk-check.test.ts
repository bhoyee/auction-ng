import { describe, expect, it } from 'vitest';
import {
  DiskCheckService,
  diskLevel,
  diskMessage,
  readServerDisk,
} from '../src/alerts/disk-check';

function fakeDb() {
  const keys = new Set<string>();
  const rows: { sourceKey: string; kind: string; entityId: string }[] = [];
  return {
    rows,
    staffActivityEvent: {
      async createMany(args: {
        data: { sourceKey: string; kind: string; entityId: string }[];
        skipDuplicates: boolean;
      }) {
        let count = 0;
        for (const r of args.data)
          if (!keys.has(r.sourceKey)) {
            keys.add(r.sourceKey);
            rows.push(r);
            count++;
          }
        return { count };
      },
    },
  };
}
const GB = 1024 ** 3;

describe('server disk alert', () => {
  it('maps disk use to the 80% and 90% levels', () => {
    expect(diskLevel(0)).toBeNull();
    expect(diskLevel(79)).toBeNull();
    expect(diskLevel(80)).toBe(80);
    expect(diskLevel(89)).toBe(80);
    expect(diskLevel(90)).toBe(90);
    expect(diskLevel(100)).toBe(90);
  });

  it('words the alert plainly with the space left', () => {
    expect(diskMessage({ usedPercent: 84, freeBytes: 23.2 * GB })).toEqual({
      title: 'Server disk is getting full (84%)',
      description:
        '23.2 GB left. Ask the technical team to clear old files soon. If the disk fills up, the site stops working.',
      href: '/?section=overview',
    });
    expect(diskMessage({ usedPercent: 93, freeBytes: 10 * GB }).title).toBe(
      'Server disk is 93% full',
    );
  });

  it('stays quiet below 80%', async () => {
    const db = fakeDb();
    const r = await new DiskCheckService(db, async () => ({
      usedPercent: 79,
      freeBytes: 30 * GB,
    })).run();
    expect(r.alerted).toBe(false);
    expect(db.rows).toHaveLength(0);
  });

  it('alerts once a Lagos day per level, then again at 90%', async () => {
    const db = fakeDb();
    let used = 82;
    let now = new Date('2026-12-02T10:00:00Z');
    const svc = new DiskCheckService(
      db,
      async () => ({ usedPercent: used, freeBytes: 20 * GB }),
      () => now,
    );
    expect((await svc.run()).alerted).toBe(true);
    expect((await svc.run()).alerted).toBe(false);
    used = 91;
    expect((await svc.run()).alerted).toBe(true);
    expect((await svc.run()).alerted).toBe(false);
    // 23:30 UTC is 00:30 the next day in Lagos: a new day, a new alert.
    now = new Date('2026-12-02T23:30:00Z');
    expect((await svc.run()).alerted).toBe(true);
    expect(db.rows.map((r) => r.sourceKey)).toEqual([
      'system.disk:2026-12-02:80',
      'system.disk:2026-12-02:90',
      'system.disk:2026-12-03:90',
    ]);
    expect(new Set(db.rows.map((r) => r.entityId)).size).toBe(3);
    for (const r of db.rows) {
      expect(r.kind).toBe('system.disk');
      expect(r.entityId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  it('reads a real disk', async () => {
    const d = await readServerDisk();
    expect(d.usedPercent).toBeGreaterThanOrEqual(0);
    expect(d.usedPercent).toBeLessThanOrEqual(100);
    expect(d.freeBytes).toBeGreaterThan(0);
  });
});
