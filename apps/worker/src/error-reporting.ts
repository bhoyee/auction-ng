import * as Sentry from '@sentry/node';
import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
  scrubUrl,
} from '@auction-ng/shared';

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

/** Reports an unexpected error; never throws, never blocks the caller. */
export function reportError(
  error: unknown,
  context: { method?: string; url?: string; job?: string } = {},
) {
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

// A job that keeps failing (for example while the API restarts) is reported
// at most once per 10 minutes per queue, so retries every minute cannot use
// up the free plan's monthly allowance.
const lastJobReport = new Map<string, number>();
export function reportJobFailure(queue: string, error: unknown) {
  const now = Date.now();
  if ((lastJobReport.get(queue) ?? 0) > now - 10 * 60_000) return;
  lastJobReport.set(queue, now);
  reportError(error, { job: queue });
}
