'use client';
import dynamic from 'next/dynamic';
import { BrandLogo } from '@auction-ng/ui/web/brand-logo';
import { useEffect, useState, type ReactNode } from 'react';
import {
  CategoryStrip,
  MarketplaceHeader,
  type MarketplaceCategory,
} from '@auction-ng/ui/web/marketplace';
import { OfflineBanner } from '@auction-ng/ui/web/offline-banner';
import { ACCOUNT_REVIEW_MESSAGE } from '@auction-ng/shared/withdrawal-review';
import { Toast } from '@auction-ng/ui/web/toast';
import { apiUrl, useBuyer } from '../lib/session';
import { usePathname, useRouter } from 'next/navigation';
import {
  BellRing,
  Heart,
  UserRound,
  ChevronDown,
  LogOut,
  ArrowUpRight,
  Wallet,
  Gavel,
  ReceiptText,
  QrCode,
  Settings,
  ShieldAlert,
} from '@auction-ng/ui/web/icons';
import { MarketplaceSearch } from './marketplace-search';
import { AppDownloadBar } from '@auction-ng/ui/web/app-download-bar';
import { dismissAppBar } from '../lib/app-bar';
import { StickyMarketplaceHeader } from '@auction-ng/ui/web/sticky-marketplace-header';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { BuyerSkeleton } from '@auction-ng/ui/web/buyer';
import { WatchlistCount } from '@auction-ng/ui/web/watchlist-count';
import { useWatchlistCount } from '../lib/watchlist-count';
import { useSavedSearchCount } from '../lib/saved-search-count';
import { useSupportUnread } from '../lib/support-unread';
import { SupportChat } from './support-chat';

// Rendered only for signed-in buyers, so guests never download it.
const BuyerNotifications = dynamic(
  () => import('./signed-in-extras').then((m) => m.BuyerNotifications),
  { ssr: false },
);
const PurchaseUnlockHost = dynamic(
  () => import('./signed-in-extras').then((m) => m.PurchaseUnlockHost),
  { ssr: false },
);
const IdRequestBanner = dynamic(
  () => import('./signed-in-extras').then((m) => m.IdRequestBanner),
  { ssr: false },
);
const BuyerTwoFactorReminder = dynamic(
  () => import('./signed-in-extras').then((m) => m.BuyerTwoFactorReminder),
  { ssr: false },
);
// The account menu frame: only signed-in account pages show it.
const loadBuyerPortal = () =>
  import('@auction-ng/ui/web/buyer-portal').then((m) => m.BuyerPortal);
const BuyerPortal = dynamic(loadBuyerPortal, {
  ssr: false,
  loading: () => (
    <BuyerPage narrow title="Your account">
      <BuyerSkeleton />
    </BuyerPage>
  ),
});

export function BuyerShell({
  children,
  categories,
  whatsappHref,
  footer,
}: {
  children: ReactNode;
  categories: MarketplaceCategory[];
  whatsappHref?: string;
  footer: ReactNode;
}) {
  const { tokens, ready, deviceId, auth, logout: endSession } = useBuyer();
  const [balance, setBalance] = useState<{
    userId: string;
    availableKobo: number;
  }>();
  const displayedBalance =
    tokens && balance?.userId === tokens.user.id
      ? balance.availableKobo
      : undefined;
  const watchlistCount = useWatchlistCount();
  const savedSearchCount = useSavedSearchCount();
  const supportUnread = useSupportUnread();
  const [awaitingPickup, setAwaitingPickup] = useState<number>();
  const watchlistLabel =
    watchlistCount === undefined
      ? 'Watchlist'
      : `Watchlist, ${watchlistCount} saved items`;
  const router = useRouter();
  const pathname = usePathname();
  const portalPage = [
    '/account',
    '/wallet',
    '/awaiting-pickup',
    '/check-in',
    '/shipments',
    '/watchlist',
    '/saved-searches',
    '/purchase-history',
    '/my-bids',
    '/invoices',
    '/pickup-passes',
    '/customer-service',
  ].some((path) => pathname === path || pathname.startsWith(`${path}/`));

  // Fetch the menu while the session check runs, so account pages don't wait.
  // A failed download is retried when the page renders it.
  useEffect(() => {
    if (portalPage) void loadBuyerPortal().catch(() => undefined);
  }, [portalPage]);

  const [offline, setOffline] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [buyerNotice, setBuyerNotice] = useState('');
  useEffect(() => {
    setBuyerNotice('');
    const notice = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (
        tokens &&
        detail &&
        typeof detail === 'object' &&
        'userId' in detail &&
        detail.userId === tokens.user.id &&
        'message' in detail &&
        typeof detail.message === 'string'
      )
        setBuyerNotice(detail.message);
    };
    window.addEventListener('auction-ng-buyer-notice', notice);
    return () => window.removeEventListener('auction-ng-buyer-notice', notice);
  }, [tokens?.user.id]);
  const [signingOut, setSigningOut] = useState(false);
  useEffect(() => {
    document
      .querySelectorAll<HTMLDetailsElement>('.agn-menu[open]')
      .forEach((menu) => {
        menu.open = false;
      });
  }, [pathname]);
  useEffect(() => {
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      document
        .querySelectorAll<HTMLDetailsElement>('.agn-menu[open]')
        .forEach((menu) => {
          if (
            event instanceof KeyboardEvent ||
            !(event.target instanceof Node) ||
            !menu.contains(event.target)
          ) {
            menu.open = false;
            if (event instanceof KeyboardEvent)
              menu.querySelector('summary')?.focus();
          }
        });
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setBalance(undefined);
    if (!tokens || !portalPage) return;
    const credentials = { accessToken: tokens.accessToken, deviceId };
    const refresh = () => {
      if (document.hidden || !navigator.onLine) return;
      void import('@auction-ng/api-client/wallet-balance')
        .then(({ readWalletBalance }) => readWalletBalance(apiUrl, credentials))
        .then((value) => {
          if (active)
            setBalance({
              userId: tokens.user.id,
              availableKobo: value.availableKobo,
            });
        })
        .catch(() => {
          if (active) setBalance(undefined);
        });
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    window.addEventListener('auction-ng-wallet-change', refresh);
    window.addEventListener('auction-ng-wallet-balance-refresh', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('auction-ng-wallet-change', refresh);
      window.removeEventListener('auction-ng-wallet-balance-refresh', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tokens, deviceId, portalPage]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  if (pathname === '/design') return <>{children}</>;
  const authenticationPage =
    pathname === '/sign-in' ||
    pathname === '/sign-up' ||
    pathname === '/forgot-password';
  const logout = () => {
    if (!auth || signingOut) return;
    setSigningOut(true);
    void endSession()
      .catch(() =>
        setAccountError(
          'Sign out could not be completed. Check your connection and try again.',
        ),
      )
      .finally(() => setSigningOut(false));
  };
  return (
    <div
      data-buyer-ready={ready}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          !(event.target instanceof Element)
        )
          return;
        const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
        anchor?.closest('details')?.removeAttribute('open');
        if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
        const url = new URL(anchor.href);
        if (url.origin !== window.location.origin) return;
        event.preventDefault();
        router.push(url.pathname + url.search + url.hash);
      }}
    >
      {authenticationPage ? (
        <header className="agn-auth-header">
          <div className="agn-container">
            <a href="/" className="agn-wordmark">
              <BrandLogo />
            </a>
            <a href="/">Back to deals</a>
          </div>
        </header>
      ) : (
        <>
          <AppDownloadBar onDismiss={dismissAppBar} />
          <StickyMarketplaceHeader>
            <MarketplaceHeader
              signedIn={Boolean(tokens)}
              whatsappHref={whatsappHref}
              search={<MarketplaceSearch categories={categories} />}
              actions={
                tokens ? (
                  <>
                    <a
                      className="agn-icon-link agn-watch-link"
                      href="/watchlist"
                      aria-label={watchlistLabel}
                    >
                      <Heart size={20} />
                      <WatchlistCount count={watchlistCount} />
                    </a>
                    <BuyerNotifications onAwaitingPickup={setAwaitingPickup} />
                    <details className="agn-menu">
                      <summary aria-label="Account menu">
                        <UserRound size={20} />
                        <ChevronDown size={15} />
                      </summary>
                      <div className="agn-account-menu">
                        <a href="/watchlist" aria-label={watchlistLabel}>
                          <Heart size={18} aria-hidden="true" />
                          Watchlist <WatchlistCount count={watchlistCount} />
                        </a>
                        <a
                          href="/saved-searches"
                          aria-label={
                            savedSearchCount
                              ? `Saved searches, ${savedSearchCount} new deals`
                              : undefined
                          }
                        >
                          <BellRing size={18} aria-hidden="true" />
                          Saved searches{' '}
                          {!!savedSearchCount && (
                            <span
                              className="agn-watch-count"
                              aria-hidden="true"
                            >
                              {savedSearchCount > 99 ? '99+' : savedSearchCount}
                            </span>
                          )}
                        </a>
                        <a href="/wallet">
                          <Wallet size={18} aria-hidden="true" />
                          Wallet
                        </a>
                        <a href="/my-bids">
                          <Gavel size={18} aria-hidden="true" />
                          My bids
                        </a>
                        <a href="/invoices">
                          <ReceiptText size={18} aria-hidden="true" />
                          Invoices
                        </a>
                        <a href="/pickup-passes">
                          <QrCode size={18} aria-hidden="true" />
                          Pickup passes
                        </a>
                        <a href="/account">
                          <Settings size={18} aria-hidden="true" />
                          Account settings
                        </a>
                        <button
                          type="button"
                          disabled={signingOut}
                          onClick={logout}
                        >
                          <LogOut size={18} aria-hidden="true" />
                          Sign out
                        </button>
                      </div>
                    </details>
                  </>
                ) : ready ? (
                  <>
                    <a
                      href="/sign-in"
                      className="agn-button agn-button--secondary agn-header-signin"
                      aria-label="Sign in"
                    >
                      <UserRound size={18} aria-hidden="true" />
                      <span className="agn-header-signin-label">Sign in</span>
                    </a>
                    <a
                      href="/sign-up"
                      className="agn-button agn-button--primary agn-header-signup"
                    >
                      Create account
                      <ArrowUpRight size={18} aria-hidden="true" />
                    </a>
                  </>
                ) : (
                  <span role="status">Loading account…</span>
                )
              }
            />
            <CategoryStrip categories={categories} currentPath={pathname} />
          </StickyMarketplaceHeader>
        </>
      )}
      {offline && (
        <OfflineBanner>
          You’re offline. Reconnect to see prices and place a bid.
        </OfflineBanner>
      )}
      {tokens?.user.status === 'suspended' && (
        <div className="agn-account-review" role="status">
          <ShieldAlert size={20} strokeWidth={1.75} aria-hidden="true" />
          <p>
            {ACCOUNT_REVIEW_MESSAGE}{' '}
            <a href="/customer-service">Contact customer service</a>
          </p>
        </div>
      )}
      {tokens?.user.role === 'buyer' && <IdRequestBanner />}
      {tokens?.user.role === 'buyer' && (
        <BuyerTwoFactorReminder pathname={pathname} />
      )}
      {portalPage && tokens ? (
        <BuyerPortal
          key={tokens.user.id}
          pathname={pathname}
          name={tokens.user.name}
          available={displayedBalance}
          watchlistCount={watchlistCount}
          awaitingPickupCount={awaitingPickup}
          savedSearchCount={savedSearchCount}
          supportUnreadCount={supportUnread}
          onLogout={logout}
          loggingOut={signingOut}
        >
          {children}
        </BuyerPortal>
      ) : (
        children
      )}
      {/* Outside the header so it keeps the page's own form styles. */}
      {tokens && <PurchaseUnlockHost />}
      {!authenticationPage && footer}
      {!authenticationPage && <SupportChat unread={supportUnread} />}
      {buyerNotice && (
        <Toast onClose={() => setBuyerNotice('')}>{buyerNotice}</Toast>
      )}
      {accountError && (
        <Toast tone="error" floating onClose={() => setAccountError('')}>
          {accountError}
        </Toast>
      )}
    </div>
  );
}
