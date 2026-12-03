'use client';
import { useEffect, useState } from 'react';
import { Button } from '@auction-ng/ui/web/button';
import { STAFF_BUILD } from './staff-version-label';

/** Ask the open page to check for a newer deploy straight away. */
export const STAFF_VERSION_CHECK = 'giddydeal:staff-version-check';
const EVERY = 2 * 60_000;

/**
 * Something failed that wasn't an answer from the API (no connection, an
 * answer this page can't read, or code it can't load): after a deploy that
 * usually means this page is older than the server, so check now.
 */
export function askStaffVersionCheck() {
  window.dispatchEvent(new Event(STAFF_VERSION_CHECK));
}
/** Old code asking for a file the new deploy no longer has. */
const missingCode = (reason: unknown) =>
  reason instanceof Error &&
  (reason.name === 'ChunkLoadError' ||
    /Loading (CSS )?chunk|dynamically imported module|Importing a module script failed/i.test(
      reason.message,
    ));

/**
 * After a deploy, an open staff tab still runs the old code and can't read
 * new answers from the API. This notices the newer build and offers a reload
 * (2026-12-02), instead of leaving "could not be confirmed" errors.
 */
export function useStaffVersion() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let active = true;
    let last = 0;
    const check = async () => {
      // At most one check every 10 seconds, however many errors ask.
      if (!active || Date.now() - last < 10_000 || !navigator.onLine) return;
      last = Date.now();
      try {
        const response = await fetch('/api/version', { cache: 'no-store' });
        if (!response.ok) return;
        const body = (await response.json()) as { version?: unknown };
        if (
          active &&
          typeof body.version === 'string' &&
          body.version !== STAFF_BUILD
        )
          setStale(true);
      } catch {
        // Offline or mid-restart: try again later.
      }
    };
    const quiet = () => {
      if (!document.hidden) void check();
    };
    const timer = setInterval(quiet, EVERY);
    // A freshly opened page checks once it has settled (owner report
    // 2026-12-03: no reload bar after a deploy, only "offline").
    const first = setTimeout(quiet, 3_000);
    const failed = (event: ErrorEvent | PromiseRejectionEvent) => {
      if (missingCode('reason' in event ? event.reason : event.error)) quiet();
    };
    window.addEventListener('error', failed);
    window.addEventListener('unhandledrejection', failed);
    window.addEventListener('focus', quiet);
    window.addEventListener('online', quiet);
    window.addEventListener(STAFF_VERSION_CHECK, quiet);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(first);
      window.removeEventListener('error', failed);
      window.removeEventListener('unhandledrejection', failed);
      window.removeEventListener('focus', quiet);
      window.removeEventListener('online', quiet);
      window.removeEventListener(STAFF_VERSION_CHECK, quiet);
    };
  }, []);
  return stale;
}

export function StaffVersionBanner({ stale }: { stale: boolean }) {
  if (!stale) return null;
  return (
    <div className="lv-staff-version" role="status">
      <p>
        <strong>A new version of the staff portal is ready.</strong> Reload to
        keep working; anything you have already saved stays saved.
      </p>
      <Button size="small" onClick={() => window.location.reload()}>
        Reload now
      </Button>
    </div>
  );
}
