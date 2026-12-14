import {
  init,
  captureException,
  dedupeIntegration,
  linkedErrorsIntegration,
  httpContextIntegration,
} from '@sentry/nextjs';
import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
} from '@auction-ng/shared/error-report-scrub';

// Loaded only after the first browser error, so the SDK and the scrubber stay
// out of every page's first-load JavaScript. Named imports let the bundler
// drop tracing, replay and the rest of the SDK.
export function startSentry(dsn: string) {
  init({
    dsn,
    ...errorReportDefaults,
    environment: process.env.NODE_ENV,
    // Errors only: no tracing, replay or extra browser integrations.
    defaultIntegrations: false,
    integrations: [
      dedupeIntegration(),
      linkedErrorsIntegration(),
      httpContextIntegration(),
    ],
    beforeSend: (event) => scrubErrorEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
  return captureException;
}
