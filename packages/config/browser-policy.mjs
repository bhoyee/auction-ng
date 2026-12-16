/**
 * What a browser may load on our pages (2026-12-16). A second wall behind
 * escaping: even if someone slipped a script into a page, it could not load
 * more code from elsewhere or send what it reads to another server.
 *
 * Next.js starts every page with small inline scripts, so those stay allowed.
 * Blocking them needs a fresh code per visit, which would stop pages being
 * cached and slow the home page down.
 */

const origin = (value) => {
  try {
    return new URL(value ?? '').origin;
  } catch {
    return null;
  }
};

/**
 * @param {{
 *   production: boolean;
 *   apiUrl: string;
 *   realtimeUrl: string;
 *   sentryDsn?: string;
 *   uploads?: boolean;
 *   turnstile?: boolean;
 * }} options
 */
export function browserPolicy(options) {
  const { production } = options;
  const realtime = origin(options.realtimeUrl);
  const turnstile = options.turnstile
    ? ['https://challenges.cloudflare.com']
    : [];
  const rules = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      "'unsafe-inline'",
      // Hot reload builds code in the browser; the live sites never do.
      ...(production ? [] : ["'unsafe-eval'"]),
      'https://static.cloudflareinsights.com',
      ...turnstile,
    ],
    'style-src': ["'self'", "'unsafe-inline'"],
    'font-src': ["'self'", 'data:'],
    // Lot photos and email previews come from our image host or a supplier.
    'img-src': ["'self'", 'data:', 'blob:', 'https:', 'http:'].filter(
      (source) => !production || source !== 'http:',
    ),
    'connect-src': [
      "'self'",
      'blob:',
      'data:',
      origin(options.apiUrl),
      realtime,
      realtime?.replace(/^http/, 'ws'),
      origin(options.sentryDsn),
      'https://cloudflareinsights.com',
      // Staff send lot photos straight to storage with a signed address.
      ...(options.uploads ? ['https://*.r2.cloudflarestorage.com'] : []),
      ...(production ? [] : ['ws:']),
    ],
    'frame-src': ["'self'", 'blob:', ...turnstile],
    'worker-src': ["'self'", 'blob:'],
    // Invoices open in the browser's own PDF viewer.
    'object-src': ["'self'", 'blob:'],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(rules)
    .map(([name, sources]) => `${name} ${sources.filter(Boolean).join(' ')}`)
    .join('; ');
}

/**
 * The headers for every page of a site. Browsers only follow them on the page
 * itself, so scripts, styles, fonts and pictures go without: there they only
 * added about 560 bytes to each of some 40 files, which slowed the home page.
 */
export function browserPolicyHeaders(options) {
  return {
    source:
      '/((?!_next/static/|_next/image|(?:app|banners|demo|img|placeholders|stores|wins)/).*)',
    headers: [
      { key: 'Content-Security-Policy', value: browserPolicy(options) },
      // The same "no other site may show us in a frame", for old browsers.
      { key: 'X-Frame-Options', value: 'DENY' },
    ],
  };
}
