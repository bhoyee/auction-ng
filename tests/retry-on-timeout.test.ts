import { describe, expect, it } from 'vitest';
import { retryOnTimeout } from '../apps/web/lib/retry-on-timeout';

const timeout = () => {
  const error = new Error('The operation was aborted due to timeout');
  error.name = 'TimeoutError';
  return error;
};

describe('home page refresh retry (2026-12-23)', () => {
  it('tries once more after a timeout and keeps the second answer', async () => {
    let calls = 0;
    const result = await retryOnTimeout(async () => {
      calls += 1;
      if (calls === 1) throw timeout();
      return 'fresh';
    }, 0);
    expect(result).toBe('fresh');
    expect(calls).toBe(2);
  });

  it('retries the DOMException that fetch throws on timeout', async () => {
    let calls = 0;
    const result = await retryOnTimeout(async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('aborted', 'TimeoutError');
      return 'fresh';
    }, 0);
    expect(result).toBe('fresh');
    expect(calls).toBe(2);
  });

  it('gives up after the second timeout', async () => {
    let calls = 0;
    await expect(
      retryOnTimeout(async () => {
        calls += 1;
        throw timeout();
      }, 0),
    ).rejects.toThrow('timeout');
    expect(calls).toBe(2);
  });

  it('does not retry other errors', async () => {
    let calls = 0;
    await expect(
      retryOnTimeout(async () => {
        calls += 1;
        throw new Error('Catalogue unavailable');
      }, 0),
    ).rejects.toThrow('Catalogue unavailable');
    expect(calls).toBe(1);
  });
});
