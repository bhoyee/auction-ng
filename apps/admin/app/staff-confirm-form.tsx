'use client';
import { useState } from 'react';
import { ApiError } from '@auction-ng/api-client/auth';
import { createStaffConfirmClient } from '@auction-ng/api-client/staff-confirm';
import type { StaffConfirmStatus } from '@auction-ng/shared/staff-policy';
import type { TwoFactorProof } from '@auction-ng/shared/two-factor-schemas';
import { Button } from '@auction-ng/ui/web/button';
import { OtpInput } from '@auction-ng/ui/web/otp-input';
import { PasswordInput } from '@auction-ng/ui/web/password-input';
import { TwoFactorInput } from '@auction-ng/ui/web/two-factor-input';

function message(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 429)
      return 'Too many tries. Wait 15 minutes, then try again.';
    if (error.code === 'TWO_FACTOR_REQUIRED')
      return 'Two-step sign-in is now on for your account. Reload this page and use your authenticator code.';
    if (error.code === 'TWO_FACTOR_INVALID')
      return 'That code isn’t right or was already used. Wait for a new code and try again.';
    if (error.status === 401) return 'Your session ended. Sign in again.';
    if (error.detail) return error.detail;
  }
  return 'This couldn’t be checked. Check your connection and try again.';
}

/**
 * The authenticator code when two-step sign-in is on; otherwise the password
 * and then a code sent by email.
 */
export function StaffConfirmForm({
  apiUrl,
  accessToken,
  deviceId,
  authenticator,
  onConfirmed,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  authenticator: boolean;
  onConfirmed(status: StaffConfirmStatus): void;
}) {
  const [challenge, setChallenge] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [factor, setFactor] = useState<TwoFactorProof>({
    method: 'authenticator',
    code: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; text: string }>();
  const client = createStaffConfirmClient(apiUrl, { accessToken, deviceId });
  const step = authenticator ? 'factor' : challenge ? 'code' : 'password';
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (failure) {
      setError({
        field: failure instanceof ApiError ? failure.field : undefined,
        text: message(failure),
      });
    } finally {
      setBusy(false);
    }
  }
  const sendCode = () =>
    run(async () => {
      const asked = await client.start(password);
      setCode('');
      setChallenge(asked.id);
    });
  const inField =
    (error?.field === 'password' && step === 'password') ||
    (error?.field === 'code' && step === 'code');
  return (
    <form
      className="agn-unlock"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (step === 'password') void sendCode();
        else
          void run(async () =>
            onConfirmed(
              await client.finish(
                step === 'factor' ? { factor } : { id: challenge, code },
              ),
            ),
          );
      }}
    >
      {step === 'factor' && (
        <TwoFactorInput value={factor} onChange={setFactor} disabled={busy} />
      )}
      {step === 'password' && (
        <PasswordInput
          label="Your staff password"
          autoComplete="current-password"
          value={password}
          disabled={busy}
          error={inField ? error?.text : undefined}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      )}
      {step === 'code' && (
        <OtpInput
          label="Code from your email"
          hint="We sent a 6-digit code to your staff email. It works for 5 minutes."
          value={code}
          onValueChange={setCode}
          error={inField ? error?.text : undefined}
          disabled={busy}
          required
        />
      )}
      {error && !inField && (
        <p className="agn-unlock-error" role="alert">
          {error.text}
        </p>
      )}
      <div className="agn-unlock-actions">
        {step === 'code' && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void sendCode()}
          >
            Send a new code
          </Button>
        )}
        <Button
          type="submit"
          busy={busy}
          disabled={
            step === 'password'
              ? !password
              : step === 'code'
                ? code.length !== 6
                : !factor.code.trim()
          }
        >
          {step === 'password' ? 'Send code' : 'Confirm'}
        </Button>
      </div>
    </form>
  );
}
