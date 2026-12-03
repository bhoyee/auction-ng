import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createSearchHistoryClient } from '@auction-ng/api-client/search-history';
import {
  addRecentSearch,
  normaliseSearch,
  readRecentSearches,
  searchHistoryRules,
  searchKey,
} from '@auction-ng/shared/search-history';
import { useSession } from './session';
import { apiUrl } from './config';

const key = searchHistoryRules.storageKey;

/**
 * Recent searches (2026-11-28), like the website: signed-in buyers keep them
 * on their account; guests keep up to 8 on the phone, moved to the account
 * when they sign in.
 */
export function useRecentSearches() {
  const { session, manager } = useSession();
  const owner = session?.user.id;
  const [items, setItems] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const local = readRecentSearches(
        await AsyncStorage.getItem(key).catch(() => null),
      );
      if (!owner) {
        if (active) setItems(local);
        return;
      }
      try {
        const history = await manager.run((c) => {
          const client = createSearchHistoryClient(apiUrl, c);
          return local.length
            ? client.record(local.slice(0, searchHistoryRules.maxPerRequest))
            : client.list();
        });
        await AsyncStorage.removeItem(key).catch(() => {});
        if (active)
          setItems(
            history.items
              .map((item) => item.query)
              .slice(0, searchHistoryRules.shown),
          );
      } catch {
        // Recent searches are a convenience; the search box still works.
      }
    })();
    return () => {
      active = false;
    };
  }, [owner, manager]);

  const saveLocal = useCallback(async (next: string[]) => {
    setItems(next);
    await AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => {});
  }, []);

  const record = useCallback(
    (text: string) => {
      const query = normaliseSearch(text);
      if (!query) return;
      if (!owner) {
        void saveLocal(addRecentSearch(items, query));
        return;
      }
      setItems((list) =>
        addRecentSearch(list, query, searchHistoryRules.shown),
      );
      void manager
        .run((c) => createSearchHistoryClient(apiUrl, c).record([query]))
        .catch(() => {});
    },
    [owner, items, manager, saveLocal],
  );

  const remove = useCallback(
    (text: string) => {
      const next = items.filter((item) => searchKey(item) !== searchKey(text));
      if (!owner) {
        void saveLocal(next);
        return;
      }
      setItems(next);
      void manager
        .run((c) => createSearchHistoryClient(apiUrl, c).remove(text))
        .catch(() => {});
    },
    [owner, items, manager, saveLocal],
  );

  const clear = useCallback(() => {
    if (!owner) {
      void saveLocal([]);
      return;
    }
    setItems([]);
    void manager
      .run((c) => createSearchHistoryClient(apiUrl, c).clear())
      .catch(() => {});
  }, [owner, manager, saveLocal]);

  return { items, record, remove, clear };
}
