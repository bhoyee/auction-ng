import { useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Info, TriangleAlert } from 'lucide-react-native';
import { mobileTheme as t } from '@auction-ng/ui';
import { readServiceNotice } from '@auction-ng/api-client/service-notice';
import type { ServiceNotice } from '@auction-ng/shared/service-notice';
import { apiUrl } from '../../lib/config';
import { Body } from './controls';
import { colors } from './styles';

// Status message for buyers (2026-12-17): the same message as the website,
// checked on open, every minute and when the app comes back. A tap hides it
// until the message changes.
let hiddenKey: string | undefined;
const keyOf = (n: ServiceNotice) => n.endsAt + '|' + n.message;

export function ServiceNoticeBanner() {
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<ServiceNotice | null>(null);
  const [hidden, setHidden] = useState(hiddenKey);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let active = true;
    const load = () =>
      void readServiceNotice(apiUrl).then((value) => {
        if (!active) return;
        setNotice(value);
        setNow(Date.now());
      });
    load();
    const timer = setInterval(load, 60_000);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => {
      active = false;
      clearInterval(timer);
      listener.remove();
    };
  }, []);
  if (!notice || hidden === keyOf(notice)) return null;
  if (new Date(notice.endsAt).getTime() <= now) return null;
  const warning = notice.tone === 'warning';
  const Icon = warning ? TriangleAlert : Info;
  const ink = warning ? colors.ink : colors.surface;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={notice.message + ' Tap to hide.'}
      onPress={() => {
        hiddenKey = keyOf(notice);
        setHidden(hiddenKey);
      }}
      style={[
        local.banner,
        { top: insets.top + t.spacing.sm },
        warning ? local.warning : local.info,
      ]}
    >
      <View style={local.row}>
        <Icon size={18} color={ink} />
        <Body tone="fine" style={[local.text, { color: ink }]}>
          {notice.message}
        </Body>
      </View>
      <Body tone="fine" style={[local.hint, { color: ink }]}>
        Tap to hide
      </Body>
    </Pressable>
  );
}

const local = StyleSheet.create({
  banner: {
    position: 'absolute',
    left: t.spacing.lg,
    right: t.spacing.lg,
    zIndex: 95,
    minHeight: t.layout.touch,
    padding: t.spacing.md,
    borderRadius: t.radius.card,
    gap: t.spacing.xs,
  },
  info: { backgroundColor: colors['indigo-900'] },
  warning: { backgroundColor: colors['danfo-400'] },
  row: { flexDirection: 'row', gap: t.spacing.sm, alignItems: 'flex-start' },
  text: { flex: 1, fontWeight: '700' },
  hint: { opacity: 0.85 },
});
