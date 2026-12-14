// Error reporting (Sentry, owner-approved 2026-12-14). The browser downloads
// the Sentry code and the scrubber only when an error actually happens, so
// normal page loads carry almost no extra JavaScript (first-load budget,
// AGENTS.md §7). Off unless NEXT_PUBLIC_SENTRY_STAFF_DSN is set at build time.
const dsn = process.env.NEXT_PUBLIC_SENTRY_STAFF_DSN;
let capture: Promise<(error: unknown) => unknown> | undefined;

/** Reports an unexpected client error; never throws. */
export function reportClientError(error: unknown) {
  if (!dsn || typeof window === 'undefined') return;
  capture ??= import('./sentry-sdk').then((sdk) => sdk.startSentry(dsn));
  capture.then((send) => send(error)).catch(() => undefined);
}

/** Catches uncaught errors, including React's uncaught render errors. */
export function listenForClientErrors() {
  if (!dsn || typeof window === 'undefined') return;
  addEventListener('error', (event) =>
    reportClientError(event.error ?? event.message),
  );
  addEventListener('unhandledrejection', (event) =>
    reportClientError(event.reason),
  );
}
