'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TwoFactorProof } from '@auction-ng/shared/two-factor-schemas';
import { createStaffAuthClient } from '@auction-ng/api-client/staff-auth';
import { ApiError } from '@auction-ng/api-client/auth';
import { BrandLogo } from '@auction-ng/ui/web/brand-logo';
import { StaffMessage } from '@auction-ng/ui/web/staff-dashboard-view';
import { PasswordInput } from '@auction-ng/ui/web/password-input';
import { TwoFactorInput } from '@auction-ng/ui/web/two-factor-input';
import { Button } from '@auction-ng/ui/web/button';
import {
  Check,
  CircleAlert,
  CircleCheck,
  KeyRound,
  LogIn,
  Mail,
} from '@auction-ng/ui/web/icons';

const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const MIN_LENGTH = 15;

function ResetBrand() {
  return (
    <aside className="lv-staff-login-brand" aria-label="GiddyDeal staff portal">
      <div className="lv-staff-login-logo">
        <BrandLogo />
      </div>
      <div>
        <h2>Get back into your staff account.</h2>
        <ul>
          <li>
            <Mail size={20} aria-hidden="true" /> Open the link from your reset
            email
          </li>
          <li>
            <KeyRound size={20} aria-hidden="true" /> Choose a new password
          </li>
          <li>
            <LogIn size={20} aria-hidden="true" /> Sign in with it
          </li>
        </ul>
      </div>
      <p>Your password is private. GiddyDeal staff will never ask for it.</p>
    </aside>
  );
}

/** Staff password reset from an email link (2026-12-12). */
export function StaffPasswordReset() {
  // The reset link doesn't need a real device: it never signs in.
  const client = useMemo(
    () => createStaffAuthClient(api, '00000000-0000-4000-8000-000000000000'),
    [],
  );
  const [token, setToken] = useState(''),
    [state, setState] = useState<'checking' | 'invalid' | 'ready' | 'done'>(
      'checking',
    ),
    [twoFactor, setTwoFactor] = useState(false),
    [password, setPassword] = useState(''),
    [repeat, setRepeat] = useState(''),
    [factor, setFactor] = useState<TwoFactorProof>({
      method: 'authenticator',
      code: '',
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // Read once (development runs effects twice), then removed from the address
  // bar and history so the link isn't left behind on a shared computer.
  const link = useRef<string | null>(null);
  useEffect(() => {
    link.current ??= window.location.hash.slice(1);
    const value = link.current;
    window.history.replaceState(null, '', '/reset-password');
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) {
      setState('invalid');
      return;
    }
    setToken(value);
    let active = true;
    client
      .checkPasswordReset(value)
      .then((details) => {
        if (!active) return;
        setTwoFactor(details.twoFactor);
        setState('ready');
      })
      .catch(() => {
        if (active) setState('invalid');
      });
    return () => {
      active = false;
    };
  }, [client]);

  const longEnough = password.length >= MIN_LENGTH;
  const matches = repeat.length > 0 && password === repeat;

  async function finish() {
    if (!longEnough) {
      setError(`Use at least ${MIN_LENGTH} characters for your password.`);
      return;
    }
    if (!matches) {
      setError('The two passwords don’t match. Type the same password twice.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await client.finishPasswordReset({
        token,
        newPassword: password,
        ...(twoFactor ? { factor } : {}),
      });
      setState('done');
      setToken('');
      setPassword('');
      setRepeat('');
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 422
          ? 'Check your authenticator or recovery code. Each code can be used once.'
          : cause instanceof ApiError && cause.status === 400
            ? 'This reset link has expired or was already used. Ask for a new one from the sign-in page.'
            : 'We couldn’t change your password. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="lv-staff-login">
      <ResetBrand />
      <div className="lv-staff-login-panel">
        <section
          className="agn-staff-sign-in lv-enroll-card"
          aria-labelledby="reset-title"
          aria-busy={state === 'checking'}
        >
          <p className="agn-staff-sign-in-eyebrow">Staff password reset</p>
          {state === 'checking' && (
            <>
              <h1 id="reset-title">Checking your link…</h1>
              <p className="lv-enroll-wait">
                <span className="lv-staff-boot-spinner" aria-hidden="true" />
                This only takes a moment.
              </p>
            </>
          )}
          {state === 'invalid' && (
            <>
              <div className="lv-enroll-icon lv-enroll-icon--warn">
                <CircleAlert size={28} aria-hidden="true" />
              </div>
              <h1 id="reset-title">This reset link can’t be used</h1>
              <p>
                It may have expired, already been used, or been replaced by a
                newer email. Reset links work once and last 30 minutes.
              </p>
              <a
                className="agn-button agn-button--primary lv-enroll-action"
                href="/?forgot=1"
              >
                Ask for a new link
              </a>
            </>
          )}
          {state === 'ready' && (
            <>
              <h1 id="reset-title">Choose a new password</h1>
              <p>
                Setting a new password signs you out on every device. You’ll
                then sign in with it.
              </p>
              {error && <StaffMessage>{error}</StaffMessage>}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void finish();
                }}
              >
                <PasswordInput
                  label="New password"
                  minLength={MIN_LENGTH}
                  maxLength={128}
                  required
                  value={password}
                  autoComplete="new-password"
                  onChange={(e) => setPassword(e.target.value)}
                />
                <PasswordInput
                  label="Confirm new password"
                  required
                  value={repeat}
                  autoComplete="new-password"
                  onChange={(e) => setRepeat(e.target.value)}
                />
                <ul className="lv-enroll-checks" aria-label="Password checks">
                  <li data-met={longEnough}>
                    <Check size={16} aria-hidden="true" />
                    At least {MIN_LENGTH} characters
                    <span className="agn-sr-only">
                      {longEnough ? ' (done)' : ' (not yet)'}
                    </span>
                  </li>
                  <li data-met={matches}>
                    <Check size={16} aria-hidden="true" />
                    Both passwords match
                    <span className="agn-sr-only">
                      {matches ? ' (done)' : ' (not yet)'}
                    </span>
                  </li>
                </ul>
                {twoFactor && (
                  <TwoFactorInput
                    value={factor}
                    onChange={setFactor}
                    disabled={busy}
                  />
                )}
                <Button type="submit" busy={busy}>
                  Save new password
                </Button>
              </form>
            </>
          )}
          {state === 'done' && (
            <>
              <div className="lv-enroll-icon lv-enroll-icon--done">
                <CircleCheck size={28} aria-hidden="true" />
              </div>
              <h1 id="reset-title">Your password has been changed</h1>
              <p>
                You’ve been signed out everywhere. Sign in with your new
                password.
              </p>
              <a
                className="agn-button agn-button--primary lv-enroll-action"
                href="/"
              >
                Go to staff sign in
              </a>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
