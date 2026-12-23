import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  noteDatabaseBusy,
  runningRequestsLine,
  stallWatchMiddleware,
  startStallWatch,
} from '../src/stall-watch';
import { reportError } from '../src/error-reporting';

// Stall recorder (2026-12-23): names what was running when the API stalled.

const request = (method: string, url: string) =>
  ({ method, url }) as IncomingMessage;
const response = () => new EventEmitter() as unknown as ServerResponse;

afterEach(() => vi.restoreAllMocks());

describe('stall recorder', () => {
  it('lists the longest requests first, with paths only', () => {
    const list = new Map([
      [1, { method: 'GET', path: '/lots', startedAt: 9_000 }],
      [2, { method: 'POST', path: '/internal/search/sync', startedAt: 1_000 }],
    ]);
    expect(runningRequestsLine(13_300, list)).toBe(
      '2 in progress, longest: POST /internal/search/sync 12.3 s, GET /lots 4.3 s',
    );
    expect(runningRequestsLine(0, new Map())).toBe('no requests in progress');
  });

  it('tracks a request until it finishes and keeps ids and queries out', () => {
    const res = response();
    const next = vi.fn();
    stallWatchMiddleware(
      request(
        'GET',
        '/admin/lots/3f0143d5-ab53-4628-a021-9d978a647893/bids?email=a@b.ng',
      ),
      res,
      next,
    );
    expect(next).toHaveBeenCalledOnce();
    const line = runningRequestsLine();
    expect(line).toContain('GET /admin/lots/[token]/bids');
    expect(line).not.toContain('3f0143d5');
    expect(line).not.toContain('email');
    res.emit('finish');
    expect(runningRequestsLine()).not.toContain('/admin/lots/');
  });

  it('says what was running when every database connection was busy', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = response();
    stallWatchMiddleware(
      request('POST', '/internal/support/deliver'),
      res,
      () => {},
    );
    noteDatabaseBusy();
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^All database connections were busy\. 1 in progress, longest: POST \/internal\/support\/deliver/,
      ),
    );
    res.emit('close');
  });

  it('reports a P2028 failure with the busy line, outside tests only', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      reportError(
        Object.assign(new Error('Transaction API error'), { code: 'P2028' }),
        { method: 'POST', url: '/internal/search/sync' },
      );
      reportError(Object.assign(new Error('other'), { code: 'P2002' }), {
        method: 'POST',
        url: '/x',
      });
    } finally {
      process.env.NODE_ENV = env;
    }
    expect(error).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(
      /^All database connections were busy/,
    );
  });

  it('warns when the API was blocked for a second or more', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let clock = 0;
      startStallWatch(() => clock);
      clock = 500;
      vi.advanceTimersByTime(500);
      expect(warn).not.toHaveBeenCalled();
      // The next check was due at 1,000 but ran at 2,600: blocked for 1.6 s.
      clock = 2_600;
      vi.advanceTimersByTime(500);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^API was blocked for 1\.6 s\. /),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
