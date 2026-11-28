'use client';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

// Its own chunk, fetched only once the visitor starts using the page (first
// scroll, touch or key press) or the section is actually on screen. An
// untouched first view therefore carries none of its code, keeping the home
// page inside its first-load JavaScript and 4G LCP budgets.
const HomeUpcoming = dynamic(
  () => import('./home-upcoming').then((m) => m.HomeUpcoming),
  { ssr: false },
);

const WAKE_EVENTS = ['scroll', 'wheel', 'touchstart', 'keydown'] as const;

export function LazyHomeUpcoming() {
  const anchor = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    const node = anchor.current;
    if (!node || wanted) return;
    const wake = () => setWanted(true);
    for (const event of WAKE_EVENTS)
      window.addEventListener(event, wake, { once: true, passive: true });
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) wake();
          });
    observer?.observe(node);
    return () => {
      for (const event of WAKE_EVENTS) window.removeEventListener(event, wake);
      observer?.disconnect();
    };
  }, [wanted]);
  return wanted ? <HomeUpcoming /> : <div ref={anchor} aria-hidden="true" />;
}
