'use client';
import { useEffect, useState } from 'react';
import { CookieNotice as Notice } from '@auction-ng/ui/web/cookie-notice';
import {
  cookieNoticeKey,
  hasCookieAcknowledgement,
} from '../lib/cookie-notice';

export function CookieNotice() {
  const [visible, setVisible] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => {
    try {
      setVisible(
        !hasCookieAcknowledgement(
          localStorage.getItem(cookieNoticeKey),
          Date.now(),
        ),
      );
    } catch {
      setVisible(true);
    }
    const open = () => setDetailsOpen(true);
    const sync = (event: StorageEvent) => {
      if (event.key === cookieNoticeKey)
        setVisible(!hasCookieAcknowledgement(event.newValue, Date.now()));
    };
    window.addEventListener('auction-ng-cookie-settings', open);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('auction-ng-cookie-settings', open);
      window.removeEventListener('storage', sync);
    };
  }, []);
  // While the notice floats over the page, reserve room under the content so
  // the last button on short pages (like Create account) can scroll above it.
  useEffect(() => {
    const root = document.documentElement;
    const notice = visible
      ? document.querySelector<HTMLElement>('.agn-cookie-notice')
      : null;
    if (!notice) {
      root.style.removeProperty('--agn-cookie-space');
      return;
    }
    const measure = () =>
      root.style.setProperty(
        '--agn-cookie-space',
        `${Math.ceil(notice.getBoundingClientRect().height) + 32}px`,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(notice);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--agn-cookie-space');
    };
  }, [visible]);
  const acknowledge = () => {
    try {
      localStorage.setItem(
        cookieNoticeKey,
        JSON.stringify({ version: 1, acknowledgedAt: Date.now() }),
      );
    } catch {
      /* Dismiss for this visit when browser storage is unavailable. */
    }
    setVisible(false);
    setDetailsOpen(false);
  };
  return (
    <Notice
      visible={visible}
      detailsOpen={detailsOpen}
      onAcknowledge={acknowledge}
      onDetails={() => setDetailsOpen(true)}
      onClose={() => setDetailsOpen(false)}
    />
  );
}
