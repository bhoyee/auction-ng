import { describe, expect, it } from 'vitest';
import { waitForApi } from '../apps/worker/src/api-ready';

describe('worker start after a server reboot', () => {
  it('waits until the API answers', async () => {
    const asked: string[] = [];
    const ready = await waitForApi('http://api:4000', {
      everyMs: 1,
      request: async (url) => {
        asked.push(url.href);
        if (asked.length === 1) throw new TypeError('fetch failed');
        return { ok: asked.length > 2 };
      },
    });
    expect(ready).toBe(true);
    expect(asked).toEqual(Array(3).fill('http://api:4000/health'));
  });

  it('stops waiting at the limit so jobs are never held back for good', async () => {
    const ready = await waitForApi('http://api:4000', {
      everyMs: 5,
      timeoutMs: 30,
      request: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(ready).toBe(false);
  });
});
