'use client';
import { useEffect, useState } from 'react';
import { createBuyerRemindersClient } from '@auction-ng/api-client/buyer-reminders';
import { Toast } from '@auction-ng/ui/web/toast';
import { apiUrl, useBuyer } from '../lib/session';
import { useOnline } from '../lib/network';

/**
 * "Remind me 1 hour before watched items end" (2026-11-28). On by default;
 * shown only once the buyer's setting has loaded.
 */
export function WatchlistReminders() {
  const { tokens, deviceId } = useBuyer();
  const online = useOnline();
  const accessToken = tokens?.accessToken;
  const [endingSoon, setEndingSoon] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    text: string;
    tone: 'success' | 'error';
  }>();
  useEffect(() => {
    if (!accessToken || !deviceId) return;
    let active = true;
    createBuyerRemindersClient(apiUrl, { accessToken, deviceId })
      .get()
      .then((value) => {
        if (active) setEndingSoon(value.endingSoon);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [accessToken, deviceId]);
  if (endingSoon === undefined || !accessToken || !deviceId) return null;
  return (
    <div className="agn-watch-reminders">
      <label className="agn-saved-switch">
        <input
          type="checkbox"
          checked={endingSoon}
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
            createBuyerRemindersClient(apiUrl, { accessToken, deviceId })
              .set(next)
              .then((value) => {
                setEndingSoon(value.endingSoon);
                setMessage({
                  text: value.endingSoon
                    ? 'We’ll remind you about an hour before items you watch end, unless you’ve already bid.'
                    : 'Ending-soon reminders are off.',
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
        <span>Remind me 1 hour before watched items end</span>
      </label>
      {message && (
        <Toast tone={message.tone} onClose={() => setMessage(undefined)}>
          {message.text}
        </Toast>
      )}
    </div>
  );
}
