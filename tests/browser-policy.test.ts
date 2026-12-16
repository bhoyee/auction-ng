import { expect, it } from 'vitest';
import {
  browserPolicy,
  browserPolicyHeaders,
} from '../packages/config/browser-policy.mjs';

const live = {
  production: true,
  apiUrl: 'https://api.giddydeal.ng',
  realtimeUrl: 'https://api.giddydeal.ng',
  sentryDsn: 'https://abc123@o1.ingest.de.sentry.io/2',
};
const rule = (policy: string, name: string) =>
  policy
    .split('; ')
    .find((r) => r.startsWith(name + ' '))
    ?.split(' ')
    .slice(1);

it('lets live pages load and send only where we expect', () => {
  const policy = browserPolicy({ ...live, turnstile: true });
  expect(rule(policy, 'script-src')).toEqual([
    "'self'",
    "'unsafe-inline'",
    'https://static.cloudflareinsights.com',
    'https://challenges.cloudflare.com',
  ]);
  expect(rule(policy, 'connect-src')).toEqual([
    "'self'",
    'blob:',
    'data:',
    'https://api.giddydeal.ng',
    'https://api.giddydeal.ng',
    'wss://api.giddydeal.ng',
    'https://o1.ingest.de.sentry.io',
    'https://cloudflareinsights.com',
  ]);
  expect(rule(policy, 'frame-ancestors')).toEqual(["'none'"]);
  expect(rule(policy, 'base-uri')).toEqual(["'self'"]);
  expect(policy).not.toMatch(/unsafe-eval|\*|undefined|null|abc123/);
});

it('adds photo storage for staff only, and hot reload for local work only', () => {
  expect(browserPolicy({ ...live, uploads: true })).toContain(
    'https://*.r2.cloudflarestorage.com',
  );
  const local = browserPolicy({
    production: false,
    apiUrl: 'http://localhost:4000',
    realtimeUrl: 'http://localhost:4001',
    sentryDsn: '',
  });
  expect(local).toContain("'unsafe-eval'");
  expect(local).toContain('ws://localhost:4001');
  expect(local).not.toContain('null');
});

it('covers every page, not its files, and refuses frames in old browsers too', () => {
  const { source, headers } = browserPolicyHeaders(live);
  const covers = new RegExp(`^${source}$`);
  for (const page of ['/', '/wallet', '/lots/abc', '/pickup/sw.js', '/nope'])
    expect(page).toMatch(covers);
  for (const file of [
    '/_next/static/chunks/a.js',
    '/_next/image',
    '/banners/optimized/a.avif',
    '/demo/a.webp',
    '/img/logo-360.avif',
  ])
    expect(file).not.toMatch(covers);
  expect(headers).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' });
});
