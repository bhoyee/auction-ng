/** In-app links the app will open; anything else goes home. Pure, so it is unit tested. */
export function safeMobilePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\\s]/.test(value) ||
    /^\/(sign-in|design)(\?|$)/.test(value)
  )
    return '/';
  return /^\/(lots\/[0-9a-f-]{36}|invoices\/[0-9a-f-]{36}|wallet|watchlist|saved-searches|account|orders|bids|notifications|support|check-in|upcoming|browse)(\?|$)/.test(
    value,
  )
    ? value
    : '/';
}
