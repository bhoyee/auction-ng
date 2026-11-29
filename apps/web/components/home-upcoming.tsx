'use client';
import { useEffect, useState } from 'react';
import {
  readComingSoonDeals,
  readUpcomingDeals,
} from '@auction-ng/api-client/prebids';
import { UpcomingCard } from '@auction-ng/ui/web/upcoming';
import { BuyerGrid } from '@auction-ng/ui/web/buyer-grids';
import { SectionHeading } from '@auction-ng/ui/web/marketplace-sections';
import { Button } from '@auction-ng/ui/web/button';
import { ArrowRight } from '@auction-ng/ui/web/icons';
import { apiUrl } from '../lib/session';
import { useServerClock } from '../lib/server-clock';
import { homeUpcoming } from '../lib/home-collections';
type Page = Awaited<ReturnType<typeof readUpcomingDeals>>;
/**
 * Upcoming Deals for every visitor (owner request 2026-11-28): two rows,
 * then "See all upcoming deals". Loaded on demand below the fold.
 */
export function HomeUpcoming() {
  const [page, setPage] = useState<Page>();
  // Coming soon (no date yet) deals show after the dated ones.
  const [soon, setSoon] = useState<Page['items']>([]);
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const now = useServerClock();
  useEffect(() => {
    let active = true,
      busy = false;
    const read = async () => {
      if (busy || document.hidden || !navigator.onLine) return;
      busy = true;
      try {
        const [next, announced] = await Promise.all([
          readUpcomingDeals(apiUrl),
          // A failure here must not hide the dated deals.
          readComingSoonDeals(apiUrl, undefined, 8).catch(() => null),
        ]);
        if (active) {
          setPage(next);
          if (announced) setSoon(announced.items);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      } finally {
        busy = false;
      }
    };
    void read();
    // Start times don't move often; the countdown ticks from the server clock.
    const timer = setInterval(() => void read(), 30_000);
    window.addEventListener('focus', read);
    window.addEventListener('online', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('online', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [version]);
  const current = now || Date.parse(page?.serverTime ?? '');
  const lots = homeUpcoming(page?.items ?? [], soon, current);
  if (!lots.length && !error) return null;
  return (
    <section
      className="agn-container agn-section agn-home-collection"
      aria-label="Upcoming Deals"
    >
      <SectionHeading title="Upcoming Deals" href="/upcoming-deals" />
      {error && (
        <p className="agn-detail-bid-notice" role="status">
          Upcoming deals could not be refreshed.{' '}
          <Button size="small" onClick={() => setVersion((v) => v + 1)}>
            Retry
          </Button>
        </p>
      )}
      <div className="agn-home-upcoming-grid">
        <BuyerGrid columns={4}>
          {lots.map((lot) => (
            <UpcomingCard key={lot.id} lot={lot} serverNow={current} />
          ))}
        </BuyerGrid>
      </div>
      {lots.length > 0 && (
        <div className="agn-auction-browse-action">
          <a href="/upcoming-deals" className="agn-button agn-button--primary">
            See all upcoming deals
            <ArrowRight size={18} aria-hidden="true" />
          </a>
        </div>
      )}
    </section>
  );
}
