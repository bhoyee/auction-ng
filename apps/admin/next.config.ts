import type { NextConfig } from 'next';
import { browserPolicyHeaders } from '@auction-ng/config/browser-policy';

// A label fixed into the code at build time. An open staff tab compares it
// with /api/version (the deployed build) and offers a reload when they differ
// (2026-12-02). Values from next.config are inlined during the build, so the
// page and the version route always carry the same label.
const build =
  process.env.NEXT_PUBLIC_STAFF_BUILD ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const config: NextConfig = {
  env: { NEXT_PUBLIC_STAFF_BUILD: build },
  transpilePackages: [
    '@auction-ng/ui',
    '@auction-ng/shared',
    '@auction-ng/api-client',
  ],
  devIndicators: false,
  poweredByHeader: false,
  async headers() {
    return [
      browserPolicyHeaders({
        production: process.env.NODE_ENV === 'production',
        apiUrl: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
        realtimeUrl:
          process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001',
        sentryDsn: process.env.NEXT_PUBLIC_SENTRY_STAFF_DSN,
        uploads: true,
      }),
      {
        source: '/pickup/sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache' }],
      },
    ];
  },
  // Demo lot photos are vendored on the buyer website only (/demo/*.webp).
  // Send the admin's requests there so staff screens show them too.
  async redirects() {
    const buyer = (
      process.env.NEXT_PUBLIC_BUYER_URL ?? 'http://localhost:3300'
    ).replace(/\/$/, '');
    // Development photos (no R2) are served by the API.
    const api = (
      process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'
    ).replace(/\/$/, '');
    return [
      {
        source: '/dev-images/public/:path*',
        destination: `${api}/dev-images/public/:path*`,
        permanent: false,
      },
      {
        source: '/demo/:file([a-z0-9-]+\\.webp)',
        destination: `${buyer}/demo/:file`,
        permanent: false,
      },
    ];
  },
};
export default config;
