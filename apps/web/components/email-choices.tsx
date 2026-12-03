'use client';
import { useEffect, useState } from 'react';
import { createBuyerEmailClient } from '@auction-ng/api-client/buyer-email';
import { Toast } from '@auction-ng/ui/web/toast';
import { apiUrl, useBuyer } from '../lib/session';
import { useOnline } from '../lib/network';

/**
 * "Send me news and offers" (2026-12-01). Off unless the buyer said yes;
 * emails about their own bids, orders and pickups always go.
 */
export function EmailChoices() {
  const { tokens, deviceId } = useBuyer();
  const online = useOnline();
  const accessToken = tokens?.accessToken;
  const [newsAndOffers, setNewsAndOffers] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    text: string;
    tone: 'success' | 'error';
  }>();
  useEffect(() => {
    if (!accessToken || !deviceId) return;
    let active = true;
    createBuyerEmailClient(apiUrl, { accessToken, deviceId })
      .get()
      .then((value) => {
        if (active) setNewsAndOffers(value.newsAndOffers);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [accessToken, deviceId]);
  if (!accessToken || !deviceId) return null;
  if (newsAndOffers === undefined)
    return (
      <p className="agn-email-choices-note" role="status">
        {failed
          ? 'Your email choices could not be loaded. Check your connection and refresh the page.'
          : 'Loading your email choices…'}
      </p>
    );
  return (
    <div className="agn-email-choices">
      <label className="agn-saved-switch">
        <input
          type="checkbox"
          checked={newsAndOffers}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.checked;
            if (!online) {
              setMessage({
                text: 'You’re offline. Reconnect, then try again.',
                tone: 'error',
              });
              return;
            }
            setBusy(true);
            createBuyerEmailClient(apiUrl, { accessToken, deviceId })
              .set(next)
              .then((value) => {
                setNewsAndOffers(value.newsAndOffers);
                setMessage({
                  text: value.newsAndOffers
                    ? 'You’ll get news about deals and new stock.'
                    : 'News and offers emails are off.',
                  tone: 'success',
                });
              })
              .catch(() =>
                setMessage({
                  text: 'That didn’t save. Check your connection and try again.',
                  tone: 'error',
                }),
              )
              .finally(() => setBusy(false));
          }}
        />
        <span>Send me news and offers</span>
      </label>
      <p className="agn-email-choices-note">
        Emails about your own bids, orders, pickups and refunds always go to{' '}
        {tokens.user.email}.
      </p>
      {message && (
        <Toast tone={message.tone} onClose={() => setMessage(undefined)}>
          {message.text}
        </Toast>
      )}
    </div>
  );
}
