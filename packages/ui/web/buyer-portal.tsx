'use client';
import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  BellRing,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Gavel,
  Heart,
  LogOut,
  Menu,
  MessageCircle,
  PackageCheck,
  QrCode,
  Truck,
  UserRound,
  Wallet,
} from 'lucide-react';
import { formatNaira } from '@auction-ng/shared/money';
import { NairaText } from './auction';
import { WatchlistCount } from './watchlist-count';
const links = [
  { href: '/wallet', label: 'Wallet', icon: Wallet },
  { href: '/awaiting-pickup', label: 'Awaiting pickup', icon: PackageCheck },
  { href: '/shipments', label: 'Shipments', icon: Truck },
  { href: '/watchlist', label: 'Watchlist', icon: Heart },
  { href: '/saved-searches', label: 'Saved searches', icon: BellRing },
  { href: '/purchase-history', label: 'Purchase history', icon: Clock3 },
  { href: '/my-bids', label: 'Bid history', icon: Gavel },
  { href: '/account', label: 'Profile', icon: UserRound },
  { href: '/customer-service', label: 'Customer service', icon: MessageCircle },
];
function FittedBalance({ value }: { value: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  // Before paint, so a large balance never shows wider than a phone first.
  useLayoutEffect(() => {
    const fit = () => {
      if (!box.current || !text.current || !box.current.clientWidth) return;
      const space = box.current.clientWidth;
      text.current.style.fontSize = 'inherit';
      let size = Number.parseFloat(getComputedStyle(text.current).fontSize);
      // Some browsers round each digit to a whole pixel, so one scaling can
      // still end too wide: measure again until it fits.
      for (let pass = 0; pass < 10; pass++) {
        const width = text.current.scrollWidth;
        if (width <= space) return;
        size = Math.min((size * space) / width, size - 0.25);
        text.current.style.fontSize = `${size}px`;
      }
    };
    const observer = new ResizeObserver(fit);
    if (box.current) observer.observe(box.current);
    fit();
    void document.fonts.ready.then(fit);
    return () => observer.disconnect();
  }, [value]);
  return (
    <span ref={box} className="agn-fitted-balance">
      <span ref={text}>
        <NairaText value={value} />
      </span>
    </span>
  );
}
export function BuyerPortal({
  children,
  pathname,
  name,
  available,
  watchlistCount,
  awaitingPickupCount,
  savedSearchCount,
  supportUnreadCount,
  onLogout,
  loggingOut,
}: {
  children: ReactNode;
  pathname: string;
  name: string;
  available?: number;
  watchlistCount?: number;
  awaitingPickupCount?: number;
  savedSearchCount?: number;
  /** Support replies not read yet (2026-12-07). */
  supportUnreadCount?: number;
  onLogout: () => void;
  loggingOut: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false),
    [mobileOpen, setMobileOpen] = useState(false);
  const matches = (href: string) =>
    pathname === href ||
    (href === '/awaiting-pickup' &&
      (pathname === '/pickup-passes' || pathname.startsWith('/invoices/')));
  return (
    <div
      className={`agn-container agn-buyer-portal${collapsed ? ' agn-buyer-portal--collapsed' : ''}`}
    >
      <button
        className="agn-portal-mobile-toggle"
        aria-expanded={mobileOpen}
        aria-controls="buyer-portal-navigation"
        onClick={() => setMobileOpen((value) => !value)}
      >
        <Menu size={20} aria-hidden="true" />
        My account
      </button>
      <aside
        id="buyer-portal-navigation"
        className={`agn-portal-sidebar${mobileOpen ? ' agn-portal-sidebar--open' : ''}`}
      >
        <button
          className="agn-portal-collapse"
          onClick={() => setCollapsed((value) => !value)}
          aria-label={
            collapsed ? 'Expand account sidebar' : 'Collapse account sidebar'
          }
        >
          {collapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
        </button>
        <span className="agn-portal-title">My account</span>
        <a
          href="/check-in"
          className="agn-portal-check-in"
          aria-current={pathname === '/check-in' ? 'page' : undefined}
          onClick={() => setMobileOpen(false)}
          title="Check-in"
        >
          <QrCode size={22} aria-hidden="true" />
          <span>Check-in</span>
        </a>
        <a
          href="/wallet"
          className="agn-portal-balance"
          title="Wallet balance"
          onClick={() => setMobileOpen(false)}
        >
          <Wallet size={22} aria-hidden="true" />
          <span>
            Wallet
            <strong>
              {available === undefined ? (
                'View balance'
              ) : (
                <FittedBalance value={formatNaira(available)} />
              )}
            </strong>
            <small>Available to spend</small>
          </span>
        </a>
        <div className="agn-portal-identity">
          <strong>{name || 'Your buyer account'}</strong>
          <span>My GiddyDeal</span>
        </div>
        <nav aria-label="Buyer account">
          <ul>
            {links.map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <a
                  href={href}
                  title={label}
                  aria-label={
                    href === '/watchlist' && watchlistCount !== undefined
                      ? `Watchlist, ${watchlistCount} saved items`
                      : href === '/awaiting-pickup' &&
                          awaitingPickupCount !== undefined
                        ? `Awaiting pickup, ${awaitingPickupCount} orders`
                        : href === '/saved-searches' && savedSearchCount
                          ? `Saved searches, ${savedSearchCount} new deals`
                          : href === '/customer-service' && supportUnreadCount
                            ? `Customer service, ${supportUnreadCount} new ${supportUnreadCount === 1 ? 'reply' : 'replies'}`
                            : undefined
                  }
                  aria-current={matches(href) ? 'page' : undefined}
                  onClick={() => setMobileOpen(false)}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{label}</span>
                  {href === '/watchlist' && (
                    <WatchlistCount count={watchlistCount} />
                  )}
                  {href === '/saved-searches' && !!savedSearchCount && (
                    <span
                      className="agn-watch-count"
                      aria-hidden="true"
                      title={`${savedSearchCount} new deals`}
                    >
                      {savedSearchCount > 99 ? '99+' : savedSearchCount}
                    </span>
                  )}
                  {href === '/customer-service' && !!supportUnreadCount && (
                    <span
                      className="agn-watch-count agn-unread-count"
                      aria-hidden="true"
                      title={`${supportUnreadCount} new support replies`}
                    >
                      {supportUnreadCount > 99 ? '99+' : supportUnreadCount}
                    </span>
                  )}
                  {href === '/awaiting-pickup' &&
                    awaitingPickupCount !== undefined && (
                      <span
                        className="agn-watch-count"
                        aria-hidden="true"
                        title={`${awaitingPickupCount} awaiting pickup`}
                      >
                        {awaitingPickupCount > 99 ? '99+' : awaitingPickupCount}
                      </span>
                    )}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <button
          className="agn-portal-logout"
          disabled={loggingOut}
          onClick={onLogout}
          title="Logout"
        >
          <LogOut size={20} aria-hidden="true" />
          <span>{loggingOut ? 'Signing out...' : 'Logout'}</span>
        </button>
      </aside>
      <div className="agn-portal-content">{children}</div>
    </div>
  );
}
export function PortalWalletSummary({
  available,
  held,
  total,
  action,
}: {
  available: number;
  held: number;
  total: number;
  action?: ReactNode;
}) {
  return (
    <section className="agn-portal-wallet-summary" aria-label="Wallet balance">
      <div>
        <div className="agn-wallet-summary-heading">
          <span>Wallet balance</span>
          {action}
        </div>
        <strong>
          <FittedBalance value={formatNaira(available)} />
        </strong>
        <p>Available to spend</p>
      </div>
      <div className="agn-portal-hold-note">
        <Wallet size={22} aria-hidden="true" />
        <p>
          <strong>{formatNaira(held)} reserved funds</strong>
          <span>
            Reserved funds cover active bids, pending purchases and withdrawals.
            They return to your available balance when released, or pay for a
            confirmed purchase or withdrawal.
          </span>
        </p>
      </div>
      <details>
        <summary>Balance details</summary>
        <dl>
          <div>
            <dt>Available</dt>
            <dd>{formatNaira(available)}</dd>
          </div>
          <div>
            <dt>Reserved</dt>
            <dd>{formatNaira(held)}</dd>
          </div>
          <div>
            <dt>Total in wallet</dt>
            <dd>{formatNaira(total)}</dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
