'use client';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useRouter } from 'next/navigation';
import { createBuyerClient } from '@auction-ng/api-client/buyers';
import { createUseLiveLot } from '@auction-ng/api-client/realtime-hook';
import type { RealtimeClient } from '@auction-ng/api-client/realtime';
import type { WatchActivityPage } from '@auction-ng/shared/buyer-schemas';
import { minNextBid } from '@auction-ng/shared/auction-rules';
import { formatNaira } from '@auction-ng/shared/money';
import { Button } from '@auction-ng/ui/web/button';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { BuyerSkeleton } from '@auction-ng/ui/web/buyer';
import {
  WatchlistCard,
  WatchlistLayout,
  WatchlistPagination,
} from '@auction-ng/ui/web/watchlist';
import { NairaInput } from '@auction-ng/ui/web/naira-input';
import { BidStatusPill, Countdown } from '@auction-ng/ui/web/auction';
import { cardBidStatus } from '@auction-ng/shared/card-bid-status';
import { useBidStates, useSawLead } from '../lib/bid-status';
import { Tabs } from '@auction-ng/ui/web/tabs';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { ErrorState } from '@auction-ng/ui/web/error-state';
import { apiUrl, useBuyer } from '../lib/session';
import { useBuyerRealtime } from '../lib/buyer-realtime';
import { useOnline } from '../lib/network';
import { LaunchCountdown } from '@auction-ng/ui/web/upcoming';
import { useServerClock } from '../lib/server-clock';
import { WatchlistReminders } from './watchlist-reminders';

const useLiveLot = createUseLiveLot({ useEffect, useSyncExternalStore });
type View = 'watching' | 'won' | 'lost';
type Entry = WatchActivityPage['items'][number];
const labels = {
  won: 'Won',
  lost: 'Sold to another buyer',
  unsold: 'Ended unsold',
  pending: 'Ended · confirming result',
  watching: 'Watching',
};
function LiveWatchRow({
  item,
  client,
  now,
  onRemove,
  busy,
  onExpired,
  bidState,
}: {
  item: Entry;
  client: RealtimeClient;
  now: number;
  onRemove: () => void;
  busy: boolean;
  onExpired: () => void;
  bidState?: 'bidding' | 'won' | 'lost';
}) {
  const live = useLiveLot(client, item.id);
  const online = useOnline();
  const router = useRouter();
  const [amount, setAmount] = useState<number>();
  const active = item.outcome === 'watching';
  const connected = online && live.status === 'live' && live.lot !== null;
  const endsAt = Date.parse(live.lot?.endsAt ?? item.endsAt);
  const serverNow = live.lot?.pausedAt ?? now + live.clockOffsetMs;
  const expired = now > 0 && connected && serverNow >= endsAt;
  const sawLead = useSawLead(connected && live.lot?.isLeader === true);
  const status = cardBidStatus({
    state: bidState,
    live: active && connected && !expired,
    isLeader: live.lot?.isLeader,
    sawLead,
  });
  const reported = useRef(false);
  useEffect(() => {
    if (expired && !reported.current) {
      reported.current = true;
      onExpired();
    }
    if (!expired) reported.current = false;
  }, [expired, onExpired]);
  const price = active
    ? connected
      ? (live.lot?.currentPriceKobo ?? item.startPriceKobo)
      : null
    : item.finalPriceKobo;
  const minimum = minNextBid(
    item.startPriceKobo,
    live.lot?.currentPriceKobo ?? null,
  );
  const open =
    active && connected && !expired && live.lot?.pausedAt === undefined;
  return (
    <WatchlistCard
      title={item.title}
      href={`/lots/${item.id}`}
      image={item.thumbnailUrl}
      action={
        <Button
          variant="danger"
          busy={busy}
          onClick={onRemove}
          aria-label={`Unwatch ${item.title}`}
        >
          Unwatch
        </Button>
      }
      price={
        <>
          {price !== null ? (
            <strong>{formatNaira(price)}</strong>
          ) : (
            <span>
              {active
                ? 'Reconnecting to live price…'
                : 'Final price unavailable'}
            </span>
          )}
          {price !== null && item.retailPriceKobo > price && (
            <s
              aria-label={`Retail estimate ${formatNaira(item.retailPriceKobo)}`}
            >
              {formatNaira(item.retailPriceKobo)}
            </s>
          )}
        </>
      }
      timer={
        active ? (
          expired ? (
            'Bidding ended · confirming result'
          ) : (
            <>
              <span>Bidding ends: </span>
              <Countdown
                paused={live.lot?.pausedAt !== undefined}
                endsAt={endsAt}
                serverNow={serverNow}
                live={connected && now > 0}
                showSeconds
              />
            </>
          )
        ) : (
          labels[item.outcome]
        )
      }
      locationName={item.locationName}
      locationAddress={item.locationAddress}
      status={status && <BidStatusPill status={status} />}
    >
      {active ? (
        <>
          <NairaInput
            label="Your bid (₦)"
            onAmountChange={setAmount}
            placeholder={formatNaira(minimum)}
            disabled={!open || busy}
          />
          <Button
            variant="success"
            disabled={!open || busy || amount === undefined || amount < minimum}
            onClick={() =>
              router.push(`/lots/${item.id}?bid=1&amountKobo=${amount}`)
            }
          >
            Bid now
          </Button>
          <p>
            {open
              ? `Minimum ${formatNaira(minimum)}. Review fees before confirming.`
              : 'Bidding is unavailable until the live deal is confirmed.'}
          </p>
        </>
      ) : null}
    </WatchlistCard>
  );
}
function UpcomingWatchRow(props: Parameters<typeof LiveWatchRow>[0]) {
  const now = useServerClock();
  // A watched draft is one announced without a date (2026-11-14).
  const comingSoon = props.item.status === 'draft';
  return (
    <WatchlistCard
      title={props.item.title}
      href={'/lots/' + props.item.id}
      image={props.item.thumbnailUrl}
      price={<strong>{formatNaira(props.item.startPriceKobo)}</strong>}
      timer={
        comingSoon ? (
          <p className="agn-upcoming-tba">
            <strong>Coming soon</strong> · date to be announced
          </p>
        ) : (
          <LaunchCountdown
            startsAt={props.item.startsAt ?? props.item.endsAt}
            serverNow={now}
          />
        )
      }
      locationName={props.item.locationName}
      locationAddress={props.item.locationAddress}
      action={
        <Button
          variant="danger"
          busy={props.busy}
          onClick={props.onRemove}
          aria-label={'Unwatch ' + props.item.title}
        >
          Unwatch
        </Button>
      }
    >
      <a
        className="agn-button agn-button--primary"
        href={'/lots/' + props.item.id}
      >
        {comingSoon ? 'View item' : 'View and pre-bid'}
      </a>
    </WatchlistCard>
  );
}
function WatchRow(props: Parameters<typeof LiveWatchRow>[0]) {
  return props.item.status === 'scheduled' || props.item.status === 'draft' ? (
    <UpcomingWatchRow {...props} />
  ) : (
    <LiveWatchRow {...props} />
  );
}
export function Watchlist() {
  const session = useBuyer();
  const client = useBuyerRealtime();
  const online = useOnline();
  const [view, setView] = useState<View>('watching');
  const [pageCursors, setPageCursors] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const cursor = pageCursors.at(-1);
  const [snapshot, setSnapshot] = useState<{
    owner: string;
    view: View;
    cursor?: string;
    data: WatchActivityPage;
  }>();
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string>();
  const [version, setVersion] = useState(0);
  const [now, setNow] = useState(0);
  const revision = useRef(0);
  const currentSession = useRef(session);
  currentSession.current = session;
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const owner = session.tokens?.user.id;
  const data =
    snapshot?.owner === owner &&
    snapshot?.view === view &&
    snapshot?.cursor === cursor
      ? snapshot.data
      : undefined;
  // Re-read after an item ends (version bumps) so Won/Lost appear.
  const bidStates = useBidStates(
    data?.items.map((item) => item.id).join(',') ?? '',
    version,
  );
  useEffect(() => {
    let active = true;
    const requestRevision = revision.current;
    if (!session.tokens) return;
    const tokens = session.tokens;
    void createBuyerClient(apiUrl, {
      accessToken: session.tokens.accessToken,
      deviceId: session.deviceId,
    })
      .watchActivity(view, { limit: 10, cursor })
      .then((value) => {
        if (active && requestRevision === revision.current) {
          setSnapshot({
            owner: tokens.user.id,
            view,
            cursor,
            data: value,
          });
          setError('');
        }
      })
      .catch(() => {
        if (active) {
          setSnapshot(undefined);
          setError('We could not load your watchlist. Please try again.');
        }
      });
    return () => {
      active = false;
    };
  }, [session.tokens, session.deviceId, view, cursor, version]);
  useEffect(() => {
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const reconcile = () => {
      if (!document.hidden && navigator.onLine) refresh();
    };
    const timer = setInterval(reconcile, 15000);
    window.addEventListener('focus', reconcile);
    window.addEventListener('online', reconcile);
    document.addEventListener('visibilitychange', reconcile);
    window.addEventListener('auction-ng-watchlist-change', reconcile);
    return () => {
      clearInterval(clock);
      clearInterval(timer);
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('online', reconcile);
      document.removeEventListener('visibilitychange', reconcile);
      window.removeEventListener('auction-ng-watchlist-change', reconcile);
    };
  }, [refresh]);
  async function remove(item: Entry) {
    if (!session.tokens || removing) return;
    const userId = session.tokens.user.id;
    setRemoving(item.id);
    try {
      await createBuyerClient(apiUrl, {
        accessToken: session.tokens.accessToken,
        deviceId: session.deviceId,
      }).watch(item.id, false);
      if (currentSession.current.tokens?.user.id !== userId) return;
      revision.current++;
      setSnapshot((value) =>
        value?.owner === userId
          ? {
              ...value,
              data: {
                ...value.data,
                items: value.data.items.filter((row) => row.id !== item.id),
              },
            }
          : value,
      );
      window.dispatchEvent(
        new CustomEvent('auction-ng-watchlist-change', {
          detail: { userId, lotId: item.id, watching: false },
        }),
      );
      refresh();
    } catch {
      if (currentSession.current.tokens?.user.id === userId)
        setError('We could not unwatch this item. Reconnect and try again.');
    } finally {
      setRemoving(undefined);
    }
  }
  const panel = (
    <>
      {!online && (
        <p role="status">
          You’re offline. Reconnect for live prices and bidding.
        </p>
      )}
      {error && (
        <ErrorState title="Watchlist unavailable" onRetry={refresh}>
          {error}
        </ErrorState>
      )}
      {!data ? (
        !error && <BuyerSkeleton />
      ) : data.items.length === 0 ? (
        <EmptyState
          title={
            view === 'watching'
              ? 'No active items saved'
              : view === 'won'
                ? 'No watched items won yet'
                : 'No watched items lost'
          }
        >
          Only items you save to your watchlist appear here.
        </EmptyState>
      ) : (
        <div className="agn-watch-list">
          {data.items.map((item) =>
            client ? (
              <WatchRow
                key={item.id}
                item={item}
                client={client}
                now={now}
                onRemove={() => void remove(item)}
                busy={removing === item.id}
                onExpired={refresh}
                bidState={bidStates.get(item.id)}
              />
            ) : (
              <BuyerSkeleton key={item.id} />
            ),
          )}
        </div>
      )}
      {data && (
        <WatchlistPagination
          page={pageCursors.length}
          hasNext={data.nextCursor !== null}
          onPrevious={() =>
            setPageCursors((value) =>
              value.length > 1 ? value.slice(0, -1) : value,
            )
          }
          onNext={() => {
            if (data.nextCursor)
              setPageCursors((value) => [
                ...value,
                data.nextCursor ?? undefined,
              ]);
          }}
        />
      )}
    </>
  );
  return (
    <BuyerPage
      title="Watchlist"
      description="Follow your saved items, from bidding to the final result."
    >
      <WatchlistReminders />
      <WatchlistLayout>
        <Tabs
          label="Watchlist status"
          value={view}
          onChange={(value) => {
            if (value === 'watching' || value === 'won' || value === 'lost') {
              setView(value);
              setPageCursors([undefined]);
              setError('');
            }
          }}
          items={[
            {
              value: 'watching',
              label: 'Watching',
              panel: view === 'watching' ? panel : null,
            },
            {
              value: 'won',
              label: 'Won',
              panel: view === 'won' ? panel : null,
            },
            {
              value: 'lost',
              label: 'Lost',
              panel: view === 'lost' ? panel : null,
            },
          ]}
        />
      </WatchlistLayout>
    </BuyerPage>
  );
}
