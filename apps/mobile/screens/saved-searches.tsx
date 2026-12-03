import { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Search, Trash2 } from 'lucide-react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import { createSavedSearchClient } from '@auction-ng/api-client/saved-searches';
import { createCatalogueClient } from '@auction-ng/api-client';
import { savedSearchRules } from '@auction-ng/shared/saved-search-schemas';
import { formatNaira } from '@auction-ng/shared/money';
import { Page, Notice, Loading, Private } from '../components/ui/page';
import { Body, Button } from '../components/ui/controls';
import { n } from '../components/ui/native-styles';
import { colors } from '../components/ui/styles';
import { useLiveRead } from '../lib/live-read';
import { useSession } from '../lib/session';
import { apiUrl } from '../lib/config';
import { searchParams } from '../lib/mobile-search';

const x = StyleSheet.create({
  badge: {
    paddingHorizontal: t.spacing.sm,
    paddingVertical: 2,
    borderRadius: t.radius.control,
    backgroundColor: t.colors['danfo-400'],
  },
  badgeText: { color: t.colors.ink, fontSize: 12, fontWeight: '700' },
  remove: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.xs,
    minHeight: t.layout.touch,
    paddingHorizontal: t.spacing.sm,
  },
  removeText: { color: t.colors['outbid-600'], fontWeight: '600' },
});

/** Saved searches (2026-11-28): same as the website's Saved searches page. */
export function SavedSearchesScreen() {
  const { manager, session, online } = useSession();
  const router = useRouter();
  const [message, setMessage] = useState<{
    text: string;
    tone: 'success' | 'error';
  }>();
  const [busy, setBusy] = useState<string>();
  const read = useLiveRead(
    () => manager.run((c) => createSavedSearchClient(apiUrl, c).list()),
    [session?.user.id],
    30000,
  );
  const names = useLiveRead(async () => {
    const catalogue = createCatalogueClient(apiUrl);
    const [categories, locations] = await Promise.all([
      catalogue.categories({ limit: 50 }),
      catalogue.locations({ limit: 50 }),
    ]);
    return new Map(
      [...categories.items, ...locations.items].map((row) => [
        row.id,
        row.name,
      ]),
    );
  }, []);
  const page = read.data;

  async function act(id: string, run: () => Promise<unknown>, done: string) {
    if (!online) {
      setMessage({
        text: 'You’re offline. Reconnect, then try again.',
        tone: 'error',
      });
      return;
    }
    setBusy(id);
    try {
      await run();
      setMessage({ text: done, tone: 'success' });
      read.refresh();
    } catch {
      setMessage({
        text: 'That didn’t save. Check your connection and try again.',
        tone: 'error',
      });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Page title="Saved searches">
      <Private>
        <View style={n.content}>
          <Body tone="secondary">
            We tell you in your notifications when a new deal matches, and email
            you a summary at 8:00 am.
          </Body>
          <Notice message={read.error} onClose={read.refresh} />
          {message && (
            <Notice
              tone={message.tone}
              message={message.text}
              onClose={() => setMessage(undefined)}
            />
          )}
          {!page && !read.error && <Loading />}
          {page && !page.enabled && (
            <View style={n.surface}>
              <Body tone="section">Saved searches are paused</Body>
              <Body>Search alerts are switched off for now.</Body>
            </View>
          )}
          {page?.enabled && (
            <>
              <View style={n.between}>
                <Body tone="secondary">
                  {page.items.length} of {page.limit} saved
                </Body>
              </View>
              <View style={[n.surface, n.between]}>
                <View style={n.grow}>
                  <Body style={n.bold}>Daily email at 8:00 am</Body>
                  <Body tone="secondary">
                    One summary of new matches each morning.
                  </Body>
                </View>
                <Switch
                  accessibilityLabel="Daily email at 8:00 am"
                  value={page.digest}
                  disabled={busy === 'digest'}
                  onValueChange={(digest) =>
                    void act(
                      'digest',
                      () =>
                        manager.run((c) =>
                          createSavedSearchClient(apiUrl, c).setDigest(digest),
                        ),
                      digest
                        ? 'Daily email turned on.'
                        : 'Daily email turned off. Alerts still appear in your notifications.',
                    )
                  }
                />
              </View>
              {page.items.length === 0 ? (
                <View style={n.surface}>
                  <Body tone="section">No saved searches yet</Body>
                  <Body>
                    Search for something you want, then tap “Save search &
                    notify me”. We’ll tell you when a matching deal goes live.
                  </Body>
                  <Button
                    variant="secondary"
                    onPress={() => router.push('/browse')}
                  >
                    Browse deals
                  </Button>
                </View>
              ) : (
                page.items.map((item) => {
                  const filters = [
                    item.categoryId
                      ? (names.data?.get(item.categoryId) ?? 'One category')
                      : null,
                    item.locationId
                      ? (names.data?.get(item.locationId) ?? 'One pickup point')
                      : null,
                    item.maxPriceKobo != null
                      ? `up to ${formatNaira(item.maxPriceKobo)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <View key={item.id} style={n.surface}>
                      <View style={n.row}>
                        <Search size={20} color={colors['indigo-900']} />
                        <Body tone="detail" style={[n.grow, n.bold]}>
                          “{item.query}”
                        </Body>
                        {item.newMatches > 0 && (
                          <View style={x.badge}>
                            <Text style={x.badgeText}>
                              {item.newMatches} new
                            </Text>
                          </View>
                        )}
                      </View>
                      {!!filters && <Body tone="secondary">{filters}</Body>}
                      <View style={n.between}>
                        <Body style={n.grow}>Email me straight away</Body>
                        <Switch
                          accessibilityLabel={`Email me straight away for ${item.query}`}
                          value={item.instantEmail}
                          disabled={busy === item.id}
                          onValueChange={(instantEmail) =>
                            void act(
                              item.id,
                              () =>
                                manager.run((c) =>
                                  createSavedSearchClient(
                                    apiUrl,
                                    c,
                                  ).setInstantEmail(item.id, instantEmail),
                                ),
                              instantEmail
                                ? `We’ll email you straight away (up to ${savedSearchRules.instantPerDay} a day).`
                                : 'Straight-away emails turned off.',
                            )
                          }
                        />
                      </View>
                      <View style={n.between}>
                        <Button
                          size="small"
                          onPress={() => {
                            if (item.newMatches > 0)
                              void manager
                                .run((c) =>
                                  createSavedSearchClient(apiUrl, c).viewed(
                                    item.id,
                                  ),
                                )
                                .catch(() => {});
                            router.push({
                              pathname: '/browse',
                              params: searchParams(item),
                            });
                          }}
                        >
                          View deals
                        </Button>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Remove saved search ${item.query}`}
                          disabled={busy === `remove:${item.id}`}
                          style={x.remove}
                          onPress={() =>
                            void act(
                              `remove:${item.id}`,
                              () =>
                                manager.run((c) =>
                                  createSavedSearchClient(apiUrl, c).remove(
                                    item.id,
                                  ),
                                ),
                              `Removed “${item.query}”.`,
                            )
                          }
                        >
                          <Trash2 size={18} color={colors['outbid-600']} />
                          <Text style={x.removeText}>Remove</Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })
              )}
              <Body tone="fine">
                Straight-away emails are limited to{' '}
                {savedSearchRules.instantPerDay} a day. Any more go into your
                8:00 am email.
              </Body>
            </>
          )}
        </View>
      </Private>
    </Page>
  );
}
