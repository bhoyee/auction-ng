import { View, Pressable, ActivityIndicator } from 'react-native';
import { KeyboardFormScroll } from './keyboard-form-scroll';
import { useRouter } from 'expo-router';
import { ChevronLeft, X } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type ReactNode } from 'react';
import { Body, Button } from './controls';
import { colors } from './styles';
import { n } from './native-styles';
import { useSession } from '../../lib/session';
import { ACCOUNT_REVIEW_MESSAGE } from '@auction-ng/shared/withdrawal-review';
import { AppTabBar } from './app-tab-bar';
export function Page({
  title,
  children,
  back = true,
  onBack,
  scroll = true,
  scrollToTopKey,
  tabBar = true,
}: {
  title: string;
  children: ReactNode;
  back?: boolean;
  /** Where the header back arrow goes instead of the previous screen. */
  onBack?: () => void;
  scroll?: boolean;
  scrollToTopKey?: number;
  /** Sign-in screens hide the tab bar to stay focused. */
  tabBar?: boolean;
}) {
  const router = useRouter();
  const { online, session } = useSession();
  return (
    <SafeAreaView style={n.pageTop} edges={['top', 'left', 'right']}>
      <View style={[n.between, n.bar]}>
        {back && (
          <Pressable
            style={n.barIcon}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() =>
              onBack
                ? onBack()
                : router.canGoBack()
                  ? router.back()
                  : router.replace('/')
            }
          >
            <ChevronLeft color={colors.surface} />
          </Pressable>
        )}
        <Body
          tone="section"
          accessibilityRole="header"
          style={[n.grow, n.bold, n.barTitle]}
        >
          {title}
        </Body>
      </View>
      <View style={n.pageBody}>
        {!online && (
          <View style={n.warning}>
            <Body tone="secondary">
              You are offline. Prices and payments need a fresh connection.
            </Body>
          </View>
        )}
        {session?.user.status === 'suspended' && (
          <View style={n.warning} accessibilityLiveRegion="polite">
            <Body tone="secondary">{ACCOUNT_REVIEW_MESSAGE}</Body>
          </View>
        )}
        {scroll ? (
          <KeyboardFormScroll scrollToTopKey={scrollToTopKey}>
            {children}
          </KeyboardFormScroll>
        ) : (
          children
        )}
        {tabBar && <AppTabBar />}
      </View>
    </SafeAreaView>
  );
}
export function Notice({
  message,
  tone = 'error',
  onClose,
  compact = false,
}: {
  message: string;
  tone?: 'error' | 'success' | 'warning';
  onClose?: () => void;
  compact?: boolean;
}) {
  if (!message) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        n.row,
        tone === 'error'
          ? n.danger
          : tone === 'success'
            ? n.success
            : n.warning,
      ]}
    >
      <Body
        tone={compact ? 'fine' : 'body'}
        style={[n.grow, tone !== 'warning' && n.white]}
      >
        {message}
      </Body>
      {onClose && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss message"
          style={n.icon}
          onPress={onClose}
        >
          <X
            color={tone === 'warning' ? colors.ink : colors.surface}
            size={18}
          />
        </Pressable>
      )}
    </View>
  );
}
export function Loading() {
  return (
    <ActivityIndicator
      color={colors['indigo-900']}
      accessibilityLabel="Loading"
    />
  );
}
export function Private({ children }: { children: ReactNode }) {
  const { session, ready, error, retry } = useSession();
  const router = useRouter();
  if (!ready) return <Loading />;
  if (!session)
    return (
      <View style={n.surface}>
        <Body tone="section">Your account, all in one place.</Body>
        <Body>
          Sign in to bid, save your favourite lots and manage your orders.
        </Body>
        {error && <Notice message={error} />}
        <Button onPress={() => router.push('/sign-in')}>Sign in</Button>
        {error && <Button onPress={retry}>Retry connection</Button>}
      </View>
    );
  return children;
}
export function Pagination({
  previous,
  next,
}: {
  previous?: () => void;
  next?: () => void;
}) {
  return (
    <View style={n.between}>
      <Button variant="secondary" disabled={!previous} onPress={previous}>
        Previous
      </Button>
      <Button disabled={!next} onPress={next}>
        Next
      </Button>
    </View>
  );
}
