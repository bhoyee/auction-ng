import type { Metadata } from 'next';
import { connection } from 'next/server';
import localFont from 'next/font/local';
import './globals.css';
import { BuyerSession } from '../lib/session';
import { AuctionPauseAlert } from '../components/auction-pause-alert';
import { ServiceNoticeBanner } from '../components/service-notice-banner';
import { readServiceNotice } from '../lib/service-notice';
import { BuyerRealtimeProvider } from '../lib/buyer-realtime';
import { ConditionsProvider } from '@auction-ng/ui/web/conditions';
import { BuyerShell } from '../components/buyer-shell';
import { publicMarketplace, publicConditions } from '../lib/catalogue';
import { MarketplaceFooter } from '@auction-ng/ui/web/marketplace-sections';
import {
  whatsappContact,
  publicSupportEmail,
  publicSocialLinks,
  staffSiteUrl,
} from '../lib/support';
import { CookieNotice } from '../components/cookie-notice';
import { readWebVersion } from '../lib/web-version';
import { HomeVersionSync } from '../components/home-version-sync';
import { SignedInMessageAlerts } from '../components/signed-in-message-alerts';
import { SESSION_HINT_SCRIPT } from '../lib/session-hint';
import { APP_BAR_SCRIPT } from '../lib/app-bar';

export const metadata: Metadata = {
  icons: {
    icon: [{ url: '/img/icon-32.png', sizes: '32x32', type: 'image/png' }],
    apple: [{ url: '/img/icon-180.png', sizes: '180x180', type: 'image/png' }],
  },
  title: 'GiddyDeal',
  description: 'Daily liquidation deals in Nigeria.',
};
const schibsted = localFont({
  src: '../../../packages/ui/fonts/schibsted-grotesk-common.woff2',
  weight: '400 900',
  display: 'swap',
  preload: true,
  variable: '--font-schibsted',
  fallback: ['GiddyDeal Schibsted', 'Arial'],
});

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Render the selected environment at request time; public reads retain their
  // 30-second cache instead of freezing an empty build-time catalogue.
  await connection();
  const version = await readWebVersion();
  const [catalogue, conditions, notice] = await Promise.all([
    publicMarketplace().catch(() => null),
    publicConditions().catch(() => null),
    readServiceNotice(),
  ]);
  const categories =
    catalogue?.categories.map((category) => ({
      id: category.id,
      name: category.name,
      icon: category.icon,
      count: category.activeLotCount,
      image: catalogue.items.find((lot) => lot.categoryId === category.id)
        ?.thumbnail?.thumbnailUrl,
    })) ?? [];
  const demo =
    catalogue?.items.some((lot) => lot.lotNumber.startsWith('DEMO-')) ?? false;
  return (
    // The session hint script sets data-buyer-session on <html> before React
    // hydrates, so hydration must tolerate that attribute.
    <html lang="en-NG" className={schibsted.variable} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: SESSION_HINT_SCRIPT + ';' + APP_BAR_SCRIPT,
          }}
        />
      </head>
      {/* Browser extensions (converters, Grammarly, password managers) add
          attributes to <body> before React hydrates; tolerate those. This
          covers only <body>'s own attributes, not its children. */}
      <body className={schibsted.className} suppressHydrationWarning>
        <BuyerSession>
          <HomeVersionSync version={version} />
          <ConditionsProvider conditions={conditions?.items ?? []}>
            <BuyerRealtimeProvider>
              <SignedInMessageAlerts />
              <AuctionPauseAlert />
              {notice && <ServiceNoticeBanner notice={notice} />}
              <BuyerShell
                categories={categories}
                whatsappHref={whatsappContact(
                  process.env.SUPPORT_WHATSAPP_NUMBER,
                )}
                footer={
                  <MarketplaceFooter
                    demo={demo}
                    supportEmail={publicSupportEmail()}
                    socialLinks={publicSocialLinks()}
                    staffHref={staffSiteUrl()}
                    whatsappHref={whatsappContact(
                      process.env.SUPPORT_WHATSAPP_NUMBER,
                    )}
                  />
                }
              >
                {children}
              </BuyerShell>
              <CookieNotice />
            </BuyerRealtimeProvider>
          </ConditionsProvider>
        </BuyerSession>
      </body>
    </html>
  );
}
