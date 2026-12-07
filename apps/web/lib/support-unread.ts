'use client';
import { useEffect, useState } from 'react';
import { apiUrl, useBuyer } from './session';

/** Fired by the chat after the buyer reads replies, to clear the badge. */
export const SUPPORT_READ = 'auction-ng-support-read';

/**
 * Support replies the buyer hasn't read, for the red count on "Need help?"
 * and Customer service (2026-12-07). Plain fetch, no schema library: this
 * runs in the shell on every page, so it stays tiny.
 */
export function useSupportUnread() {
  const { tokens, deviceId } = useBuyer();
  const userId = tokens?.user.role === 'buyer' ? tokens.user.id : undefined;
  const accessToken = tokens?.accessToken;
  const [snapshot, setSnapshot] = useState<{ userId: string; count: number }>();
  useEffect(() => {
    let active = true;
    setSnapshot(undefined);
    if (!userId || !accessToken || !deviceId) return;
    const refresh = async () => {
      if (document.visibilityState === 'hidden' || !navigator.onLine) return;
      try {
        const response = await fetch(new URL('/support/unread', apiUrl), {
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'X-Device-Id': deviceId,
          },
          signal: AbortSignal.timeout(10000),
        });
        const body: unknown = response.ok ? await response.json() : undefined;
        const count =
          body && typeof body === 'object' && 'total' in body
            ? body.total
            : undefined;
        if (active && typeof count === 'number' && Number.isSafeInteger(count))
          setSnapshot({ userId, count });
      } catch {
        /* The badge is a hint; it stays as it was until the next refresh. */
      }
    };
    const refreshNow = () => void refresh();
    void refresh();
    // A reply should show within half a minute on any page.
    const interval = window.setInterval(refreshNow, 20000);
    window.addEventListener(SUPPORT_READ, refreshNow);
    window.addEventListener('focus', refreshNow);
    window.addEventListener('online', refreshNow);
    document.addEventListener('visibilitychange', refreshNow);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener(SUPPORT_READ, refreshNow);
      window.removeEventListener('focus', refreshNow);
      window.removeEventListener('online', refreshNow);
      document.removeEventListener('visibilitychange', refreshNow);
    };
  }, [userId, accessToken, deviceId]);
  return userId && snapshot?.userId === userId ? snapshot.count : undefined;
}
