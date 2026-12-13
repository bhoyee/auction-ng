import { ConditionBadge } from '../components/ui/condition-badge';
import { DiscountBadge } from '../components/ui/discount-badge';
import { InstantWinBadge } from '../components/ui/instant-win-badge';
import {
  cardAction,
  collectionFromParam,
  collectionSection,
  type BrowseCollection,
} from '../lib/browse-collections';
import { CatalogueFilter } from '../components/ui/catalogue-filter';
import { BrowseLanding } from '../components/ui/browse-landing';
import { browseDeals } from '@auction-ng/api-client/deals';
import { databaseValues, type DealFilters } from '@auction-ng/shared';
import { useEffect, useState } from 'react';
import { View, Pressable, TextInput, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { FlashList } from '@shopify/flash-list';
import { ChevronLeft, Heart, Search } from 'lucide-react-native';
import {
  createCatalogueClient,
  createSearchClient,
} from '@auction-ng/api-client';
import {
  readComingSoonDeals,
  readUpcomingDeals,
} from '@auction-ng/api-client/prebids';
import type { CatalogueLot } from '@auction-ng/shared';
import { Page, Notice, Loading, Pagination } from '../components/ui/page';
import { Body, Button } from '../components/ui/controls';
import { formatNaira } from '@auction-ng/shared/money';
import { AuctionCountdown } from '../components/ui/auction-countdown';
import { colors } from '../components/ui/styles';
import { n } from '../components/ui/native-styles';
import { h } from '../components/ui/home-styles';
import { useLiveRead } from '../lib/live-read';
import { useSession } from '../lib/session';
import { apiUrl } from '../lib/config';
import { useLiveLot } from '../lib/realtime';
import { useTick } from '../lib/clock';
import { createBuyerClient } from '@auction-ng/api-client/buyers';
import { useBuyerActivity } from '../lib/buyer-activity';
import { PhotoBidStatus } from '../components/ui/bid-status-pill';
import { cardBidStatus } from '@auction-ng/shared/card-bid-status';
import type { BidStatusState } from '@auction-ng/shared/bid-status-schemas';
import { useBidStates, useSawLead } from '../lib/bid-status';
import { useRecentSearches } from '../lib/recent-searches';
import { searchFromParams, type SearchFilters } from '../lib/mobile-search';
import {
  NoResultsCard,
  RecentSearchChips,
  SaveSearchBar,
} from '../components/ui/search-extras';
export function ProductCard({
  lot,
  upcoming = false,
  instantWin = false,
  bidState,
}: {
  lot: CatalogueLot;
  upcoming?: boolean;
  /** Instant Win list: the card buys at the fixed price instead of bidding. */
  instantWin?: boolean;
  bidState?: BidStatusState;
}) {
  const activity = useBuyerActivity();
  const router = useRouter();
  const { manager, session } = useSession();
  const live = useLiveLot(lot.id, !upcoming);
  const now = useTick();
  const connected = !upcoming && live.status === 'live' && live.lot != null;
  const sawLead = useSawLead(connected && live.lot?.isLeader === true);
  const status = upcoming
    ? undefined
    : cardBidStatus({
        state: bidState,
        live: connected,
        isLeader: live.lot?.isLeader,
        sawLead,
      });
  const [error, setError] = useState(''),
    [watched, setWatched] = useState(false);
  const action = cardAction({
    id: lot.id,
    fixedPriceKobo: lot.fixedPriceKobo,
    instantWin,
    upcoming,
    comingSoon: lot.comingSoon,
    paused: live.lot?.pausedAt !== undefined,
  });
  const buyPrice = action.buyPrice;
  return (
    <View style={n.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'View ' + lot.title}
        onPress={() => router.push(`/lots/${lot.id}`)}
      >
        <Image
          source={photoUrl(lot.thumbnail?.thumbnailUrl)}
          style={n.photo}
          contentFit="cover"
          cachePolicy="memory-disk"
          accessibilityLabel={lot.title}
        />
        <PhotoBidStatus status={status} />
        {!lot.comingSoon && (
          // No countdown without a date (Coming soon, 2026-11-14).
          <AuctionCountdown
            photo
            paused={live.lot?.pausedAt !== undefined}
            endsAt={Date.parse(
              upcoming ? lot.startsAt : (live.lot?.endsAt ?? lot.endsAt),
            )}
            serverNow={live.lot?.pausedAt ?? now + live.clockOffsetMs}
            live={live.status === 'live'}
            upcoming={upcoming}
          />
        )}
      </Pressable>
      <View style={n.overlay}>
        <View style={n.badges}>
          <ConditionBadge condition={lot.condition} />
          <DiscountBadge
            priceKobo={
              upcoming
                ? lot.startPriceKobo
                : live.status === 'live'
                  ? (live.lot?.currentPriceKobo ?? lot.startPriceKobo)
                  : undefined
            }
            retailKobo={lot.retailPriceKobo}
          />
          {!upcoming && <InstantWinBadge priceKobo={lot.fixedPriceKobo} />}
        </View>
        <Pressable
          style={n.icon}
          accessibilityRole="button"
          accessibilityLabel={watched ? 'Unwatch item' : 'Watch item'}
          onPress={() => {
            if (!session)
              return router.push({
                pathname: '/sign-in',
                params: { next: `/lots/${lot.id}` },
              });
            void manager
              .run((c) => createBuyerClient(apiUrl, c).watch(lot.id, !watched))
              .then(() => {
                setWatched((v) => !v);
                activity.refresh();
              })
              .catch(() => setError('Could not update watchlist. Retry.'));
          }}
        >
          <Heart
            size={18}
            color={colors['indigo-900']}
            fill={watched ? colors['danfo-400'] : 'none'}
          />
        </Pressable>
      </View>
      <View style={n.cardCopy}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push(`/lots/${lot.id}`)}
        >
          <Body numberOfLines={2} style={h.cardTitle}>
            {lot.title}
          </Body>
        </Pressable>
        {upcoming ? (
          <>
            <Body style={n.cardPrice}>{formatNaira(lot.startPriceKobo)}</Body>
            {lot.comingSoon ? (
              <Body
                tone="fine"
                accessibilityLabel="Coming soon, date to be announced"
              >
                Coming soon
              </Body>
            ) : (
              <Body tone="fine">
                Goes live{' '}
                {new Date(lot.startsAt).toLocaleString('en-NG', {
                  timeZone: 'Africa/Lagos',
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                WAT
              </Body>
            )}
          </>
        ) : buyPrice ? (
          <>
            <Body style={n.cardPrice}>{formatNaira(buyPrice)}</Body>
            <Body tone="fine">Instant win · tax added at checkout</Body>
          </>
        ) : (
          <Body style={n.cardPrice}>
            {live.status === 'live'
              ? formatNaira(live.lot?.currentPriceKobo ?? lot.startPriceKobo)
              : 'Checking price'}
          </Body>
        )}
        <Notice message={error} onClose={() => setError('')} />
        <Button
          fullWidth
          variant="success"
          size="small"
          disabled={
            !upcoming &&
            (live.status !== 'live' || live.lot?.pausedAt !== undefined)
          }
          onPress={() => router.push(action.href)}
        >
          {action.label}
        </Button>
      </View>
    </View>
  );
}
export function photoUrl(value?: string | null) {
  if (!value) return undefined;
  if (value.startsWith('https://dev-images.auction.invalid/'))
    return value.replace(
      'https://dev-images.auction.invalid',
      `${apiUrl}/dev-images/public`,
    );
  return value.startsWith('https://demo.auction.invalid/')
    ? value.replace(
        'https://demo.auction.invalid',
        process.env.EXPO_PUBLIC_WEB_URL ?? apiUrl.replace(':4000', ':3300'),
      )
    : value;
}
export function BrowseScreen({ upcoming = false }: { upcoming?: boolean }) {
  const router = useRouter();
  const params = useLocalSearchParams<{
    mode?: string;
    q?: string;
    categoryId?: string;
    locationId?: string;
    maxPriceKobo?: string;
  }>();
  const recent = useRecentSearches();
  const [focused, setFocused] = useState(false);
  // Filters from a saved search or link; cleared when the buyer types.
  const [searchExtra, setSearchExtra] = useState<Omit<SearchFilters, 'q'>>({});
  const { width } = useWindowDimensions();
  const columns = width >= 1100 ? 4 : width >= 700 ? 3 : 2;
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<DealFilters>({
    limit: 20,
    section: 'all',
    prices: [],
    ends: [],
    conditions: [...databaseValues.lotConditions],
  });
  const categories = useLiveRead(() =>
    createCatalogueClient(apiUrl).categories({ limit: 50, icons: true }),
  );
  // Browse opens on the category list (Amazon style, 2026-12-13); a shortcut,
  // category, search or link opens the deal results.
  const [view, setView] = useState<'landing' | 'results'>(() =>
    upcoming || params.mode || searchFromParams(params) ? 'results' : 'landing',
  );
  const [title, setTitle] = useState('');
  const navigation = useNavigation();
  const [mode, setMode] = useState<BrowseCollection>('All Deals'),
    [query, setQuery] = useState(''),
    [cursor, setCursor] = useState<string>(),
    [history, setHistory] = useState<(string | undefined)[]>([]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setCursor(undefined);
      setHistory([]);
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    setMode(collectionFromParam(params.mode));
    setCursor(undefined);
    setHistory([]);
    if (params.mode) {
      setView('results');
      setTitle(collectionTitle(collectionFromParam(params.mode)));
    }
  }, [params.mode]);
  // Opened from a saved search or a link: run that exact search.
  useEffect(() => {
    const opened = searchFromParams(params);
    if (!opened) return;
    const { q, ...extra } = opened;
    setQuery(q);
    setSearch(q);
    setSearchExtra(extra);
    setCursor(undefined);
    setHistory([]);
    setView('results');
  }, [params.q, params.categoryId, params.locationId, params.maxPriceKobo]);
  const scheduled = upcoming || mode === 'Upcoming';
  // Search covers every auction, so it never limits itself to Instant Win.
  const instantWin = !scheduled && !search && mode === 'Instant Win';
  const read = useLiveRead(
    () =>
      scheduled
        ? readUpcomingWithComingSoon(cursor, search)
        : search
          ? createSearchClient(apiUrl).search({
              q: search,
              limit: 20,
              cursor,
              ...searchExtra,
            })
          : browseDeals(apiUrl, {
              ...filters,
              limit: 20,
              cursor,
              section: collectionSection(mode),
            }),
    [
      scheduled,
      mode,
      search,
      cursor,
      JSON.stringify(filters),
      JSON.stringify(searchExtra),
    ],
    15000,
    // Deals load only once results are shown, not on the category list.
    view === 'results' || !!search || upcoming,
  );
  const searched: SearchFilters | null =
    search && !scheduled ? { q: search, ...searchExtra } : null;
  // Remember a search once its results have loaded.
  const { record } = recent;
  useEffect(() => {
    if (searched && read.data && !cursor) record(searched.q);
    // Only when a new search's results arrive.
  }, [search, read.data === undefined]);
  const runSearch = (text: string) => {
    setQuery(text);
    setSearch(text.trim());
    setSearchExtra({});
    setCursor(undefined);
    setHistory([]);
    setFocused(false);
  };
  const showResults = (heading: string) => {
    setTitle(heading);
    setView('results');
    setCursor(undefined);
    setHistory([]);
  };
  const backToLanding = () => {
    setView('landing');
    setQuery('');
    setSearch('');
    setSearchExtra({});
    setMode('All Deals');
    setFilters((value) => ({ ...value, categoryId: undefined }));
    setCursor(undefined);
    setHistory([]);
    if (params.mode) router.setParams({ mode: undefined });
  };
  // Tapping Browse again goes back to the category list.
  useEffect(
    () =>
      navigation.addListener('tabPress' as never, () => {
        if (navigation.isFocused() && !upcoming) backToLanding();
      }),
    [navigation, upcoming, params.mode],
  );
  const landing = view === 'landing' && !search && !upcoming;
  const resultsTitle = search
    ? `Results for "${search}"`
    : title || collectionTitle(mode);
  const bidStates = useBidStates(
    scheduled ? [] : (read.data?.items ?? []).map((lot) => lot.id),
  );
  return (
    <Page
      title={upcoming ? 'Upcoming Deals' : 'Browse'}
      onBack={() => router.navigate('/')}
      scroll={false}
    >
      <View style={n.browseTop}>
        <>
          <View style={n.browseSearch}>
            <Search size={20} color={colors['slate-600']} accessible={false} />
            <TextInput
              accessibilityLabel={
                scheduled ? 'Search upcoming deals' : 'Search deals'
              }
              placeholder="Search by item or brand"
              placeholderTextColor={colors['slate-600']}
              returnKeyType="search"
              autoCorrect={false}
              style={n.browseSearchInput}
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              onSubmitEditing={() => runSearch(query)}
              onChangeText={(text) => {
                setQuery(text);
                setSearchExtra({});
                setCursor(undefined);
                setHistory([]);
              }}
            />
          </View>
          {focused && query.trim().length < 2 && (
            <RecentSearchChips
              items={recent.items}
              onPick={runSearch}
              onRemove={recent.remove}
              onClear={recent.clear}
            />
          )}
        </>
        {!landing && !upcoming && (
          <View style={n.between}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${resultsTitle}. Back to categories`}
              style={n.browseBack}
              onPress={backToLanding}
            >
              <ChevronLeft size={22} color={colors['indigo-900']} />
              {/* The screen's name, not "Browse" again (owner 2026-12-13). */}
              <Body tone="section" style={n.browseBackText} numberOfLines={1}>
                {resultsTitle}
              </Body>
            </Pressable>
            {!scheduled && (
              <CatalogueFilter
                value={filters}
                onChange={(value) => {
                  setFilters(value);
                  setCursor(undefined);
                  setHistory([]);
                }}
              />
            )}
          </View>
        )}
        {searched && (read.data?.items.length ?? 0) > 0 && (
          <SaveSearchBar search={searched} />
        )}
        {!landing && <Notice message={read.error} onClose={read.refresh} />}
      </View>
      {landing ? (
        <BrowseLanding
          categories={categories.data?.items ?? []}
          error={categories.error}
          loading={!categories.data && !categories.error}
          onRetry={categories.refresh}
          onShortcut={(value) => {
            setMode(value);
            setFilters((current) => ({ ...current, categoryId: undefined }));
            showResults(collectionTitle(value));
          }}
          onCategory={(category) => {
            setMode('All Deals');
            setFilters((current) => ({ ...current, categoryId: category.id }));
            showResults(category.name);
          }}
        />
      ) : (
        !read.data && !read.error && <Loading />
      )}
      {!landing && (
        <FlashList
          key={columns}
          data={read.data?.items ?? []}
          numColumns={columns}
          keyExtractor={(lot) => lot.id}
          contentContainerStyle={{ padding: 12 }}
          extraData={bidStates}
          renderItem={({ item }) => (
            <View style={{ flex: 1, margin: 4 }}>
              <ProductCard
                lot={item}
                upcoming={scheduled}
                instantWin={instantWin}
                bidState={bidStates.get(item.id)}
              />
            </View>
          )}
          onRefresh={read.refresh}
          refreshing={false}
          ListEmptyComponent={
            read.data ? (
              instantWin ? (
                <View style={n.surface}>
                  <Body tone="section" style={n.bold}>
                    No instant win items right now
                  </Body>
                  <Body>
                    Items you can buy straight away appear here. Try other
                    filters or check back soon.
                  </Body>
                  <Button
                    variant="secondary"
                    onPress={() => {
                      setMode('All Deals');
                      setCursor(undefined);
                      setHistory([]);
                    }}
                  >
                    See all deals
                  </Button>
                </View>
              ) : searched ? (
                <NoResultsCard
                  search={searched}
                  categories={categories.data?.items ?? []}
                  onSearch={runSearch}
                  onCategory={(categoryId) => {
                    setQuery('');
                    setSearch('');
                    setSearchExtra({});
                    setFilters((value) => ({ ...value, categoryId }));
                    setCursor(undefined);
                    setHistory([]);
                  }}
                />
              ) : (
                <View style={n.surface}>
                  <Body>
                    {scheduled && search
                      ? 'No upcoming deals match. Try another word or the brand name.'
                      : 'No matching deals. Try another search.'}
                  </Body>
                </View>
              )
            ) : null
          }
          ListFooterComponent={
            <Pagination
              previous={
                history.length
                  ? () => {
                      setCursor(history.at(-1));
                      setHistory((h) => h.slice(0, -1));
                    }
                  : undefined
              }
              next={
                read.data?.nextCursor
                  ? () => {
                      setHistory((h) => [...h, cursor]);
                      setCursor(read.data?.nextCursor ?? undefined);
                    }
                  : undefined
              }
            />
          }
        />
      )}
    </Page>
  );
}

/**
 * Upcoming: dated lots first; after the last dated page, the lots announced
 * without a date (watch only, 2026-11-14).
 */
async function readUpcomingWithComingSoon(cursor?: string, q?: string) {
  const page = await readUpcomingDeals(apiUrl, cursor, q);
  if (page.nextCursor) return page;
  const soon = await readComingSoonDeals(apiUrl, undefined, 50, q).catch(
    () => null,
  );
  return soon ? { ...page, items: [...page.items, ...soon.items] } : page;
}

/** Results heading for a shortcut, in sentence case. */
function collectionTitle(collection: BrowseCollection) {
  return (
    {
      'All Deals': 'All deals',
      'Top Deals': 'Top deals',
      'Ending Soon': 'Ending soon',
      'Instant Win': 'Instant Win',
      Upcoming: 'Upcoming deals',
    } satisfies Record<BrowseCollection, string>
  )[collection];
}
