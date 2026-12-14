import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
} from '@auction-ng/shared/error-report-scrub';

// Error reporting (Sentry, owner-approved 2026-12-14). The browser downloads
// the Sentry code only when an error actually happens, so normal page loads
// carry no extra JavaScript (first-load budget, AGENTS.md §7). Off unless
// NEXT_PUBLIC_SENTRY_STAFF_DSN is set at build time.
const dsn = process.env.NEXT_PUBLIC_SENTRY_STAFF_DSN;
type Sdk = typeof import('./sentry-sdk');
let sdk: Promise<Sdk> | undefined;

function load() {
  sdk ??= import('./sentry-sdk').then((Sentry) => {
    Sentry.init({
      dsn,
      ...errorReportDefaults,
      environment: process.env.NODE_ENV,
      // Errors only: no tracing, replay or extra browser integrations.
      defaultIntegrations: false,
      integrations: [
        Sentry.dedupeIntegration(),
        Sentry.linkedErrorsIntegration(),
        Sentry.httpContextIntegration(),
      ],
      beforeSend: (event) => scrubErrorEvent(event),
      beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
    });
    return Sentry;
  });
  return sdk;
}

/** Reports an unexpected client error; never throws. */
export function reportClientError(error: unknown) {
  if (!dsn || typeof window === 'undefined') return;
  load()
    .then((Sentry) => Sentry.captureException(error))
    .catch(() => undefined);
}

let listening = false;
/** Catches uncaught errors, including React's uncaught render errors. */
export function listenForClientErrors() {
  if (!dsn || listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('error', (event) =>
    reportClientError(event.error ?? event.message),
  );
  window.addEventListener('unhandledrejection', (event) =>
    reportClientError(event.reason),
  );
}
