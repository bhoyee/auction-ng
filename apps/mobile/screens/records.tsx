import { useState } from 'react';
import { View, Pressable, ScrollView, Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { ChevronRight, FileText } from 'lucide-react-native';
import { FlashList } from '@shopify/flash-list';
import { createBuyerClient } from '@auction-ng/api-client';
import { createBuyerRemindersClient } from '@auction-ng/api-client/buyer-reminders';
import { createBuyerEmailClient } from '@auction-ng/api-client/buyer-email';
import { formatNaira, type BuyerBidPage } from '@auction-ng/shared';
import {
  Page,
  Private,
  Notice,
  Pagination,
  Loading,
} from '../components/ui/page';
import { Body, Button, Tabs } from '../components/ui/controls';
import { n } from '../components/ui/native-styles';
import { invoiceStyles as inv } from '../components/ui/invoice-styles';
import { colors } from '../components/ui/styles';
import { bidHistoryStyles as bh } from '../components/ui/bid-history-styles';
import { IncomingBids } from '../components/incoming-bids';
import { useSession } from '../lib/session';
import { useLiveRead } from '../lib/live-read';
import { useLiveLot } from '../lib/realtime';
import { apiUrl, safeMobilePath } from '../lib/config';
import { photoUrl } from './catalogue';
import { AuctionCountdown } from '../components/ui/auction-countdown';
import { useTick } from '../lib/clock';
import { useBuyerActivity } from '../lib/buyer-activity';
import { BidStatusPill } from '../components/ui/bid-status-pill';
import { cardBidStatus } from '@auction-ng/shared/card-bid-status';
import type { BidStatusState } from '@auction-ng/shared/bid-status-schemas';
import { useBidStates, useSawLead } from '../lib/bid-status';
function usePages() {
  const [cursor, setCursor] = useState<string>(),
    [pages, setPages] = useState<(string | undefined)[]>([]);
  return {
    cursor,
    reset: () => {
      setCursor(undefined);
      setPages([]);
    },
    previous: pages.length
      ? () => {
          setCursor(pages.at(-1));
          setPages((p) => p.slice(0, -1));
        }
      : undefined,
    next: (next: string | null | undefined) =>
      next
        ? () => {
            setPages((p) => [...p, cursor]);
            setCursor(next);
          }
        : undefined,
  };
}
/** "Remind me 1 hour before watched items end" (2026-11-28). */
function WatchlistReminderSwitch() {
  const { manager, session, online } = useSession();
  const [message, setMessage] = useState('');
  const read = useLiveRead(
    () => manager.run((c) => createBuyerRemindersClient(apiUrl, c).get()),
    [session?.user.id],
    60000,
  );
  const [value, setValue] = useState<boolean>();
  const endingSoon = value ?? read.data?.endingSoon;
  if (endingSoon === undefined) return null;
  return (
    <View style={n.surface}>
      <View style={n.between}>
        <View style={n.grow}>
          <Body style={n.bold}>Remind me before items end</Body>
          <Body tone="secondary">
            About an hour before a watched item ends, if you haven’t bid.
          </Body>
        </View>
        <Switch
          accessibilityLabel="Remind me 1 hour before watched items end"
          value={endingSoon}
          onValueChange={(next) => {
            if (!online) {
              setMessage('You’re offline. Reconnect, then try again.');
              return;
            }
            setValue(next);
            void manager
              .run((c) => createBuyerRemindersClient(apiUrl, c).set(next))
              .then(() => setMessage(''))
              .catch(() => {
                setValue(!next);
                setMessage(
                  'That didn’t save. Check your connection and try again.',
                );
              });
          }}
        />
      </View>
      <Notice tone="warning" message={message} onClose={() => setMessage('')} />
    </View>
  );
}
/** "Send me news and offers" (2026-12-01); order emails always go. */
export function NewsEmailSwitch() {
  const { manager, session, online } = useSession();
  const [message, setMessage] = useState('');
  const read = useLiveRead(
    () => manager.run((c) => createBuyerEmailClient(apiUrl, c).get()),
    [session?.user.id],
    60000,
  );
  const [value, setValue] = useState<boolean>();
  const newsAndOffers = value ?? read.data?.newsAndOffers;
  if (newsAndOffers === undefined) return null;
  return (
    <View style={n.surface}>
      <View style={n.between}>
        <View style={n.grow}>
          <Body style={n.bold}>Send me news and offers</Body>
          <Body tone="secondary">
            Emails about your own bids, orders and pickups always go.
          </Body>
        </View>
        <Switch
          accessibilityLabel="Send me news and offers"
          value={newsAndOffers}
          onValueChange={(next) => {
            if (!online) {
              setMessage('You’re offline. Reconnect, then try again.');
              return;
            }
            setValue(next);
            void manager
              .run((c) => createBuyerEmailClient(apiUrl, c).set(next))
              .then(() => setMessage(''))
              .catch(() => {
                setValue(!next);
                setMessage(
                  'That didn’t save. Check your connection and try again.',
                );
              });
          }}
        />
      </View>
      <Notice tone="warning" message={message} onClose={() => setMessage('')} />
    </View>
  );
}
export function WatchlistScreen() {
  const activity = useBuyerActivity();
  const { manager, session } = useSession();
  const router = useRouter();
  const [tab, setTab] = useState('Watching'),
    [error, setError] = useState('');
  const pages = usePages();
  const read = useLiveRead(
    () =>
      manager.run((c) =>
        createBuyerClient(apiUrl, c).watchActivity(
          tab.toLowerCase() as 'watching' | 'won' | 'lost',
          { limit: 10, cursor: pages.cursor },
        ),
      ),
    [tab, pages.cursor, session?.user.id],
    5000,
  );
  const bidStates = useBidStates(
    (read.data?.items ?? [])
      .filter((item) => item.status !== 'draft' && item.status !== 'scheduled')
      .map((item) => item.id),
  );
  return (
    <Page
      title="Your watchlist"
      onBack={() => router.navigate('/')}
      scroll={false}
    >
      <Private>
        <View style={n.content}>
          <WatchlistReminderSwitch />
          <Tabs
            label="Saved deals"
            items={['Watching', 'Won', 'Lost'].map((value) => ({
              value,
              label: value,
              panel: null,
            }))}
            value={tab}
            onChange={(value) => {
              setTab(value);
              pages.reset();
            }}
          />
          <Notice
            message={error || read.error}
            onClose={() => {
              setError('');
              read.refresh();
            }}
          />
        </View>
        <FlashList
          data={read.data?.items ?? []}
          keyExtractor={(item) => item.id}
          extraData={bidStates}
          contentContainerStyle={{ padding: 16 }}
          renderItem={({ item }) => (
            <View style={[n.surface, { marginBottom: 12 }]}>
              <View style={n.row}>
                <Image source={photoUrl(item.thumbnailUrl)} style={n.thumb} />
                <View style={n.grow}>
                  <Body style={n.bold}>{item.title}</Body>
                  {item.status !== 'draft' && item.status !== 'scheduled' && (
                    <WatchStatus
                      id={item.id}
                      active={tab === 'Watching'}
                      state={bidStates.get(item.id)}
                    />
                  )}
                  {tab === 'Watching' && item.status === 'draft' ? (
                    // Coming soon: no live price or date yet (2026-11-14).
                    <Body tone="secondary">
                      {formatNaira(item.startPriceKobo)} · Coming soon, date to
                      be announced
                    </Body>
                  ) : tab === 'Watching' ? (
                    <WatchPrice id={item.id} start={item.startPriceKobo} />
                  ) : (
                    <Body>
                      {item.finalPriceKobo
                        ? formatNaira(item.finalPriceKobo)
                        : 'Ended unsold'}
                    </Body>
                  )}
                </View>
              </View>
              <Body tone="secondary">Pickup: {item.locationName}</Body>
              <View style={n.row}>
                <Button onPress={() => router.push(`/lots/${item.id}`)}>
                  {tab === 'Watching' && item.status !== 'draft'
                    ? 'Enter bid'
                    : 'View item'}
                </Button>
                <Button
                  variant="danger"
                  onPress={() =>
                    void manager
                      .run((c) =>
                        createBuyerClient(apiUrl, c).watch(item.id, false),
                      )
                      .then(() => {
                        read.refresh();
                        activity.refresh();
                      })
                      .catch(() =>
                        setError('Could not remove this saved item. Retry.'),
                      )
                  }
                >
                  Unwatch
                </Button>
              </View>
            </View>
          )}
          ListEmptyComponent={
            read.data ? (
              <View style={n.surface}>
                <Body>No saved items in {tab.toLowerCase()}.</Body>
                <Button onPress={() => router.push('/browse')}>
                  Browse deals
                </Button>
              </View>
            ) : (
              <Loading />
            )
          }
          ListFooterComponent={
            <Pagination
              previous={pages.previous}
              next={pages.next(read.data?.nextCursor)}
            />
          }
        />
      </Private>
    </Page>
  );
}
/** The buyer's own position under the item name (owner decision 2026-11-22). */
function WatchStatus({
  id,
  active,
  state,
}: {
  id: string;
  active: boolean;
  state?: BidStatusState;
}) {
  const live = useLiveLot(id, active);
  const connected = active && live.status === 'live' && live.lot != null;
  const sawLead = useSawLead(connected && live.lot?.isLeader === true);
  const status = cardBidStatus({
    state,
    live: connected,
    isLeader: live.lot?.isLeader,
    sawLead,
  });
  return status ? (
    <BidStatusPill status={status} compact align="flex-start" />
  ) : null;
}
function WatchPrice({ id, start }: { id: string; start: number }) {
  const live = useLiveLot(id);
  const tick = useTick();
  return (
    <>
      <Body style={n.cardPrice}>
        {live.status === 'live'
          ? formatNaira(live.lot?.currentPriceKobo ?? start)
          : 'Checking price'}
      </Body>
      <AuctionCountdown
        paused={live.lot?.pausedAt !== undefined}
        endsAt={Date.parse(live.lot?.endsAt ?? '')}
        serverNow={live.lot?.pausedAt ?? tick + live.clockOffsetMs}
        live={live.status === 'live'}
      />
    </>
  );
}
export function BidsScreen() {
  const { manager, session } = useSession();
  const [tab, setTab] = useState('All');
  const pages = usePages();
  const read = useLiveRead(
    () =>
      manager.run((c) =>
        createBuyerClient(apiUrl, c).bids({ limit: 10, cursor: pages.cursor }),
      ),
    [pages.cursor, session?.user.id],
    5000,
  );
  const unique = [
    ...new Map(
      (read.data?.items ?? []).map((item) => [item.lot.id, item]),
    ).values(),
  ];
  return (
    <Page title="Bid history">
      <Private>
        <ScrollView
          horizontal
          style={bh.tabs}
          contentContainerStyle={bh.tabRail}
          showsHorizontalScrollIndicator={false}
          accessibilityRole="tablist"
          accessibilityLabel="Bid status"
        >
          {[
            'All',
            'Incoming',
            'Winning',
            'Outbid',
            'Won',
            'Lost',
            'Cancelled',
          ].map((value) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === value }}
              onPress={() => setTab(value)}
              style={[bh.tab, tab === value && bh.selected]}
            >
              <Body style={[bh.label, tab === value && bh.white]}>{value}</Body>
            </Pressable>
          ))}
        </ScrollView>
        {tab === 'Incoming' ? (
          <IncomingBids />
        ) : (
          <>
            {!read.data && !read.error && <Loading />}
            <Notice message={read.error} onClose={read.refresh} />
            {unique.map((item) => (
              <BidRow key={item.id} item={item} tab={tab} />
            ))}
            {read.data?.items.length === 0 && (
              <Body>No bids yet. Your accepted bids will appear here.</Body>
            )}
            <Pagination
              previous={pages.previous}
              next={pages.next(read.data?.nextCursor)}
            />
            {tab === 'Cancelled' && <IncomingBids cancelled />}
          </>
        )}
      </Private>
    </Page>
  );
}
function BidRow({
  item,
  tab,
}: {
  item: BuyerBidPage['items'][number];
  tab: string;
}) {
  const live = useLiveLot(item.lot.id);
  const router = useRouter();
  const active =
    item.outcome === 'pending' && ['open', 'closing'].includes(item.lot.status);
  const status = active
    ? live.status === 'live'
      ? live.lot?.isLeader
        ? 'Winning'
        : 'Outbid'
      : 'Checking'
    : item.outcome === 'pending'
      ? 'Closing'
      : item.outcome[0]?.toUpperCase() + item.outcome.slice(1);
  if (tab !== 'All' && tab !== status) return null;
  return (
    <View style={n.surface}>
      <Pressable
        style={bh.itemHeading}
        accessibilityRole="button"
        accessibilityLabel={`View ${item.lot.title}`}
        onPress={() => router.push(`/lots/${item.lot.id}`)}
      >
        <Image
          source={photoUrl(item.lot.thumbnailUrl)}
          style={bh.thumbnail}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={item.lot.id}
          accessible={false}
        />
        <View style={bh.itemText}>
          <Body style={bh.title} numberOfLines={2}>
            {item.lot.title}
          </Body>
          <Body tone="fine" style={bh.muted}>
            Item {item.lot.lotNumber}
          </Body>
        </View>
      </Pressable>
      <View style={bh.statuses}>
        <View
          style={[
            bh.badge,
            status === 'Winning' || status === 'Won'
              ? bh.success
              : ['Lost', 'Outbid', 'Cancelled'].includes(status)
                ? bh.danger
                : undefined,
          ]}
        >
          <Body
            tone="fine"
            style={[
              n.bold,
              ['Winning', 'Won', 'Lost', 'Outbid', 'Cancelled'].includes(
                status,
              ) && bh.white,
            ]}
          >
            {status}
          </Body>
        </View>
        {active && live.status === 'live' && (
          <View style={[bh.badge, bh.live]}>
            <Body tone="fine" style={[n.bold, bh.white]}>
              Live deal
            </Body>
          </View>
        )}
      </View>
      <View style={bh.amountPanel}>
        <Body tone="fine" style={n.grow}>
          {item.automatic ? 'Your private limit' : 'Your bid'}
        </Body>
        <Body
          style={n.historyAmount}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
        >
          {formatNaira(item.amountKobo)}
        </Body>
      </View>
      {active && (
        <Body tone="fine">
          Accepted bids cannot be cancelled. Reserved funds are released when
          you are outbid.
        </Body>
      )}
      <Button
        fullWidth
        variant={active ? 'success' : 'primary'}
        onPress={() => router.push(`/lots/${item.lot.id}`)}
      >
        {active ? 'Open live deal' : 'View item'}
      </Button>
    </View>
  );
}
export function OrdersScreen({ purchases = false }: { purchases?: boolean }) {
  const { manager, session } = useSession();
  const router = useRouter();
  const pages = usePages();
  const read = useLiveRead(
    () =>
      manager.run((c) =>
        purchases
          ? createBuyerClient(apiUrl, c).purchases({
              limit: 10,
              cursor: pages.cursor,
            })
          : createBuyerClient(apiUrl, c).collections({
              limit: 10,
              cursor: pages.cursor,
            }),
      ),
    [purchases, pages.cursor, session?.user.id],
    5000,
  );
  return (
    <Page title={purchases ? 'Purchase history' : 'Awaiting pickup'}>
      {!purchases && (
        <Button onPress={() => router.push('/pickup-storage')}>
          Collection deadlines & storage
        </Button>
      )}
      <Private>
        <Notice message={read.error} onClose={read.refresh} />
        {!read.data && !read.error && <Loading />}
        {read.data?.items.map((item) => (
          <Pressable
            key={item.id}
            style={n.surface}
            accessibilityRole="button"
            onPress={() =>
              router.push(
                `/invoices/${item.id}?from=${purchases ? 'purchases' : 'orders'}`,
              )
            }
          >
            <View style={inv.header}>
              <View style={n.grow}>
                <Body tone="fine">Invoice</Body>
                <Body style={inv.title}>{item.number}</Body>
              </View>
              <View
                style={[
                  inv.badge,
                  item.status === 'paid'
                    ? inv.paid
                    : item.status === 'cancelled'
                      ? inv.cancelled
                      : item.status === 'refunded'
                        ? inv.refunded
                        : undefined,
                ]}
              >
                <Body
                  tone="fine"
                  style={[
                    inv.badgeText,
                    item.status !== 'pending' && inv.white,
                  ]}
                >
                  {item.status[0]?.toUpperCase() + item.status.slice(1)}
                </Body>
              </View>
            </View>
            <Body
              style={inv.amount}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
            >
              {formatNaira(item.totalKobo)}
            </Body>
            <Body tone="fine">
              {item.saleType === 'fixed_price' ? 'Buy Now' : 'Deal win'} -{' '}
              {new Date(item.createdAt).toLocaleDateString('en-NG', {
                timeZone: 'Africa/Lagos',
              })}
            </Body>
            <View style={inv.cardFooter}>
              <FileText size={18} color={colors['indigo-900']} />
              <Body style={[inv.link, n.grow]}>View invoice</Body>
              <ChevronRight size={18} color={colors['indigo-900']} />
            </View>
          </Pressable>
        ))}
        {read.data?.items.length === 0 && (
          <View style={n.surface}>
            <Body>No orders here yet.</Body>
            <Button onPress={() => router.push('/browse')}>
              Explore deals
            </Button>
          </View>
        )}
        <Pagination
          previous={pages.previous}
          next={pages.next(read.data?.nextCursor)}
        />
      </Private>
    </Page>
  );
}
export function NotificationsScreen() {
  const activity = useBuyerActivity();
  const { manager, session } = useSession();
  const router = useRouter();
  const pages = usePages();
  const read = useLiveRead(
    () =>
      manager.run((c) =>
        createBuyerClient(apiUrl, c).notifications({
          limit: 10,
          cursor: pages.cursor,
        }),
      ),
    [pages.cursor, session?.user.id],
    5000,
  );
  return (
    <Page title="Notifications">
      <Private>
        <Notice message={read.error} onClose={read.refresh} />
        {read.data?.items.map((item) => (
          <Pressable
            accessibilityRole="button"
            key={item.id}
            style={[n.surface, !item.readAt && n.shade]}
            onPress={() => {
              void manager
                .run((c) =>
                  createBuyerClient(apiUrl, c).readNotifications([item.id]),
                )
                .then(() => {
                  read.refresh();
                  activity.refresh();
                  const path =
                    item.href === '/awaiting-pickup'
                      ? '/orders'
                      : item.href === '/invoices'
                        ? '/orders'
                        : item.href.startsWith('/customer-service')
                          ? item.href.replace('/customer-service', '/support')
                          : safeMobilePath(item.href);
                  router.push(path as '/');
                })
                .catch(() => {});
            }}
          >
            <Body style={!item.readAt ? n.bold : undefined}>{item.title}</Body>
            <Body tone="fine">
              {new Date(item.createdAt).toLocaleString('en-NG', {
                timeZone: 'Africa/Lagos',
              })}{' '}
              WAT
            </Body>
          </Pressable>
        ))}
        {read.data?.items.length === 0 && <Body>You are all caught up.</Body>}
        <Pagination
          previous={pages.previous}
          next={pages.next(read.data?.nextCursor)}
        />
      </Private>
    </Page>
  );
}
