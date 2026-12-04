import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { readWalletStatus } from '@auction-ng/api-client/wallet-balance';
import { Body, Button } from './ui/controls';
import { n } from './ui/native-styles';
import { useSession } from '../lib/session';
import { useLiveRead } from '../lib/live-read';
import { apiUrl } from '../lib/config';

/**
 * Whether finance put the signed-in buyer's wallet on hold. Read on focus and
 * once a minute; a failed read counts as not frozen because the server still
 * refuses blocked actions with the same message.
 */
export function useWalletFrozen() {
  const { manager, session } = useSession();
  const status = useLiveRead(
    () => manager.run((c) => readWalletStatus(apiUrl, c)),
    [session?.user.id],
    60000,
    Boolean(session),
  );
  return status.data?.frozen === true;
}

/** The staff reason is never shown; buyers only see that the wallet is on hold. */
export function WalletHoldNotice({ message }: { message: string }) {
  const router = useRouter();
  return (
    <View accessibilityLiveRegion="polite" style={n.hold}>
      <Body>{message}</Body>
      <Button
        size="small"
        variant="secondary"
        onPress={() => router.push('/support')}
      >
        Contact support
      </Button>
    </View>
  );
}
