'use client';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

// Its own chunk, fetched only when the section nears the screen, so the top
// of the home page (and its 4G LCP budget) is unchanged.
const HomeUpcoming = dynamic(
  () => import('./home-upcoming').then((m) => m.HomeUpcoming),
  { ssr: false },
);

export function LazyHomeUpcoming() {
  const anchor = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = anchor.current;
    if (!node || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  return near ? <HomeUpcoming /> : <div ref={anchor} aria-hidden="true" />;
}
