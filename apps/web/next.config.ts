import type { NextConfig } from 'next';
import { browserPolicyHeaders } from '@auction-ng/config/browser-policy';

const config: NextConfig = {
  transpilePackages: ['@auction-ng/ui'],
  devIndicators: false,
  poweredByHeader: false,
  // Zod 4.6 adds about 14 KB to every page (first-load budget, AGENTS.md §7).
  // Its safety fix protects servers from oversized input, so server code uses
  // 4.6 and only the buyer's own browser gets the lighter 4.1.
  // See docs/specs/package-updates.md.
  turbopack: {
    resolveAlias: {
      zod: { browser: './node_modules/zod-browser/index.js' },
    },
  },
  // AVIF first: the home hero is the largest early image on 4G (LCP budget).
  images: { formats: ['image/avif', 'image/webp'] },
  // Development photos (no R2) are served by the API.
  async redirects() {
    const api = (
      process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'
    ).replace(/\/$/, '');
    return [
      {
        source: '/dev-images/public/:path*',
        destination: `${api}/dev-images/public/:path*`,
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      browserPolicyHeaders({
        production: process.env.NODE_ENV === 'production',
        apiUrl: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
        realtimeUrl:
          process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001',
        sentryDsn: process.env.NEXT_PUBLIC_SENTRY_WEB_DSN,
        turnstile: true,
      }),
      {
        source: '/banners/optimized/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
  experimental: {
    optimisticRouting: false,
    prefetchInlining: false,
    clientRouterFilter: false,
  },
};
export default config;
