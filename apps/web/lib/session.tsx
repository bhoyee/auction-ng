'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
// Static, not lazy: sign-in, account and alert screens import this module too,
// and a lazy copy here made each of their chunks bundle its own duplicate.
import { ApiError, createAuthClient } from '@auction-ng/api-client/auth';
import BuyerInactivity from './buyer-inactivity';
import { createSessionRenewal, sessionCheckFailed } from './session-renewal';
import { SESSION_HINT_KEY } from './session-hint';
import type { Profile, TokenResponse } from '@auction-ng/shared';

export const apiUrl =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
export const realtimeUrl =
  process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001';
type Session = {
  tokens: TokenResponse | null;
  ready: boolean;
  /** The session check failed, so we don't know who this is yet. */
  unchecked: boolean;
  retryCheck: () => void;
  deviceId: string;
  setTokens: (tokens: TokenResponse | null) => void;
  updateUser: (user: Profile) => void;
  auth: ReturnType<typeof createAuthClient> | null;
  renewSession: (failedToken?: string) => Promise<TokenResponse | null>;
  logout: () => Promise<void>;
};
const Context = createContext<Session | null>(null);
const ENDED_SESSION_KEY = 'giddydeal.buyer-session-ended';
export function BuyerSession({ children }: { children: ReactNode }) {
  const [tokens, update] = useState<TokenResponse | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [ready, setReady] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const signingOut = useRef(false);
  const [auth, setAuth] = useState<Session['auth']>(null);
  const generation = useRef(0);
  const latest = useRef<TokenResponse | null>(null);
  const authRef = useRef<Session['auth']>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const deviceRef = useRef('');
  const renewal = useRef<ReturnType<typeof createSessionRenewal> | null>(null);
  const currentAccess = useRef<string | undefined>(undefined);
  const ending = useRef(false);
  const setTokens = useCallback((value: TokenResponse | null) => {
    if (value) {
      ending.current = false;
      setExpired(false);
      try {
        sessionStorage.removeItem(ENDED_SESSION_KEY);
      } catch {
        /* Storage may be blocked. */
      }
    }
    if (currentAccess.current !== value?.accessToken) generation.current++;
    currentAccess.current = value?.accessToken;
    latest.current = value;
    update(value);
  }, []);
  const expireSession = useCallback(() => {
    if (ending.current || signingOut.current) return;
    ending.current = true;
    try {
      sessionStorage.setItem(ENDED_SESSION_KEY, '1');
    } catch {
      /* The expiry URL also prevents automatic restoration. */
    }
    const expiredAccess = latest.current?.accessToken;
    const ownerId = latest.current?.user.id;
    setExpired(true);
    setTokens(null);
    channel.current?.postMessage({
      deviceId: deviceRef.current,
      ownerId,
      accessToken: expiredAccess,
      tokens: null,
    });
    window.location.replace('/sign-in?expired=1');
  }, [setTokens]);
  const logout = useCallback(async () => {
    if (!authRef.current) throw new Error('Sign in again.');
    signingOut.current = true;
    generation.current++;
    setLogoutPending(true);
    try {
      await authRef.current.logout();
      window.location.replace('/');
    } catch (cause) {
      signingOut.current = false;
      setLogoutPending(false);
      throw cause;
    }
  }, []);
  if (!renewal.current)
    renewal.current = createSessionRenewal({
      current: () => latest.current,
      version: () => generation.current,
      apply: setTokens,
      refresh: async () => {
        if (!authRef.current) throw new Error('Sign in again.');
        return authRef.current.refresh();
      },
      lock: async (run) =>
        await (navigator.locks
          ? navigator.locks.request('auction-ng-buyer-refresh', run)
          : run()),
      announce: (value) =>
        channel.current?.postMessage({
          deviceId: deviceRef.current,
          tokens: value,
        }),
    });
  const renewSession = useCallback(
    async (failedToken?: string) => {
      if (signingOut.current) return latest.current;
      if (!renewal.current) throw new Error('Sign in again.');
      const before = latest.current?.accessToken;
      try {
        return await renewal.current(failedToken);
      } catch (cause) {
        if (
          before &&
          latest.current?.accessToken === before &&
          cause instanceof ApiError &&
          [401, 403].includes(cause.status)
        )
          expireSession();
        throw cause;
      }
    },
    [expireSession],
  );
  useEffect(() => {
    if (!deviceId || typeof BroadcastChannel === 'undefined') return;
    const connection = new BroadcastChannel('auction-ng-buyer-session');
    channel.current = connection;
    connection.onmessage = (event: MessageEvent<unknown>) => {
      const raw = event.data;
      if (
        !raw ||
        typeof raw !== 'object' ||
        !('deviceId' in raw) ||
        raw.deviceId !== deviceId ||
        !('tokens' in raw)
      )
        return;
      const version = generation.current;
      if (
        raw.tokens === null &&
        latest.current &&
        'ownerId' in raw &&
        raw.ownerId === latest.current.user.id &&
        'accessToken' in raw &&
        raw.accessToken === latest.current.accessToken
      ) {
        ending.current = true;
        try {
          sessionStorage.setItem(ENDED_SESSION_KEY, '1');
        } catch {
          /* The expiry URL remains authoritative for this navigation. */
        }
        setExpired(true);
        setTokens(null);
        window.location.replace('/sign-in?expired=1');
        return;
      }
      void import('@auction-ng/shared/auth-session-schemas').then(
        ({ tokenResponseSchema }) => {
          const parsed = tokenResponseSchema.safeParse(raw.tokens);
          if (
            parsed.success &&
            version === generation.current &&
            latest.current?.user.id === parsed.data.user.id
          )
            setTokens(parsed.data);
        },
      );
    };
    return () => {
      connection.close();
      channel.current = null;
    };
  }, [deviceId, setTokens]);
  const updateUser = useCallback((user: Profile) => {
    update((previous) =>
      previous?.user.id === user.id ? { ...previous, user } : previous,
    );
  }, []);
  useEffect(() => {
    let active = true;
    let id: string;
    try {
      const saved = localStorage.getItem('auction-ng-device');
      id =
        saved && /^[0-9a-f-]{36}$/i.test(saved) ? saved : crypto.randomUUID();
      localStorage.setItem('auction-ng-device', id);
    } catch {
      id = crypto.randomUUID();
    }
    const refresh = async () => {
      // Let the public catalogue paint in its brand font before checking the
      // session. Private views remain gated until refresh.
      await document.fonts.ready;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      if (!active) return;
      const client = createAuthClient(apiUrl, { client: 'web', deviceId: id });
      deviceRef.current = id;
      authRef.current = client;
      setDeviceId(id);
      setAuth(client);
      // A conservative local deadline can precede the API by a network round
      // trip. Never silently restore that just-ended session on the login page.
      let ended =
        new URLSearchParams(window.location.search).get('expired') === '1';
      try {
        ended ||= sessionStorage.getItem(ENDED_SESSION_KEY) === '1';
      } catch {
        /* Continue using the explicit expiry URL. */
      }
      if (ended) return null;
      return renewSession();
    };
    void refresh()
      .catch((cause: unknown) => {
        if (active) setCheckFailed(sessionCheckFailed(cause));
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [setTokens, renewSession]);
  const signedIn = Boolean(tokens);
  const unchecked = checkFailed && !signedIn;
  const retryCheck = useCallback(() => {
    setReady(false);
    void renewSession()
      .then(() => setCheckFailed(false))
      .catch((cause: unknown) => setCheckFailed(sessionCheckFailed(cause)))
      .finally(() => setReady(true));
  }, [renewSession]);
  useEffect(() => {
    // Recover quietly: a short network drop shouldn't need a tap.
    if (!unchecked || !ready) return;
    const retry = () => {
      if (navigator.onLine)
        void renewSession()
          .then(() => setCheckFailed(false))
          .catch((cause: unknown) => setCheckFailed(sessionCheckFailed(cause)));
    };
    const timer = setInterval(retry, 30_000);
    window.addEventListener('online', retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [unchecked, ready, renewSession]);
  useEffect(() => {
    // Remember on this device whether a buyer is signed in, so the layout can
    // hide guest-only sections before first paint (see SESSION_HINT_SCRIPT).
    if (!ready || unchecked) return;
    try {
      if (signedIn) localStorage.setItem(SESSION_HINT_KEY, '1');
      else localStorage.removeItem(SESSION_HINT_KEY);
    } catch {
      // Storage can be blocked; the hint is only a paint optimisation.
    }
    if (signedIn) document.documentElement.dataset.buyerSession = 'signed-in';
    else delete document.documentElement.dataset.buyerSession;
  }, [ready, unchecked, signedIn]);
  const accessToken = tokens?.accessToken;
  const expiresInSeconds = tokens?.expiresInSeconds;
  useEffect(() => {
    if (!accessToken || !expiresInSeconds || !auth) return;
    const deadline =
      Date.now() + Math.max(1000, (expiresInSeconds - 30) * 1000);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      if (!active || !navigator.onLine) return;
      void renewSession(accessToken).catch((cause: unknown) => {
        if (!active || currentAccess.current !== accessToken) return;
        if (
          cause &&
          typeof cause === 'object' &&
          'status' in cause &&
          cause.status === 401
        )
          setTokens(null);
        else timer = setTimeout(refresh, 15000);
      });
    };
    const resume = () => {
      if (!document.hidden && Date.now() >= deadline) refresh();
    };
    timer = setTimeout(refresh, Math.max(0, deadline - Date.now()));
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [accessToken, expiresInSeconds, auth, renewSession, setTokens]);
  return (
    <Context.Provider
      value={{
        tokens,
        ready,
        unchecked,
        retryCheck,
        deviceId,
        setTokens,
        updateUser,
        auth,
        renewSession,
        logout,
      }}
    >
      {expired ? (
        <p role="status">Your session expired. Returning to sign in…</p>
      ) : (
        children
      )}
      {tokens && auth && !logoutPending && (
        <BuyerInactivity
          key={`${deviceId}:${tokens.user.id}`}
          tokens={tokens}
          auth={auth}
          renew={renewSession}
          onExpired={expireSession}
        />
      )}
    </Context.Provider>
  );
}
export function useBuyer() {
  const session = useContext(Context);
  if (!session) throw new Error('Buyer session is missing.');
  return session;
}
