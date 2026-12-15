// Error reporting (Sentry, owner-approved 2026-12-14). Every app passes its
// events through this before sending, so personal data and secrets never
// leave our servers or buyers' phones. Kept free of any Sentry import so the
// rules are shared and tested in one place.

// infra/ops/collect-ops.py applies the same rules on the server; change both.
const patterns: readonly [RegExp, string][] = [
  // Logins inside URLs, such as a database connection string.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[login]@'],
  // Bearer and other auth tokens, before the generic long-token rule.
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [token]'],
  // Paystack and similar secret/public keys.
  [/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/g, '[key]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  // Nigerian phone numbers: +234…, 234…, or local 0…, 10–11 digits.
  // Before cards: a +234 number is 13 digits.
  [/(?:\+?234|\b0)[789][01]\d{8}\b/g, '[phone]'],
  // Card numbers (13–19 digits, optional spaces or dashes).
  [/\b(?:\d[ -]?){12,18}\d\b/g, '[number]'],
  // BVN/NIN (11 digits) and OTP-like codes (6 digits) on their own.
  [/\b\d{11}\b/g, '[number]'],
  [/\b\d{6}\b/g, '[code]'],
  // Long opaque tokens (session, refresh, reset links).
  [/\b[A-Za-z0-9_-]{32,}\b/g, '[token]'],
];

export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of patterns)
    out = out.replace(pattern, replacement);
  return out;
}

/** A URL without its query string or fragment, which can hold tokens. */
export function scrubUrl(url: string): string {
  const cut = url.search(/[?#]/);
  return scrubText(cut === -1 ? url : url.slice(0, cut));
}

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function scrubFrames(value: unknown) {
  if (!isObject(value) || !Array.isArray(value.frames)) return;
  for (const frame of value.frames)
    if (isObject(frame)) {
      // Local variable values can hold anything; file and line stay.
      delete frame.vars;
      if (typeof frame.abs_path === 'string')
        frame.abs_path = scrubUrl(frame.abs_path);
    }
}

/**
 * Removes personal data from a Sentry-style event in place and returns it.
 * Keeps only the user id; drops request bodies, cookies, headers, query
 * strings and extra context, and masks emails, phones, codes and tokens in
 * messages, exception values and breadcrumbs.
 */
export function scrubErrorEvent<T>(input: T): T {
  if (!isObject(input)) return input;
  const event: Loose = input;
  if (isObject(event.user)) {
    const id = event.user.id;
    event.user = typeof id === 'string' || typeof id === 'number' ? { id } : {};
  }
  if (isObject(event.request)) {
    const r = event.request;
    event.request = {
      ...(typeof r.method === 'string' ? { method: r.method } : {}),
      ...(typeof r.url === 'string' ? { url: scrubUrl(r.url) } : {}),
    };
  }
  delete event.extra;
  if (isObject(event.contexts)) {
    for (const key of Object.keys(event.contexts))
      if (!['os', 'runtime', 'device', 'app', 'browser', 'trace'].includes(key))
        delete event.contexts[key];
  }
  if (typeof event.message === 'string')
    event.message = scrubText(event.message);
  if (isObject(event.logentry) && typeof event.logentry.message === 'string') {
    event.logentry.message = scrubText(event.logentry.message);
    delete event.logentry.params;
  }
  if (isObject(event.exception) && Array.isArray(event.exception.values))
    for (const ex of event.exception.values)
      if (isObject(ex)) {
        if (typeof ex.value === 'string') ex.value = scrubText(ex.value);
        scrubFrames(ex.stacktrace);
      }
  if (Array.isArray(event.breadcrumbs))
    event.breadcrumbs = event.breadcrumbs.map((b) => scrubBreadcrumb(b));
  if (typeof event.transaction === 'string')
    event.transaction = scrubUrl(event.transaction);
  return input;
}

/** Breadcrumbs keep their kind and time; URLs lose query strings. */
export function scrubBreadcrumb<T>(input: T): T {
  if (!isObject(input)) return input;
  const crumb: Loose = input;
  if (typeof crumb.message === 'string')
    crumb.message = scrubText(crumb.message);
  if (isObject(crumb.data)) {
    const d = crumb.data;
    const kept: Loose = {};
    for (const key of ['method', 'status_code', 'url', 'from', 'to'])
      if (typeof d[key] === 'string') kept[key] = scrubUrl(d[key]);
      else if (typeof d[key] === 'number') kept[key] = d[key];
    crumb.data = kept;
  }
  return input;
}

/** Common settings every app uses (no performance tracing, no PII). */
export const errorReportDefaults = {
  sendDefaultPii: false,
  maxBreadcrumbs: 30,
  attachStacktrace: true,
} as const;
