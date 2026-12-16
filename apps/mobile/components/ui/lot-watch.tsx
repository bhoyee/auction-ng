import { useEffect, useState } from 'react';
import { Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { Heart } from 'lucide-react-native';
import { createBuyerClient } from '@auction-ng/api-client/buyers';
import { apiUrl } from '../../lib/config';
import { useBuyerActivity } from '../../lib/buyer-activity';
import { useLiveRead } from '../../lib/live-read';
import { useSession } from '../../lib/session';
import { n } from './native-styles';
import { colors } from './styles';

/**
 * The heart beside Share on the item page, as on the website (owner request
 * 2026-12-16). Yellow when the item is on the buyer's watchlist.
 */
export function LotWatch({
  lotId,
  onMessage,
}: {
  lotId: string;
  onMessage: (tone: 'success' | 'error', message: string) => void;
}) {
  const router = useRouter();
  const activity = useBuyerActivity();
  const { session, manager } = useSession();
  const [busy, setBusy] = useState(false);
  // What the last tap saved, shown until the server's answer is read again.
  const [tapped, setTapped] = useState<boolean>();
  const status = useLiveRead(
    () =>
      session
        ? manager.run((c) => createBuyerClient(apiUrl, c).watched([lotId]))
        : Promise.resolve({ lotIds: [] as string[] }),
    [lotId],
  );
  useEffect(() => setTapped(undefined), [status.data]);
  const watching = tapped ?? status.data?.lotIds.includes(lotId) ?? false;
  async function toggle() {
    if (!session)
      return router.push({
        pathname: '/sign-in',
        params: { next: `/lots/${lotId}` },
      });
    if (busy) return;
    // Until we know, a tap could remove an item the buyer meant to save.
    if (!status.data) {
      status.refresh();
      return onMessage(
        'error',
        'Your watchlist is still loading. Check your connection, then tap again.',
      );
    }
    setBusy(true);
    try {
      await manager.run((c) =>
        createBuyerClient(apiUrl, c).watch(lotId, !watching),
      );
      setTapped(!watching);
      status.refresh();
      activity.refresh();
      onMessage(
        'success',
        watching ? 'Removed from your watchlist.' : 'Added to your watchlist.',
      );
    } catch {
      onMessage(
        'error',
        'Could not update your watchlist. Check your connection and retry.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Pressable
      style={n.icon}
      accessibilityRole="button"
      accessibilityLabel={
        watching ? 'Remove from watchlist' : 'Add to watchlist'
      }
      accessibilityState={{ selected: watching, busy }}
      onPress={() => void toggle()}
    >
      <Heart
        color={colors['indigo-900']}
        fill={watching ? colors['danfo-400'] : 'none'}
      />
    </Pressable>
  );
}
