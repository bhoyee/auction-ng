import { describe, expect, it, vi } from 'vitest';
import { oneAtATime } from '../apps/admin/lib/one-at-a-time';
import { recordVisit } from '../apps/admin/lib/record-visit';
import { ApiError } from '../packages/api-client/src/auth';

describe('one read at a time', () => {
  it('turns a burst of signals into one read now and one after', async () => {
    const finish: (() => void)[] = [];
    const read = vi.fn(() => new Promise<void>((done) => finish.push(done)));
    const run = oneAtATime(read);
    const first = run();
    await Promise.all([run(), run(), run()]);
    expect(read).toHaveBeenCalledTimes(1);
    finish[0]?.();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    finish[1]?.();
    await first;
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps reading after a failure', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const run = oneAtATime(read.mockResolvedValue(undefined));
    await run();
    await run();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('page visits', () => {
  const noWait = async () => {};

  it('retries a failed visit with the same key', async () => {
    const keys: string[] = [];
    const sent = await recordVisit(async (key) => {
      keys.push(key);
      if (keys.length < 3) throw new ApiError(500, 'Unavailable');
    }, noWait);
    expect(sent).toBe(true);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('stops quietly when refused or still failing', async () => {
    const refused = vi.fn().mockRejectedValue(new ApiError(403, 'No'));
    expect(await recordVisit(refused, noWait)).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    const down = vi.fn().mockRejectedValue(new Error('offline'));
    expect(await recordVisit(down, noWait)).toBe(false);
    expect(down).toHaveBeenCalledTimes(4);
  });
});
