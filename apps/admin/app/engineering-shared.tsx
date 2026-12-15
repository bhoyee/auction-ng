'use client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@auction-ng/ui/web/button';
import {
  StaffHeading,
  StaffMessage,
} from '@auction-ng/ui/web/staff-dashboard-view';
import { Clock, RefreshCw } from '@auction-ng/ui/web/icons';
import { appendOlder, mergeNewest, type SilentRow } from '../lib/silent-list';

// Shared by the Engineering list pages (2026-12-15).
export type EngineeringCredentials = {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
};

export const lagosMoment = (iso: string) =>
  new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
export const lagosClock = (iso: string) =>
  new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso));

/**
 * A list that refreshes its newest rows without a loading flash and loads
 * older ones on request. A failed refresh keeps the rows; a new filter never
 * shows rows from the one before.
 */
export function useSilentList<
  Row extends SilentRow,
  Page extends { items: Row[]; nextCursor: string | null },
>({
  read,
  filters,
  everyMs,
  credentials,
  onUnauthorized,
}: {
  read: (cursor: string | undefined) => Promise<Page>;
  /** Changes whenever a filter does; starts the list again. */
  filters: string;
  everyMs: number;
  credentials: EngineeringCredentials;
  onUnauthorized: (token: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ filters: string; data: Page }>();
  const [failure, setFailure] = useState<{
    filters: string;
    kind: 'forbidden' | 'error';
  }>();
  const [refreshing, setRefreshing] = useState(false);
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed'>('idle');
  const reader = useRef(read);
  reader.current = read;
  // Answers for an earlier filter, or a refresh already replaced, are ignored.
  const request = useRef(0);
  const olderRequest = useRef(0);
  const { accessToken } = credentials;

  const fail = useCallback(
    (error: unknown) => {
      const status =
        typeof error === 'object' && error && 'status' in error
          ? error.status
          : undefined;
      if (status === 401) onUnauthorized(accessToken);
      return status === 403 ? ('forbidden' as const) : ('error' as const);
    },
    [accessToken, onUnauthorized],
  );

  const load = useCallback(
    async (manual: boolean) => {
      const id = ++request.current;
      if (manual) setRefreshing(true);
      try {
        const fresh = await reader.current(undefined);
        if (request.current !== id) return;
        setLoaded((current) => ({
          filters,
          data:
            current?.filters === filters
              ? mergeNewest(current.data, fresh)
              : fresh,
        }));
        setFailure(undefined);
      } catch (error) {
        if (request.current !== id) return;
        setFailure({ filters, kind: fail(error) });
      } finally {
        // A newer request also ends this button's waiting state.
        if (manual || request.current === id) setRefreshing(false);
      }
    },
    [filters, fail],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine) void load(false);
    }, everyMs);
    const visible = () => {
      if (!document.hidden) void load(false);
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      request.current++;
      olderRequest.current++;
      setOlder('idle');
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load, everyMs]);

  const data = loaded?.filters === filters ? loaded.data : undefined;
  const cursor = data?.nextCursor;
  const loadOlder = useCallback(async () => {
    if (!cursor) return;
    const id = ++olderRequest.current;
    setOlder('loading');
    try {
      const next = await reader.current(cursor);
      if (olderRequest.current !== id) return;
      setLoaded((current) =>
        // A refresh may have started the list again meanwhile.
        current?.filters === filters && current.data.nextCursor === cursor
          ? { filters, data: appendOlder(current.data, next) }
          : current,
      );
      setOlder('idle');
    } catch (error) {
      if (olderRequest.current !== id) return;
      fail(error);
      setOlder('failed');
    }
  }, [cursor, filters, fail]);

  return {
    data,
    failed: failure?.filters === filters ? failure.kind : undefined,
    refreshing,
    refresh: () => void load(true),
    older,
    loadOlder,
  };
}
type SilentList = {
  failed?: 'forbidden' | 'error';
  refreshing: boolean;
  refresh: () => void;
  older: 'idle' | 'loading' | 'failed';
  loadOlder: () => Promise<void>;
  data?: { items: readonly unknown[]; nextCursor: string | null };
};

export function EngineeringHeading({
  title,
  description,
  every,
  list,
  online,
}: {
  title: string;
  description: string;
  every: string;
  list: SilentList;
  online: boolean;
}) {
  return (
    <StaffHeading title={title} description={description}>
      <span className="lv-sh-auto">
        <Clock size={16} aria-hidden="true" />
        Updates every {every}
      </span>
      <Button
        variant="secondary"
        onClick={list.refresh}
        disabled={list.refreshing || !online}
        aria-label="Refresh now"
      >
        <RefreshCw
          size={16}
          aria-hidden="true"
          className={list.refreshing ? 'lv-sh-spin' : undefined}
        />
        {list.refreshing ? 'Checking…' : 'Refresh'}
      </Button>
    </StaffHeading>
  );
}

/** What to show before any rows have loaded. */
export function EngineeringWaiting({
  name,
  failed,
  online,
}: {
  name: string;
  failed?: 'forbidden' | 'error';
  online: boolean;
}) {
  if (failed === 'forbidden')
    return (
      <StaffMessage>
        You do not have permission to see {name}. Ask an admin to give your role
        “See system health, logs and backups”.
      </StaffMessage>
    );
  if (!online)
    return (
      <StaffMessage tone="warning">
        You are offline. This page will load when you reconnect.
      </StaffMessage>
    );
  if (failed)
    return (
      <StaffMessage>
        This page could not be loaded. Check your connection, then press
        Refresh.
      </StaffMessage>
    );
  return (
    <div className="lv-eng-loading" aria-busy="true" aria-label="Loading">
      {Array.from({ length: 6 }, (_, i) => (
        <div className="lv-sh-skeleton" key={i} />
      ))}
    </div>
  );
}

/** How fresh the rows are, in words; nothing is ever shown as newer. */
export function EngineeringFreshness({
  collectedAt,
  source = 'Last updated by the server',
  failed,
  online,
}: {
  collectedAt: string | null;
  source?: string;
  failed?: 'forbidden' | 'error';
  online: boolean;
}) {
  return (
    <p className="lv-sh-muted">
      {collectedAt && `${source} ${lagosClock(collectedAt)}`}
      {failed && ' · the latest refresh failed, showing the last results'}
      {!online && ' · you are offline'}
    </p>
  );
}

/**
 * Wraps the rows: a scrolling panel on wide screens, the page itself on
 * phones. Older rows load shortly before the end comes into view.
 */
export function EngineeringScroll({
  list,
  label,
  end,
  children,
}: {
  list: SilentList;
  label: string;
  /** Shown after the last row, such as how long entries are kept. */
  end: string;
  children: ReactNode;
}) {
  const last = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { older, loadOlder } = list;
  const more = !!list.data?.nextCursor;
  useEffect(() => {
    const target = last.current;
    // After a failure only the button tries again, never a loop.
    if (!target || !more || older !== 'idle') return;
    const scrolls =
      !!box.current && getComputedStyle(box.current).overflowY === 'auto';
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadOlder();
      },
      { root: scrolls ? box.current : null, rootMargin: '0px 0px 300px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [more, older, loadOlder]);
  return (
    <div
      className="lv-eng-scroll"
      ref={box}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
      <div className="lv-eng-end" ref={last} role="status">
        {older === 'failed' ? (
          <>
            Older entries could not be loaded.{' '}
            <Button variant="secondary" onClick={() => void loadOlder()}>
              Try again
            </Button>
          </>
        ) : more ? (
          'Loading older entries…'
        ) : (
          end
        )}
      </div>
    </div>
  );
}

export function EngineeringPill({
  tone,
  children,
}: {
  tone: 'ok' | 'warning' | 'down' | 'off';
  children: ReactNode;
}) {
  return (
    <span className={`lv-sh-pill lv-sh-pill--${tone}`}>
      <span className="lv-sh-dot" aria-hidden="true" />
      {children}
    </span>
  );
}
