'use client';
import { useEffect, useState } from 'react';
import { createStaffAuthClient } from '@auction-ng/api-client/staff-auth';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { BuyerStack } from '@auction-ng/ui/web/buyer';
import { Input } from '@auction-ng/ui/web/input';
import { Toast } from '@auction-ng/ui/web/toast';

/**
 * "Forgot password?" on the staff sign-in page (2026-12-12). Opens by itself
 * from the lockout and new-device emails (`/?forgot=1`).
 */
export function StaffForgotPassword({
  baseUrl,
  deviceId,
}: {
  baseUrl: string;
  deviceId: string;
}) {
  const [open, setOpen] = useState(false),
    [email, setEmail] = useState(''),
    [sent, setSent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('forgot') !== '1') return;
    setOpen(true);
    url.searchParams.delete('forgot');
    window.history.replaceState(null, '', url.pathname + url.search);
  }, []);
  const close = () => {
    if (busy) return;
    setOpen(false);
    setSent(false);
    setError('');
  };
  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Forgot password?
      </Button>
      <Dialog open={open} title="Reset your staff password" onClose={close}>
        {sent ? (
          <BuyerStack>
            <p role="status">
              If {email} belongs to a staff account, we’ve sent it a link to set
              a new password. The link works once, for 30 minutes. Check your
              spam folder if it hasn’t arrived in a few minutes.
            </p>
            <Button onClick={close}>Back to sign in</Button>
          </BuyerStack>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              setBusy(true);
              setError('');
              createStaffAuthClient(baseUrl, deviceId)
                .requestPasswordReset(email)
                .then(() => setSent(true))
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof ApiError && cause.status === 429
                      ? 'Too many requests. Wait 15 minutes, then try again.'
                      : 'We couldn’t send the email. Check your connection and try again.',
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            <BuyerStack>
              {error && (
                <Toast emphasis tone="error" onClose={() => setError('')}>
                  {error}
                </Toast>
              )}
              <p>
                Enter your staff email and we’ll send you a link to choose a new
                password. If you use an authenticator app, you’ll need it too.
              </p>
              <Input
                label="Staff email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="username"
                required
              />
              <Button type="submit" busy={busy}>
                Send reset link
              </Button>
            </BuyerStack>
          </form>
        )}
      </Dialog>
    </>
  );
}
