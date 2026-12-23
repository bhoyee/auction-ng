import type { IncomingMessage, ServerResponse } from 'node:http';
import { scrubUrl } from '@auction-ng/shared';

// Stall recorder (2026-12-23). Three short database stalls (15, 16 and 23 Dec)
// left only "will retry" lines, so their cause could not be found. This keeps
// a list of requests in progress and writes one warning line when the API is
// blocked, when a request runs very long, or when every database connection
// was busy. Paths only (no query, no body, no user); nothing on the bid path
// changes and the cost is one Map entry per request.

const BLOCKED_MS = 1000;
const TICK_MS = 500;
const LONG_REQUEST_MS = 20_000;
const SHOW = 5;

type Running = { method: string; path: string; startedAt: number };
const running = new Map<number, Running>();
const reportedLong = new Set<number>();
let nextId = 0;

/** "POST /internal/search/sync 12.3 s, GET /lots 0.4 s" (longest first). */
export function runningRequestsLine(now = Date.now(), list = running) {
  const longest = [...list.values()]
    .sort((a, b) => a.startedAt - b.startedAt)
    .slice(0, SHOW)
    .map(
      (r) =>
        `${r.method} ${r.path} ${((now - r.startedAt) / 1000).toFixed(1)} s`,
    );
  return longest.length
    ? `${list.size} in progress, longest: ${longest.join(', ')}`
    : 'no requests in progress';
}

const cleanPath = (url: string | undefined) =>
  scrubUrl(url ?? '/')
    // scrubUrl drops the query and replaces ids with [token]; numbers too.
    .replace(/\/\d{3,}(?=\/|$)/g, '/[n]')
    .slice(0, 120);

export function stallWatchMiddleware(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) {
  const id = nextId++;
  running.set(id, {
    method: (request.method ?? 'GET').slice(0, 7),
    path: cleanPath(request.url),
    startedAt: Date.now(),
  });
  const done = () => {
    running.delete(id);
    reportedLong.delete(id);
  };
  response.once('finish', done);
  response.once('close', done);
  next();
}

/** Called when a request failed because no database connection came free. */
export function noteDatabaseBusy() {
  console.warn(`All database connections were busy. ${runningRequestsLine()}`);
}

let timer: NodeJS.Timeout | undefined;

/** Starts the blocked-API and long-request checks; safe to call once. */
export function startStallWatch(now: () => number = Date.now) {
  if (timer) return;
  let expected = now() + TICK_MS;
  timer = setInterval(() => {
    const at = now();
    const late = at - expected;
    expected = at + TICK_MS;
    if (late >= BLOCKED_MS)
      console.warn(
        `API was blocked for ${(late / 1000).toFixed(1)} s. ${runningRequestsLine(at)}`,
      );
    for (const [id, r] of running)
      if (at - r.startedAt >= LONG_REQUEST_MS && !reportedLong.has(id)) {
        reportedLong.add(id);
        console.warn(
          `Slow request still running: ${r.method} ${r.path}. ${runningRequestsLine(at)}`,
        );
      }
  }, TICK_MS);
  timer.unref();
}

/**
 * Node only names the package behind a deprecation warning. Print where it
 * came from (file and line only) so the code can be fixed.
 */
export function traceDeprecations() {
  process.on('warning', (warning) => {
    if (warning.name !== 'DeprecationWarning') return;
    const where = (warning.stack ?? '')
      .split('\n')
      .slice(1, 9)
      .map((line) => line.trim().replace(/\(.*?(node_modules|src|dist)/, '($1'))
      .join(' | ');
    console.warn(`Deprecation came from: ${where.slice(0, 900)}`);
  });
}
