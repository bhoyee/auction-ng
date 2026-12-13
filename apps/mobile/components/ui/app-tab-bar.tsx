import { useState } from 'react';
import { useRouter, useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../../lib/session';
import { useBuyerActivity } from '../../lib/buyer-activity';
import { appTabTargets } from '../../lib/tab-bar-layout';
import { GuestMoreSheet } from './guest-more';
import { TabBarView } from './tab-bar';

/**
 * The tab bar on pages outside the five tab screens (owner, 2026-12-13:
 * "like Amazon's app"). No tab is highlighted because the page sits inside
 * one; tapping a tab goes back to it. Tab screens already have their own.
 */
export function AppTabBar() {
  const router = useRouter();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const { counts } = useBuyerActivity();
  const [moreOpen, setMoreOpen] = useState(false);
  if (segments[0] === '(tabs)') return null;
  const signedIn = !!session;
  return (
    <>
      <TabBarView
        bottomInset={insets.bottom}
        signedIn={signedIn}
        watching={counts?.watching}
        items={appTabTargets(signedIn).map((tab) => ({
          name: tab.name,
          title: tab.title,
          focused: false,
          onPress: () =>
            tab.href === null ? setMoreOpen(true) : router.navigate(tab.href),
        }))}
      />
      <GuestMoreSheet open={moreOpen} onClose={() => setMoreOpen(false)} />
    </>
  );
}
