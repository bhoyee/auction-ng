'use client';
import { useEffect, useState } from 'react';
import { readWalletStatus } from '@auction-ng/api-client/wallet-balance';
import { apiUrl, useBuyer } from './session';

/**
 * Whether finance put the signed-in buyer's wallet on hold (2026-12-04).
 * Checked on open, on focus and after wallet changes, not on every price
 * tick. If the check fails it reports false: the server still refuses a
 * blocked bid, Buy Now or withdrawal with the same message.
 */
export function useWalletFrozen() {
  const session = useBuyer();
  const [frozen, setFrozen] = useState(false);
  const [version, setVersion] = useState(0);
  const token = session.tokens?.accessToken;
  useEffect(() => {
    if (!token) {
      setFrozen(false);
      return;
    }
    let active = true;
    readWalletStatus(apiUrl, { accessToken: token, deviceId: session.deviceId })
      .then((status) => active && setFrozen(status.frozen))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [token, session.deviceId, version]);
  useEffect(() => {
    const refresh = () => setVersion((value) => value + 1);
    window.addEventListener('focus', refresh);
    window.addEventListener('auction-ng-wallet-change', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('auction-ng-wallet-change', refresh);
    };
  }, []);
  return frozen;
}
