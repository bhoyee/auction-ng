'use client';
import { useEffect, useState, type ImgHTMLAttributes } from 'react';

/**
 * Below-the-fold pictures that wait until the page has loaded and the
 * browser is idle (2026-11-29). Chrome fetches lazy images that are merely
 * near the screen straight away, so on the home page they competed with the
 * hero banner for the first bytes on 4G. The element keeps its size (width
 * and height) meanwhile, so nothing moves when the picture arrives.
 */
const BLANK =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

let settled = false;
let scheduled = false;
const waiting = new Set<() => void>();

function whenSettled(callback: () => void) {
  if (settled) {
    callback();
    return () => {};
  }
  waiting.add(callback);
  if (!scheduled) {
    scheduled = true;
    const release = () => {
      settled = true;
      for (const resolve of waiting) resolve();
      waiting.clear();
    };
    const idle = () => {
      // Safari has no requestIdleCallback; a short timeout is close enough.
      if (typeof window.requestIdleCallback === 'function')
        window.requestIdleCallback(release, { timeout: 2000 });
      else setTimeout(release, 200);
    };
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  }
  return () => {
    waiting.delete(callback);
  };
}

export function useAfterLoad() {
  const [ready, setReady] = useState(settled);
  useEffect(() => whenSettled(() => setReady(true)), []);
  return ready;
}

export function DeferredImage({
  src,
  srcSet,
  sizes,
  alt,
  ...props
}: ImgHTMLAttributes<HTMLImageElement> & { src: string; alt: string }) {
  const ready = useAfterLoad();
  return (
    <>
      <img
        {...props}
        alt={alt}
        src={ready ? src : BLANK}
        srcSet={ready ? srcSet : undefined}
        sizes={ready ? sizes : undefined}
      />
      {!ready && (
        <noscript>
          <img {...props} alt={alt} src={src} srcSet={srcSet} sizes={sizes} />
        </noscript>
      )}
    </>
  );
}

/**
 * The same for a <picture> with an AVIF source. Until the page has loaded it
 * renders only the sized placeholder image.
 */
export function DeferredPicture({
  avifSrcSet,
  sizes,
  ...img
}: ImgHTMLAttributes<HTMLImageElement> & {
  src: string;
  alt: string;
  avifSrcSet: string;
}) {
  const ready = useAfterLoad();
  if (!ready) return <DeferredImage {...img} sizes={sizes} />;
  return (
    <picture>
      <source type="image/avif" srcSet={avifSrcSet} sizes={sizes} />
      <img {...img} sizes={sizes} />
    </picture>
  );
}
