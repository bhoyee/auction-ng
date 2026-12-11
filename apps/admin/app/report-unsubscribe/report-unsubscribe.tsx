'use client';
import { useEffect, useRef, useState } from 'react';
import { createReportUnsubscribeClient } from '@auction-ng/api-client/reports';
import { ApiError } from '@auction-ng/api-client/auth';
import { BrandLogo } from '@auction-ng/ui/web/brand-logo';
import { Button } from '@auction-ng/ui/web/button';
import { StaffMessage } from '@auction-ng/ui/web/staff-dashboard-view';
import { CircleAlert, CircleCheck, MailX } from '@auction-ng/ui/web/icons';

// The stop link in scheduled report emails sent to addresses an admin added
// (Reports part 4, 2026-12-11). No account: the signed token is the proof.

const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
type State =
  | { step: 'checking' }
  | { step: 'invalid'; message: string }
  | { step: 'ready' | 'stopped'; title: string; email: string };

export function ReportUnsubscribe() {
  const [state, setState] = useState<State>({ step: 'checking' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Read once: development runs effects twice, and the token is cleared
  // from the address bar after the first read.
  const token = useRef<string | null>(null);
  const client = useRef(createReportUnsubscribeClient(api));
  useEffect(() => {
    token.current ??= window.location.hash.slice(1);
    window.history.replaceState(null, '', '/report-unsubscribe');
    const value = token.current;
    if (!/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(value)) {
      setState({
        step: 'invalid',
        message: 'This link isn’t complete. Open it again from the email.',
      });
      return;
    }
    client.current
      .check(value)
      .then((r) => setState({ step: r.stopped ? 'stopped' : 'ready', ...r }))
      .catch((cause: unknown) =>
        setState({
          step: 'invalid',
          message:
            cause instanceof ApiError
              ? cause.message
              : 'Couldn’t reach GiddyDeal. Check your connection and try again.',
        }),
      );
  }, []);
  const stop = async () => {
    if (!token.current) return;
    setBusy(true);
    setError('');
    try {
      const r = await client.current.stop(token.current);
      setState({ step: 'stopped', ...r });
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : 'Couldn’t reach GiddyDeal. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="lv-staff-login lv-unsub">
      <div className="lv-staff-login-panel">
        <section
          className="agn-staff-sign-in lv-enroll-card"
          aria-labelledby="unsub-title"
          aria-busy={state.step === 'checking'}
        >
          <div className="lv-unsub-logo">
            <BrandLogo />
          </div>
          <p className="agn-staff-sign-in-eyebrow">Scheduled reports</p>
          {state.step === 'checking' && (
            <>
              <h1 id="unsub-title">Checking your link…</h1>
              <p className="lv-enroll-wait">
                <span className="lv-staff-boot-spinner" aria-hidden="true" />
                This only takes a moment.
              </p>
            </>
          )}
          {state.step === 'invalid' && (
            <>
              <div className="lv-enroll-icon lv-enroll-icon--warn">
                <CircleAlert size={28} aria-hidden="true" />
              </div>
              <h1 id="unsub-title">This link can’t be used</h1>
              <p>{state.message}</p>
              <p className="agn-hint">
                Use the link in your latest report email, or ask the GiddyDeal
                admin who added you to remove your address.
              </p>
            </>
          )}
          {state.step === 'ready' && (
            <>
              <div className="lv-enroll-icon">
                <MailX size={28} aria-hidden="true" />
              </div>
              <h1 id="unsub-title">Stop getting the {state.title}?</h1>
              <p>
                We’ll stop sending it to {state.email}. An admin can add you
                again later.
              </p>
              {error && <StaffMessage>{error}</StaffMessage>}
              <Button disabled={busy} onClick={() => void stop()}>
                {busy ? 'Stopping…' : 'Stop sending me this report'}
              </Button>
            </>
          )}
          {state.step === 'stopped' && (
            <>
              <div className="lv-enroll-icon lv-enroll-icon--done">
                <CircleCheck size={28} aria-hidden="true" />
              </div>
              <h1 id="unsub-title">You won’t get this report any more</h1>
              <p>
                The {state.title} will no longer be sent to {state.email}.
              </p>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
