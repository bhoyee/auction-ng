import { readFileSync, writeFileSync } from 'node:fs';
import {
  emailBrandHeader,
  EMAIL_LOGO_CID,
} from '../packages/ui/emails/brand.ts';
import { format } from 'prettier';
import { tokens } from '../packages/ui/tokens.ts';
import { signInEmailTemplate } from '../packages/ui/emails/sign-in-email.ts';
import { winnerEmailTemplate } from '../packages/ui/emails/winner-email.ts';
import { watchLostEmailTemplate } from '../packages/ui/emails/watch-lost-email.ts';
import { withdrawalEmailTemplate } from '../packages/ui/emails/withdrawal-email.ts';
import { walletFundedEmailTemplate } from '../packages/ui/emails/wallet-funded-email.ts';
import { preBidEmailTemplate } from '../packages/ui/emails/prebid-email.ts';
import { bidCancellationEmailTemplate } from '../packages/ui/emails/bid-cancellation-email.ts';
import { refundEmailTemplate } from '../packages/ui/emails/refund-email.ts';
import { welcomeEmailTemplate } from '../packages/ui/emails/welcome-email.ts';
import { savedSearchEmailTemplate } from '../packages/ui/emails/saved-search-email.ts';
import { watchEndingEmailTemplate } from '../packages/ui/emails/watch-ending-email.ts';
writeFileSync(
  new URL(
    '../apps/api/src/staff-admin/refund-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(refundEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL('../apps/api/src/email/brand.generated.json', import.meta.url),
  await format(
    JSON.stringify({
      html: emailBrandHeader(),
      // Colours and corners for emails built in the API (2026-12-01).
      colors: tokens.colors,
      radius: tokens.radius,
      logo: {
        cid: EMAIL_LOGO_CID,
        filename: 'giddydeal-logo.png',
        contentType: 'image/png',
        base64: readFileSync(
          new URL('../packages/ui/emails/logo.png', import.meta.url),
        ).toString('base64'),
      },
    }),
    { parser: 'json' },
  ),
);
writeFileSync(
  new URL(
    '../apps/api/src/bids/bid-cancellation-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(bidCancellationEmailTemplate()), {
    parser: 'json',
  }),
);
writeFileSync(
  new URL(
    '../apps/api/src/prebids/prebid-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(preBidEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL(
    '../apps/api/src/withdrawals/withdrawal-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(withdrawalEmailTemplate()), { parser: 'json' }),
);

writeFileSync(
  new URL(
    '../apps/api/src/closing/outbid-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(watchLostEmailTemplate('outbid')), {
    parser: 'json',
  }),
);
writeFileSync(
  new URL(
    '../apps/api/src/closing/bid-placed-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(watchLostEmailTemplate('bid-placed')), {
    parser: 'json',
  }),
);
writeFileSync(
  new URL(
    '../apps/api/src/payments/wallet-funded-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(walletFundedEmailTemplate()), {
    parser: 'json',
  }),
);

export function themeCss() {
  const colors = Object.entries(tokens.colors).map(
    ([name, value]) => `  --color-${name}: ${value};`,
  );
  const sizes = Object.entries(tokens.typography).flatMap(([name, value]) => [
    `  --text-${name}: ${value.fontSize}px;`,
    `  --text-${name}--line-height: ${value.lineHeight}px;`,
  ]);
  const radii = Object.entries(tokens.radius).map(
    ([name, value]) => `  --radius-${name}: ${value}px;`,
  );
  const layout = [
    `  --container-content: ${tokens.layout.content}px;`,
    `  --container-marketplace-wide: ${tokens.layout.marketplaceWide}px;`,
    `  --container-promotion: ${tokens.layout.promotion}px;`,
    `  --container-search: ${tokens.layout.search}px;`,
    `  --container-form: ${tokens.measure.body}px;`,
    `  --spacing-touch: ${tokens.layout.touch}px;`,
    `  --opacity-disabled: ${tokens.opacity.disabled};`,
    `  --shadow-floating: ${tokens.shadow.floating};`,
    `  --shadow-card-hover: ${tokens.shadow.cardHover};`,
    `  --duration-hover: ${tokens.motion.hover}ms;`,
    `  --animate-price-flash: price-flash ${tokens.motion.flash}ms ease-out;`,
  ];
  return `/* Generated from tokens.ts by pnpm tokens:generate. */\n@theme inline {\n${[...colors, ...sizes, ...radii, ...layout, '  --font-brand: var(--font-schibsted), "Schibsted Grotesk", sans-serif;'].join('\n')}\n}\n`;
}

writeFileSync(
  new URL('../packages/ui/theme.css', import.meta.url),
  await format(themeCss(), { parser: 'css', singleQuote: true }),
);
writeFileSync(
  new URL('../apps/api/src/auth/sign-in-email.generated.json', import.meta.url),
  await format(JSON.stringify(signInEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL('../apps/api/src/auth/welcome-email.generated.json', import.meta.url),
  await format(JSON.stringify(welcomeEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL(
    '../apps/api/src/closing/winner-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(winnerEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL(
    '../apps/api/src/closing/watch-lost-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(watchLostEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL(
    '../apps/api/src/saved-searches/saved-search-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(savedSearchEmailTemplate()), { parser: 'json' }),
);
writeFileSync(
  new URL(
    '../apps/api/src/closing/watch-ending-email.generated.json',
    import.meta.url,
  ),
  await format(JSON.stringify(watchEndingEmailTemplate()), { parser: 'json' }),
);
