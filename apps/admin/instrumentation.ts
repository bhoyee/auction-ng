import type { Instrumentation } from 'next';
import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
} from '@auction-ng/shared/error-report-scrub';

// Server-side errors in pages and route handlers (Sentry, 2026-12-14).
// Errors only; off unless NEXT_PUBLIC_SENTRY_STAFF_DSN is set at build time.
const dsn = process.env.NEXT_PUBLIC_SENTRY_STAFF_DSN;

export async function register() {
  if (!dsn || process.env.NEXT_RUNTIME !== 'nodejs') return;
  const Sentry = await import('@sentry/nextjs');
  Sentry.init({
    dsn,
    ...errorReportDefaults,
    environment: process.env.DEPLOYMENT_ENV || 'production',
    enableOpenTelemetrySetup: false,
    beforeSend: (event) => scrubErrorEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
}

export const onRequestError: Instrumentation.onRequestError = async (
  ...args
) => {
  if (!dsn || process.env.NEXT_RUNTIME !== 'nodejs') return;
  const Sentry = await import('@sentry/nextjs');
  Sentry.captureRequestError(...args);
};
