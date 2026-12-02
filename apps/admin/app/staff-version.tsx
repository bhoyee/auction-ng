'use client';
import { useEffect, useState } from 'react';
import { Button } from '@auction-ng/ui/web/button';
import { STAFF_BUILD } from './staff-version-label';

/** Ask the open page to check for a newer deploy straight away. */
export const STAFF_VERSION_CHECK = 'giddydeal:staff-version-check';
const EVERY = 2 * 60_000;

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
    window.addEventListener('focus', quiet);
    window.addEventListener('online', quiet);
    window.addEventListener(STAFF_VERSION_CHECK, quiet);
    return () => {
      active = false;
      clearInterval(timer);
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
