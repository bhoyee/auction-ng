import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { useSession } from '../../lib/session';

/**
 * The app has no idle sign-out (owner decision 2026-12-13): a sign-in lasts
 * 90 days from the latest renewal. This only opens sign-in, with an
 * explanation, when the server ends a sign-in (unused for 90 days, password
 * reset or signed out elsewhere).
 */
export function NativeBuyerInactivity() {
  const { session, sessionExpired } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (sessionExpired && !session) router.replace('/sign-in?expired=1');
  }, [sessionExpired, session, router]);
  return null;
}
