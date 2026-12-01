'use client';
import { useEffect, useState } from 'react';
import { unsubscribeFromNews } from '@auction-ng/api-client/buyer-email';
import { BuyerLink } from '@auction-ng/ui/web/buyer';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { apiUrl } from '../lib/session';

/**
 * One click from a news and offers email switches them off, without
 * signing in (2026-12-01). Emails about the buyer's own orders still go.
 */
export function Unsubscribe({ token }: { token: string }) {
  const [state, setState] = useState<'working' | 'done' | 'invalid' | 'error'>(
    token ? 'working' : 'invalid',
  );
  useEffect(() => {
    if (!token) return;
    let active = true;
    unsubscribeFromNews(apiUrl, token)
      .then(() => active && setState('done'))
      .catch((error: { status?: number }) => {
        if (active) setState(error?.status === 400 ? 'invalid' : 'error');
      });
    return () => {
      active = false;
    };
  }, [token]);
  if (state === 'working')
    return (
      <p role="status" aria-live="polite">
        Updating your email choices…
      </p>
    );
  if (state === 'done')
    return (
      <EmptyState
        title="You’re unsubscribed from news and offers"
        action={<BuyerLink href="/account">Change email choices</BuyerLink>}
      >
        We won’t send you promotions or new stock emails. You’ll still get
        emails about your own bids, orders, pickups and refunds.
      </EmptyState>
    );
  if (state === 'invalid')
    return (
      <EmptyState
        title="This unsubscribe link is not valid"
        action={<BuyerLink href="/account">Open account settings</BuyerLink>}
      >
        Sign in and turn off “Send me news and offers” in your account settings.
      </EmptyState>
    );
  return (
    <EmptyState
      title="We couldn’t update your email choices"
      action={<BuyerLink href="/account">Open account settings</BuyerLink>}
    >
      Check your connection and open the link again, or turn off news and offers
      in your account settings.
    </EmptyState>
  );
}
