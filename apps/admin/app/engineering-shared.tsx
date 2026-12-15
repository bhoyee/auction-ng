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
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  RefreshCw,
} from '@auction-ng/ui/web/icons';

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
 * One page of a list that refreshes itself without a loading flash. A failed
 * silent refresh keeps the last result; a new filter or page never shows rows
 * from the one before.
 */
export function useSilentPage<T extends { nextCursor: string | null }>({
  read,
  filters,
  everyMs,
  credentials,
  onUnauthorized,
}: {
  read: (cursor: string | undefined) => Promise<T>;
  /** Changes whenever a filter does; returns the list to its first page. */
  filters: string;
  everyMs: number;
  credentials: EngineeringCredentials;
  onUnauthorized: (token: string) => void;
}) {
  const [position, setPosition] = useState<{
    filters: string;
    cursors: string[];
  }>({ filters, cursors: [] });
  const cursors = position.filters === filters ? position.cursors : [];
  const cursor = cursors.at(-1);
  const scope = `${filters}\n${cursor ?? ''}`;
  const [loaded, setLoaded] = useState<{ scope: string; data: T }>();
  const [failure, setFailure] = useState<{
    scope: string;
    kind: 'forbidden' | 'error';
  }>();
  const [refreshing, setRefreshing] = useState(false);
  const reader = useRef(read);
  reader.current = read;
  const request = useRef(0);
  const { accessToken } = credentials;

  const load = useCallback(
    async (manual: boolean) => {
      const id = ++request.current;
      if (manual) setRefreshing(true);
      try {
        const data = await reader.current(cursor);
        if (request.current !== id) return;
        setLoaded({ scope, data });
        setFailure(undefined);
      } catch (error) {
        if (request.current !== id) return;
        const status =
          typeof error === 'object' && error && 'status' in error
            ? error.status
            : undefined;
        if (status === 401) onUnauthorized(accessToken);
        setFailure({ scope, kind: status === 403 ? 'forbidden' : 'error' });
      } finally {
        // A newer request also ends this button's waiting state.
        if (manual || request.current === id) setRefreshing(false);
      }
    },
    [scope, cursor, accessToken, onUnauthorized],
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
      // Ignore an answer for the page or filter just left.
      request.current++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load, everyMs]);

  const data = loaded?.scope === scope ? loaded.data : undefined;
  return {
    data,
    failed: failure?.scope === scope ? failure.kind : undefined,
    refreshing,
    refresh: () => void load(true),
    page: cursors.length + 1,
    older: () => {
      const next = data?.nextCursor;
      if (next) setPosition({ filters, cursors: [...cursors, next] });
    },
    newer: () => setPosition({ filters, cursors: cursors.slice(0, -1) }),
  };
}
type SilentPage = {
  failed?: 'forbidden' | 'error';
  refreshing: boolean;
  refresh: () => void;
  page: number;
  older: () => void;
  newer: () => void;
  data?: { nextCursor: string | null };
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
  list: SilentPage;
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

export function EngineeringPager({ list }: { list: SilentPage }) {
  if (list.page === 1 && !list.data?.nextCursor) return null;
  return (
    <nav className="lv-eng-pager" aria-label="Pages">
      <Button
        variant="secondary"
        onClick={list.newer}
        disabled={list.page === 1}
      >
        <ChevronLeft size={16} aria-hidden="true" /> Newer
      </Button>
      <span>Page {list.page}</span>
      <Button
        variant="secondary"
        onClick={list.older}
        disabled={!list.data?.nextCursor}
      >
        Older <ChevronRight size={16} aria-hidden="true" />
      </Button>
    </nav>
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
