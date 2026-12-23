import * as Sentry from '@sentry/node';
import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
  scrubUrl,
} from '@auction-ng/shared';
import { noteDatabaseBusy } from './stall-watch';

// Error reporting (Sentry, owner-approved 2026-12-14). Errors only: no
// performance tracing, so nothing is added to the bid path. Off unless
// SENTRY_SERVER_DSN is set, and always off in tests. Every event passes the
// shared scrubber, so personal data and secrets never leave the server.
let enabled = false;

export function startErrorReporting(service: 'api' | 'realtime' | 'worker') {
  const dsn = process.env.SENTRY_SERVER_DSN;
  if (!dsn || process.env.NODE_ENV === 'test') return false;
  Sentry.init({
    dsn,
    ...errorReportDefaults,
    environment: process.env.DEPLOYMENT_ENV || 'production',
    release: process.env.SENTRY_RELEASE || undefined,
    // Errors only: no tracer and no load-time module hooks.
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    initialScope: { tags: { service } },
    beforeSend: (event) => scrubErrorEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
  enabled = true;
  return true;
}

/**
 * One safe line for the server log, which staff read in Engineering › System
 * logs: what failed and the kind of error. Never the error's message, which
 * can hold names, emails or query values.
 */
export function errorLogLine(
  error: unknown,
  context: { method?: string; url?: string } = {},
) {
  const named = error instanceof Error ? error.name : typeof error;
  const code =
    typeof error === 'object' && error && 'code' in error ? error.code : '';
  return [
    'Request error:',
    context.method ?? '',
    context.url ? scrubUrl(context.url).slice(0, 200) : '',
    `(${named.slice(0, 80)}${
      typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)
        ? ' ' + code
        : ''
    })`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Reports an unexpected error; never throws, never blocks the caller. */
export function reportError(
  error: unknown,
  context: { method?: string; url?: string; job?: string } = {},
) {
  try {
    if (context.url && process.env.NODE_ENV !== 'test') {
      console.error(errorLogLine(error, context));
      // P2028: no connection came free in time. Say what was holding them.
      if (
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === 'P2028'
      )
        noteDatabaseBusy();
    }
  } catch {
    // Logging must never break the request that failed.
  }
  if (!enabled) return;
  try {
    Sentry.withScope((scope) => {
      if (context.method) scope.setTag('method', context.method);
      if (context.url)
        scope.setTag('route', scrubUrl(context.url).slice(0, 200));
      if (context.job) scope.setTag('job', context.job);
      Sentry.captureException(error);
    });
  } catch {
    // Reporting must never break the request or job that failed.
  }
}

/** Sends anything queued before the process stops (bounded). */
export async function flushErrorReports(timeoutMs = 2000) {
  if (enabled) await Sentry.flush(timeoutMs).catch(() => false);
}
