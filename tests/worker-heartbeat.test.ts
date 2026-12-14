import { describe, expect, it } from 'vitest';
import { heartbeatTarget } from '../apps/worker/src/heartbeat-worker';

describe('worker heartbeat target', () => {
  it('is off when no URL is set', () => {
    expect(heartbeatTarget(undefined)).toBeUndefined();
    expect(heartbeatTarget('')).toBeUndefined();
  });

  it('accepts an https ping URL', () => {
    expect(
      heartbeatTarget(
        'https://hc-ping.com/00000000-0000-4000-8000-000000000000',
      )?.hostname,
    ).toBe('hc-ping.com');
  });

  it.each([
    'http://hc-ping.com/abc',
    'https://user:pass@hc-ping.com/abc',
    'not a url',
    'ftp://hc-ping.com/abc',
  ])('rejects %s', (raw) => {
    expect(() => heartbeatTarget(raw)).toThrow(/WORKER_HEARTBEAT_URL/);
  });
});
