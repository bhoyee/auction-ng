'use client';
import { FirstVisitGuide as Guide } from '@auction-ng/ui/web/first-visit-guide';
import { DeferredPicture } from '@auction-ng/ui/web/deferred-image';
import images from '../lib/guide-images.generated.json';
import { useBuyer } from '../lib/session';

const descriptions = [
  'Sign Up & Top. Create your account, verify your email and fund your wallet by card or bank transfer.',
  'Bid & Win. Check the condition notes and full cost. Choose your bid and follow the deal to the finish.',
  'Pick Up & Repeat. Follow the pickup instructions and collect your winning lot with your pickup pass. Then find your next favourite.',
];
const sizes =
  '(max-width: 767px) calc(100vw - 32px), (max-width: 1100px) calc((100vw - 80px) / 3), (max-width: 1464px) calc((100vw - 96px) / 3), 456px';
export function FirstVisitGuide() {
  const session = useBuyer();
  // Rendered in the initial HTML for guests; the layout hides it before
  // paint for returning buyers. The hero banner is the home LCP image on
  // phones (Lighthouse, 2026-11-14), so this guide below it loads lazily and
  // doesn't compete with the hero for the first bytes.
  return !session.tokens ? (
    <Guide
      images={images.map((image, index) => (
        // Fetched once the page has loaded, after the hero (2026-11-29).
        <DeferredPicture
          key={image.src}
          src={image.src}
          srcSet={image.webpSrcSet}
          avifSrcSet={image.avifSrcSet}
          sizes={sizes}
          width={image.width}
          height={image.height}
          alt={descriptions[index] ?? ''}
          loading="lazy"
          fetchPriority="low"
          decoding="async"
        />
      ))}
    />
  ) : null;
}
