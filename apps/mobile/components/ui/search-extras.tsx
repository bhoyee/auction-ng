import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { BellRing, History, PackageSearch, X } from 'lucide-react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import {
  createSavedSearchClient,
  savedSearchAvailability,
} from '@auction-ng/api-client/saved-searches';
import { ApiError } from '@auction-ng/api-client/auth';
import { Body, Button } from './controls';
import { colors } from './styles';
import { useSession } from '../../lib/session';
import { apiUrl } from '../../lib/config';
import { shorterSearch, type SearchFilters } from '../../lib/mobile-search';

const PENDING_KEY = 'giddydeal-pending-saved-search';

const x = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.xs,
    minHeight: t.layout.touch,
    paddingLeft: t.spacing.md,
    borderWidth: 1,
    borderColor: t.colors.line,
    borderRadius: t.radius.control,
    backgroundColor: t.colors.surface,
  },
  chipText: { color: t.colors.ink, fontSize: 15 },
  chipRemove: {
    width: t.layout.touch,
    height: t.layout.touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: t.spacing.md,
  },
  link: {
    minHeight: t.layout.touch,
    justifyContent: 'center',
    paddingHorizontal: t.spacing.sm,
  },
  linkText: { color: t.colors['indigo-900'], fontWeight: '600' },
  card: {
    backgroundColor: t.colors.surface,
    borderWidth: 1,
    borderColor: t.colors.line,
    borderRadius: t.radius.card,
    padding: t.spacing.lg,
    gap: t.spacing.md,
  },
  saved: { color: t.colors['win-600'] },
});

/** Recent searches under the search box: tap to search, ✕ to remove. */
export function RecentSearchChips({
  items,
  onPick,
  onRemove,
  onClear,
}: {
  items: string[];
  onPick: (query: string) => void;
  onRemove: (query: string) => void;
  onClear: () => void;
}) {
  if (!items.length) return null;
  return (
    <View style={{ gap: t.spacing.sm }}>
      <View style={x.header}>
        <View style={{ flexDirection: 'row', gap: t.spacing.xs }}>
          <History size={16} color={colors['slate-600']} />
          <Body tone="secondary">Recent searches</Body>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear all recent searches"
          style={x.link}
          onPress={onClear}
        >
          <Text style={x.linkText}>Clear all</Text>
        </Pressable>
      </View>
      <View style={x.chips}>
        {items.map((item) => (
          <View key={item} style={x.chip}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Search for ${item}`}
              onPress={() => onPick(item)}
              style={{ minHeight: t.layout.touch, justifyContent: 'center' }}
            >
              <Text style={x.chipText} numberOfLines={1}>
                {item}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${item} from recent searches`}
              style={x.chipRemove}
              onPress={() => onRemove(item)}
            >
              <X size={16} color={colors['slate-600']} />
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  );
}

/** "Save search & notify me". Hidden while saved searches are switched off. */
export function SaveSearchBar({ search }: { search: SearchFilters }) {
  const { session, manager } = useSession();
  const router = useRouter();
  const owner = session?.user.id;
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<
    'idle' | 'saving' | 'saved' | 'full' | 'error'
  >('idle');
  const [savedId, setSavedId] = useState<string>();
  const resumed = useRef(false);
  const signature = JSON.stringify(search);

  useEffect(() => {
    let active = true;
    savedSearchAvailability(apiUrl)
      .then((value) => {
        if (active) setEnabled(value.enabled);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  // A new search starts fresh.
  useEffect(() => {
    setState('idle');
    setSavedId(undefined);
  }, [signature]);

  async function save(input: SearchFilters) {
    setState('saving');
    try {
      const result = await manager.run((c) =>
        createSavedSearchClient(apiUrl, c).save({
          query: input.q,
          ...(input.categoryId ? { categoryId: input.categoryId } : {}),
          ...(input.locationId ? { locationId: input.locationId } : {}),
          ...(input.maxPriceKobo ? { maxPriceKobo: input.maxPriceKobo } : {}),
        }),
      );
      setSavedId(result.id);
      setState('saved');
    } catch (error) {
      setState(
        error instanceof ApiError && error.status === 409 ? 'full' : 'error',
      );
    }
  }
  // Back from sign-in: save the search the guest chose, once.
  useEffect(() => {
    if (!enabled || !owner || resumed.current) return;
    resumed.current = true;
    void AsyncStorage.getItem(PENDING_KEY)
      .then(async (raw) => {
        if (!raw) return;
        await AsyncStorage.removeItem(PENDING_KEY);
        const pending = JSON.parse(raw) as SearchFilters;
        if (pending.q === search.q) await save(pending);
      })
      .catch(() => {});
    // save() reads the latest session; running once per sign-in is intended.
  }, [enabled, owner]);

  if (!enabled) return null;
  if (state === 'saved')
    return (
      <View style={[x.header, x.card]} accessibilityLiveRegion="polite">
        <Body style={[{ flex: 1 }, x.saved]}>
          Search saved. We’ll tell you when a matching deal goes live.
        </Body>
        <Button
          variant="ghost"
          size="small"
          onPress={() => {
            if (!savedId) return;
            void manager
              .run((c) => createSavedSearchClient(apiUrl, c).remove(savedId))
              .then(() => {
                setSavedId(undefined);
                setState('idle');
              })
              .catch(() => setState('error'));
          }}
        >
          Undo
        </Button>
      </View>
    );
  return (
    <View style={{ gap: t.spacing.sm }}>
      <Pressable
        accessibilityRole="button"
        disabled={state === 'saving'}
        onPress={() => {
          if (owner) {
            void save(search);
            return;
          }
          void AsyncStorage.setItem(PENDING_KEY, JSON.stringify(search))
            .catch(() => {})
            .finally(() => router.push('/sign-in'));
        }}
        style={({ pressed }) => [
          x.chip,
          {
            alignSelf: 'flex-start',
            paddingRight: t.spacing.md,
            borderColor: t.colors['indigo-900'],
            opacity: pressed || state === 'saving' ? 0.7 : 1,
          },
        ]}
      >
        <BellRing size={18} color={colors['indigo-900']} />
        <Text style={x.linkText}>
          {state === 'saving' ? 'Saving…' : 'Save search & notify me'}
        </Text>
      </Pressable>
      {!owner && (
        <Body tone="fine">
          Sign in or create an account to get alerts for this search.
        </Body>
      )}
      {state === 'full' && (
        <Body tone="fine" style={{ color: t.colors['outbid-600'] }}>
          You already have 20 saved searches. Remove one in Saved searches to
          save this one.
        </Body>
      )}
      {state === 'error' && (
        <Body tone="fine" style={{ color: t.colors['outbid-600'] }}>
          That didn’t save. Check your connection and try again.
        </Body>
      )}
    </View>
  );
}

/** Nothing matched: tips, a shorter search, saving the search and categories. */
export function NoResultsCard({
  search,
  categories,
  onSearch,
  onCategory,
}: {
  search: SearchFilters;
  categories: { id: string; name: string }[];
  onSearch: (query: string) => void;
  onCategory: (id: string) => void;
}) {
  const shorter = shorterSearch(search.q);
  return (
    <View style={x.card}>
      <PackageSearch size={28} color={colors['indigo-900']} />
      <Body tone="section">No deals for “{search.q}” right now</Body>
      <Body tone="secondary">
        New items are listed every day. Check the spelling, or try fewer or more
        general words.
      </Body>
      {shorter && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Search for ${shorter}`}
          style={x.link}
          onPress={() => onSearch(shorter)}
        >
          <Text style={x.linkText}>Try “{shorter}”</Text>
        </Pressable>
      )}
      <SaveSearchBar search={search} />
      {categories.length > 0 && (
        <View style={{ gap: t.spacing.sm }}>
          <Body style={{ fontWeight: '600' }}>Browse categories</Body>
          <View style={x.chips}>
            {categories.slice(0, 6).map((category) => (
              <Pressable
                key={category.id}
                accessibilityRole="button"
                onPress={() => onCategory(category.id)}
                style={[x.chip, { paddingRight: t.spacing.md }]}
              >
                <Text style={x.chipText}>{category.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}
