/** Pure tab-bar rules, kept apart from the view so they can be tested. */
export const tabBarLayout = {
  /** Watching count on the raised Watchlist button; none when zero. */
  badge(count: number | null | undefined) {
    if (!count || !Number.isSafeInteger(count) || count <= 0) return undefined;
    return count > 99 ? '99+' : String(count);
  },
};

/**
 * Where each tab goes from pages outside the tab screens (2026-12-13).
 * Titles match the tab screens; More (href null) opens the More sheet.
 */
export function appTabTargets(signedIn: boolean) {
  return [
    { name: 'index', title: 'Home', href: '/' },
    { name: 'browse', title: 'Browse', href: '/browse' },
    { name: 'watchlist', title: 'Watchlist', href: '/watchlist' },
    {
      name: 'login',
      title: signedIn ? 'Account' : 'Sign in',
      href: signedIn ? '/login' : '/sign-in',
    },
    { name: 'account', title: 'More', href: null },
  ] as const;
}
