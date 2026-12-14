import type { ComponentType } from 'react';
import * as Sentry from '@sentry/react-native';
import {
  errorReportDefaults,
  scrubBreadcrumb,
  scrubErrorEvent,
} from '@auction-ng/shared/error-report-scrub';

// Error reporting (Sentry, owner-approved 2026-12-14): JavaScript errors and
// native crashes from installed apps. Errors only: no tracing, screenshots,
// view hierarchy or touch recording. Off in development and unless the build
// sets EXPO_PUBLIC_SENTRY_DSN. Every event passes the shared scrubber, and
// only the buyer's internal id is attached.
const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
const enabled = !!dsn && !__DEV__;

if (enabled)
  Sentry.init({
    dsn,
    ...errorReportDefaults,
    environment: process.env.EXPO_PUBLIC_APP_ENV || 'production',
    enableNativeCrashHandling: true,
    enableAutoSessionTracking: true,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableUserInteractionTracing: false,
    beforeSend: (event) => scrubErrorEvent(event),
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });

/** Wraps the root so uncaught render errors are reported too. */
export function withErrorReporting<P extends object>(
  Root: ComponentType<P>,
): ComponentType<P> {
  return enabled ? Sentry.wrap(Root) : Root;
}

/** Links later reports to the signed-in buyer's internal id only. */
export function setReportedUser(id: string | undefined) {
  if (enabled) Sentry.setUser(id ? { id } : null);
}

/** Reports a caught error that still needs attention; never throws. */
export function reportAppError(error: unknown) {
  if (!enabled) return;
  try {
    Sentry.captureException(error);
  } catch {
    // Reporting must never break the screen that failed.
  }
}
