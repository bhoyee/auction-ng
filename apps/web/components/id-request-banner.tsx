'use client';
import { useEffect, useRef, useState } from 'react';
import { IdCard } from '@auction-ng/ui/web/icons';
import { formatNaira } from '@auction-ng/shared/money';
import { ApiError } from '@auction-ng/api-client/auth';
import { fetchWithdrawalAttention } from '@auction-ng/api-client/withdrawal-attention';
import type { WithdrawalAttention } from '@auction-ng/shared/withdrawal-attention';
import { apiUrl, useBuyer } from '../lib/session';

const REFRESH_MS = 5 * 60_000;

/**
 * Finance asked for ID before paying a withdrawal (2026-12-05). The email has
 * the details; this banner makes sure the buyer sees it on the site too, and
 * goes once finance records the ID or decides the withdrawal.
 */
export function IdRequestBanner() {
  const session = useBuyer();
  const owner =
    session.tokens?.user.role === 'buyer' ? session.tokens.user.id : undefined;
  const latest = useRef(session);
  latest.current = session;
  const [state, setState] = useState<{
    owner: string;
    value: WithdrawalAttention;
  }>();
  useEffect(() => {
    setState(undefined);
    if (!owner) return;
    let active = true,
      running = false;
    const read = async () => {
      if (!active || running || document.hidden || !navigator.onLine) return;
      running = true;
      try {
        const current = latest.current;
        if (current.tokens?.user.id !== owner) return;
        const fetchOnce = (accessToken: string) =>
          fetchWithdrawalAttention(apiUrl, {
            accessToken,
            deviceId: current.deviceId,
          });
        let value;
        try {
          value = await fetchOnce(current.tokens.accessToken);
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 401) throw cause;
          const renewed = await current.renewSession(
            current.tokens.accessToken,
          );
          if (renewed?.user.id !== owner) return;
          value = await fetchOnce(renewed.accessToken);
        }
        if (active) setState({ owner, value });
      } catch {
        // Keep what we last knew; the email still has the details.
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), REFRESH_MS);
    const onFocus = () => void read();
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [owner]);
  const request = state?.owner === owner ? state?.value.idRequest : null;
  if (!request) return null;
  return (
    <div className="agn-account-review" role="status">
      <IdCard size={20} strokeWidth={1.75} aria-hidden="true" />
      <p>
        We need to confirm your identity before we send your{' '}
        {formatNaira(request.amountKobo)} withdrawal. Check your email from
        GiddyDeal and reply with a clear photo of your government ID (NIN slip,
        driver’s licence, voter’s card or international passport). Your money
        stays safe in your wallet until we’ve checked it.{' '}
        <a href="/wallet">View your wallet</a>
      </p>
    </div>
  );
}
