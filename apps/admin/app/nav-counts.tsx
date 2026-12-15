'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { overviewRange, type OverviewResponse } from '@auction-ng/shared';
import { ApiError } from '@auction-ng/api-client/auth';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { createRefundsPayoutsClient } from '@auction-ng/api-client/refunds-payouts';
import { oneAtATime } from '../lib/one-at-a-time';

const REFRESH_EVENTS = ['giddydeal:staff-refresh', 'focus', 'online'] as const;
/** Sent by Refunds and payouts after every approve, reject or other action. */
export const QUEUE_CHANGED_EVENT = 'giddydeal:refunds-payouts-changed';

type Row = { label: string; value: number };

/**
 * Sidebar work counters (pickup desk, lots, refunds). They used to be drawn
 * by the Overview page, so they vanished on every other page; the workspace
 * now keeps them on every page.
 */
export function NavCounts({
  apiUrl,
  accessToken,
  deviceId,
  enabled,
  queueEnabled,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  /** Needs `dashboard.view`, like the Overview's Needs attention list. */
  enabled: boolean;
  /** Can read the whole Refunds and payouts queue. */
  queueEnabled: boolean;
}) {
  const [rows, setRows] = useState<Row[]>();
  const [demo, setDemo] = useState(false);
  // Refunds and payouts waiting for approval, straight from the queue, so the
  // badge matches its Waiting for approval tab (refunds and payouts alike).
  const [waiting, setWaiting] = useState<number>();
  useEffect(() => {
    if (!queueEnabled) return;
    let active = true;
    const client = createRefundsPayoutsClient(apiUrl, {
      accessToken,
      deviceId,
    });
    const read = oneAtATime(async () => {
      if (document.hidden || !navigator.onLine) return;
      await client
        .list({ limit: 1 })
        .then((page) => {
          if (active) setWaiting(page.counts.waiting);
        })
        .catch((cause: unknown) => {
          if (cause instanceof ApiError && cause.status === 401)
            window.dispatchEvent(new Event('giddydeal:staff-unauthorized'));
        });
    });
    void read();
    const timer = setInterval(read, 60000);
    const events = [...REFRESH_EVENTS, QUEUE_CHANGED_EVENT];
    for (const event of events) window.addEventListener(event, read);
    return () => {
      active = false;
      clearInterval(timer);
      for (const event of events) window.removeEventListener(event, read);
    };
  }, [apiUrl, accessToken, deviceId, queueEnabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const client = createStaffAdminClient(apiUrl, { accessToken, deviceId });
    const read = oneAtATime(async () => {
      if (document.hidden || !navigator.onLine) return;
      await client
        .overviewWidget('attention', {
          ...overviewRange('30'),
          compare: 'none',
          grain: 'day',
        })
        .then((value: OverviewResponse) => {
          if (!active) return;
          setRows(value.data?.rows ?? []);
          setDemo(value.mode === 'demo');
        })
        .catch((cause: unknown) => {
          // Keep the last confirmed counts; a signed-out answer goes to the
          // session watchdog.
          if (cause instanceof ApiError && cause.status === 401)
            window.dispatchEvent(new Event('giddydeal:staff-unauthorized'));
        });
    });
    void read();
    const timer = setInterval(read, 60000);
    for (const event of REFRESH_EVENTS) window.addEventListener(event, read);
    return () => {
      active = false;
      clearInterval(timer);
      for (const event of REFRESH_EVENTS)
        window.removeEventListener(event, read);
    };
  }, [apiUrl, accessToken, deviceId, enabled]);

  // The sidebar slots exist once the shell has rendered.
  const [, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!rows && waiting === undefined) return null;
  const value = (label: string) =>
    rows?.find((row) => row.label === label)?.value ?? 0;
  const overdue = value('Overdue pickups');
  const prepare = value('Items to prepare for pickup');
  const prefix = demo ? 'Demo · ' : '';
  const badges = [
    {
      id: 'overview-count-pickup-desk',
      count: overdue + prepare,
      danger: overdue > 0,
      title: `${prefix}${overdue} overdue, ${prepare} to prepare`,
    },
    {
      id: 'overview-count-lots',
      count: value('Draft lots to publish'),
      danger: false,
      title: `${prefix}Draft lots to publish`,
    },
    {
      id: 'overview-count-refunds-and-payouts',
      count: waiting ?? 0,
      danger: false,
      title: `${waiting ?? 0} waiting for approval`,
    },
  ];
  return (
    <>
      {badges.map(({ id, count, danger, title }) => {
        const target =
          typeof document === 'undefined' ? null : document.getElementById(id);
        return target && count > 0
          ? createPortal(
              <b className={danger ? 'is-danger' : undefined} title={title}>
                {count > 99 ? '99+' : count}
              </b>,
              target,
              id,
            )
          : null;
      })}
    </>
  );
}
