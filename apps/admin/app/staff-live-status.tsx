'use client';
import { useEffect, useMemo, useState } from 'react';
import { overviewRange } from '@auction-ng/shared';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';

/** Overview shares the numbers it already loads, so nothing is fetched twice. */
export const STAFF_LIVE_STATUS = 'giddydeal:live-status';
export type StaffLiveStatusValue = {
  live: number;
  hour: number;
  demo: boolean;
};
export function shareLiveStatus(value: StaffLiveStatusValue) {
  window.dispatchEvent(new CustomEvent(STAFF_LIVE_STATUS, { detail: value }));
}

/**
 * "N lots live · N end in the next hour" in the top bar of every staff page
 * (owner, 2026-12-02), for staff who can see auctions. Overview and Live
 * monitor used to add it themselves, so other pages had a different header.
 */
export function StaffLiveStatus({
  apiUrl,
  accessToken,
  deviceId,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
}) {
  const client = useMemo(
    () => createStaffAdminClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [value, setValue] = useState<StaffLiveStatusValue>();
  useEffect(() => {
    let active = true;
    let shared = 0;
    const take = (event: Event) => {
      const detail = (event as CustomEvent<StaffLiveStatusValue>).detail;
      if (!detail) return;
      shared = Date.now();
      setValue(detail);
    };
    const read = () => {
      // Overview already keeps these numbers fresh while it is open.
      if (Date.now() - shared < 20_000) return;
      if (document.hidden || !navigator.onLine) return;
      client
        .overviewWidget('live', {
          ...overviewRange('30'),
          compare: 'none',
          grain: 'day',
        })
        .then((r) => {
          if (!active || !r.data) return;
          setValue({
            live: r.data.rows[0]?.value ?? 0,
            hour: r.data.rows[1]?.value ?? 0,
            demo: r.mode === 'demo',
          });
        })
        // Keep the last numbers on a missed refresh; it retries shortly.
        .catch(() => undefined);
    };
    window.addEventListener(STAFF_LIVE_STATUS, take);
    // First read a moment after load, so an open Overview can share first.
    const first = setTimeout(read, 1500);
    const timer = setInterval(read, 15_000);
    window.addEventListener('online', read);
    return () => {
      active = false;
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener(STAFF_LIVE_STATUS, take);
      window.removeEventListener('online', read);
    };
  }, [client]);
  if (!value) return null;
  return (
    <span className="lv-admin-top-live" role="status">
      {value.demo ? 'Demo · ' : ''}
      <span className="lv-top-live-full">
        {value.live.toLocaleString('en-NG')} lots live ·{' '}
        {value.hour.toLocaleString('en-NG')} end in the next hour
      </span>
      {/* Shorter on medium screens, where the top bar is narrower. */}
      <span className="lv-top-live-short" aria-hidden="true">
        {value.live.toLocaleString('en-NG')} live ·{' '}
        {value.hour.toLocaleString('en-NG')} in 1 h
      </span>
    </span>
  );
}
