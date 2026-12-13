'use client';
import { useEffect, useRef, useState } from 'react';
import {
  readComingSoonDeals,
  readUpcomingDeals,
} from '@auction-ng/api-client/prebids';
type CataloguePage = Awaited<ReturnType<typeof readUpcomingDeals>>;
import { CalendarClock, Search } from '@auction-ng/ui/web/icons';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { BuyerGrid } from '@auction-ng/ui/web/buyer-grids';
import { UpcomingCard } from '@auction-ng/ui/web/upcoming';
import { Button } from '@auction-ng/ui/web/button';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { Toast } from '@auction-ng/ui/web/toast';
import { apiUrl } from '../lib/session';
import { useServerClock } from '../lib/server-clock';
export function UpcomingDeals({ initial }: { initial?: CataloguePage }) {
  const [page, setPage] = useState(initial),
    [cursor, setCursor] = useState<string>(),
    [history, setHistory] = useState<(string | undefined)[]>([]),
    [error, setError] = useState(false),
    // Quiet background refresh: keep what is shown, note it is reconnecting.
    [stale, setStale] = useState(false),
    [version, setVersion] = useState(0),
    // Upcoming search (2026-12-13): name, brand or lot number.
    [query, setQuery] = useState(''),
    [term, setTerm] = useState('');
  const now = useServerClock();
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = query.trim();
      if (next === term) return;
      setTerm(next);
      setCursor(undefined);
      setHistory([]);
      setPage(undefined);
    }, 350);
    return () => clearTimeout(timer);
  }, [query, term]);
  const shown = useRef(page);
  shown.current = page;
  useEffect(() => {
    let active = true,
      busy = false;
    const read = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const next = await readUpcomingDeals(apiUrl, cursor, term);
        if (active) {
          setPage(next);
          setError(false);
          setStale(false);
        }
      } catch {
        if (!active) return;
        // Only an empty page shows the error; otherwise keep the deals shown.
        if (shown.current) setStale(true);
        else setError(true);
      } finally {
        busy = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), 5000);
    window.addEventListener('focus', read);
    window.addEventListener('online', read);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('online', read);
    };
  }, [cursor, version, term]);
  return (
    <BuyerPage
      title="UPCOMING DEALS"
      headingStyle="deals"
      headingIcon={<CalendarClock aria-hidden="true" strokeWidth={1.5} />}
      description="See what’s launching next. Set a private pre-bid limit or come back when bidding opens."
    >
      <label className="agn-upcoming-search">
        <Search size={20} aria-hidden="true" />
        <span className="agn-sr-only">Search upcoming deals</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by item or brand"
          maxLength={120}
          autoComplete="off"
        />
      </label>
      {stale && page && (
        <p className="agn-deals-status" role="status">
          Reconnecting… showing the latest deals we have.
        </p>
      )}
      {error && !page && (
        <Toast tone="error" onClose={() => setError(false)}>
          Upcoming deals could not be refreshed.{' '}
          <Button
            variant="secondary"
            size="small"
            onClick={() => setVersion((v) => v + 1)}
          >
            Retry
          </Button>
        </Toast>
      )}
      {!page && !error && <p role="status">Loading upcoming deals…</p>}
      {page?.items.length === 0 && term && (
        <EmptyState title={`No scheduled deals match “${term}”`}>
          Try another word or the brand name.{' '}
          <a href={`/search?${new URLSearchParams({ q: term })}`}>
            Search live deals
          </a>
        </EmptyState>
      )}
      {page?.items.length === 0 && !term && (
        <EmptyState title="More deals are on the way">
          Scheduled deals will appear here before bidding opens.{' '}
          <a href="/deals">Browse live deals</a>
        </EmptyState>
      )}
      {page && (
        <BuyerGrid>
          {page.items.map((lot) => (
            <UpcomingCard key={lot.id} lot={lot} serverNow={now} />
          ))}
        </BuyerGrid>
      )}
      <ComingSoonDeals now={now} term={term} />
      {page && (
        <div className="agn-prebid-actions">
          <Button
            variant="secondary"
            disabled={!history.length}
            onClick={() => {
              setCursor(history.at(-1));
              setHistory((h) => h.slice(0, -1));
              setPage(undefined);
            }}
          >
            Previous
          </Button>
          <Button
            disabled={!page.nextCursor}
            onClick={() => {
              setHistory((h) => [...h, cursor]);
              setCursor(page.nextCursor ?? undefined);
              setPage(undefined);
            }}
          >
            Next
          </Button>
        </div>
      )}
    </BuyerPage>
  );
}

/**
 * Lots announced without a date (owner decision 2026-11-14): buyers can view
 * and watch them; pre-bids open once staff set a go-live time.
 */
function ComingSoonDeals({ now, term }: { now: number; term: string }) {
  const [page, setPage] = useState<CataloguePage>();
  // Extra pages from "Show more"; the first page refreshes quietly.
  const [more, setMore] = useState<CataloguePage['items']>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedMore = useRef(false);
  useEffect(() => {
    let active = true;
    // A new search starts the list again.
    loadedMore.current = false;
    setMore([]);
    setPage(undefined);
    const read = () => {
      if (document.hidden) return;
      readComingSoonDeals(apiUrl, undefined, 24, term)
        .then((first) => {
          if (!active) return;
          setPage(first);
          if (!loadedMore.current) setNext(first.nextCursor);
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 30000);
    window.addEventListener('focus', read);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
    };
  }, [term]);
  if (!page?.items.length) return null;
  return (
    <section aria-labelledby="coming-soon-title">
      <h2 id="coming-soon-title" className="agn-upcoming-section-title">
        Date to be announced
      </h2>
      <p className="agn-upcoming-section-note">
        Watch these and we’ll remind you just before bidding starts.
      </p>
      <BuyerGrid>
        {[
          ...page.items,
          ...more.filter((m) => !page.items.some((p) => p.id === m.id)),
        ].map((lot) => (
          <UpcomingCard key={lot.id} lot={lot} serverNow={now} />
        ))}
      </BuyerGrid>
      {next && (
        <div className="agn-prebid-actions">
          <Button
            variant="secondary"
            busy={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              loadedMore.current = true;
              readComingSoonDeals(apiUrl, next, 24, term)
                .then((p) => {
                  setMore((extra) => [...extra, ...p.items]);
                  setNext(p.nextCursor);
                })
                .catch(() => undefined)
                .finally(() => setLoadingMore(false));
            }}
          >
            Show more
          </Button>
        </div>
      )}
    </section>
  );
}
