'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createStaffConfirmClient } from '@auction-ng/api-client/staff-confirm';
import { createTwoFactorClient } from '@auction-ng/api-client/two-factor';
import {
  staffTwoStepTimeLeft,
  type StaffAttention,
  type StaffConfirmStatus,
} from '@auction-ng/shared/staff-policy';
import { BrandLogo } from '@auction-ng/ui/web/brand-logo';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { ShieldCheck } from '@auction-ng/ui/web/icons';
import { Toast } from '@auction-ng/ui/web/toast';
import { TwoFactorSettings } from '@auction-ng/ui/web/two-factor-settings';
import { installStaffConfirm } from '../lib/staff-confirm-fetch';
import { StaffConfirmForm } from './staff-confirm-form';

const reasonText: Record<StaffAttention, string> = {
  'new-device': 'this device hasn’t been used with your account before',
  'new-country': 'you’re connecting from a country you haven’t worked from',
  'unusual-hour': 'this isn’t a time you usually sign in',
  'unusual-activity':
    'something about this sign-in changed while it was in use',
};
function why(reasons: StaffAttention[]) {
  const texts = reasons.map((reason) => reasonText[reason]);
  return texts.length
    ? `We’re checking because ${texts.join(', and ')}.`
    : 'We need to check it’s you before the staff portal opens.';
}

/**
 * Stands between signing in and the staff portal (2026-12-15): confirms an
 * unusual sign-in, holds people on the set-up screen once two-step sign-in is
 * overdue, and opens "Confirm it's you" when a sensitive action needs it. The
 * server makes every one of these decisions; this only shows them.
 */
export function StaffAccessGate({
  apiUrl,
  accessToken,
  deviceId,
  securityOpen,
  onSetUp,
  onSignOut,
  children,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  securityOpen: boolean;
  onSetUp(): void;
  onSignOut(): void;
  children(notice: ReactNode): ReactNode;
}) {
  const [status, setStatus] = useState<StaffConfirmStatus>();
  const [unknown, setUnknown] = useState(false);
  const [enabledNow, setEnabledNow] = useState(false);
  const [request, setRequest] = useState<{
    id: number;
    ready: boolean;
    resolve(confirmed: boolean): void;
  }>();
  const [cancelled, setCancelled] = useState(false);
  const token = useRef(accessToken);
  token.current = accessToken;
  const load = useCallback(
    () =>
      createStaffConfirmClient(apiUrl, {
        accessToken: token.current,
        deviceId,
      })
        .status()
        .then(setStatus)
        // Nothing is given away by carrying on: the server still refuses
        // whatever isn't allowed.
        .catch(() => setUnknown(true)),
    [apiUrl, deviceId],
  );
  useEffect(() => {
    if (!securityOpen) void load();
  }, [load, securityOpen]);
  useEffect(
    () =>
      installStaffConfirm({
        apiUrl,
        accessToken: () => token.current,
        setup: () => void load(),
        confirm: () =>
          new Promise<boolean>((resolve) => {
            const id = Date.now();
            setCancelled(false);
            // Opened first, so the page behind stays as it is while we ask
            // which check to show (two-step may have been turned on since).
            setRequest({ id, resolve, ready: false });
            void load().then(() =>
              setRequest((open) =>
                open?.id === id ? { ...open, ready: true } : open,
              ),
            );
          }),
      }),
    [apiUrl, load],
  );
  const twoFactor = useMemo(
    () => createTwoFactorClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const answer = (confirmed: boolean) => {
    request?.resolve(confirmed);
    setRequest(undefined);
    setCancelled(!confirmed);
  };

  if (!status && !unknown)
    return (
      <main
        className="lv-staff-boot"
        role="status"
        aria-label="Opening the staff workspace"
      >
        <BrandLogo />
        <span className="lv-staff-boot-spinner" aria-hidden="true" />
      </main>
    );
  if (status?.state === 'setup')
    return (
      <GatePage
        title="Turn on two-step sign-in"
        text="Your 7 days to set this up have ended. Every staff account needs a code from an authenticator app when signing in. It takes about two minutes, then the portal opens."
        onSignOut={onSignOut}
      >
        <TwoFactorSettings
          client={twoFactor}
          onChanged={setEnabledNow}
          makeQr={async (uri) =>
            (await import('qrcode')).toDataURL(uri, { width: 200, margin: 2 })
          }
        />
        {enabledNow && (
          <Button onClick={() => void load()}>Open the staff portal</Button>
        )}
      </GatePage>
    );
  if (status?.state === 'confirm' && !request)
    return (
      <GatePage
        title="Confirm it’s you"
        text={`${why(status.reasons)} You won’t be asked about this again.`}
        onSignOut={onSignOut}
      >
        <StaffConfirmForm
          apiUrl={apiUrl}
          accessToken={accessToken}
          deviceId={deviceId}
          authenticator={status.authenticator}
          onConfirmed={setStatus}
        />
      </GatePage>
    );
  return (
    <>
      {children(
        status?.twoStepDueAt ? (
          <TwoStepCountdown
            dueAt={status.twoStepDueAt}
            now={Date.parse(status.serverTime)}
            onSetUp={onSetUp}
          />
        ) : null,
      )}
      <Dialog
        open={!!request}
        title="Confirm it’s you"
        onClose={() => answer(false)}
      >
        {request?.ready && (
          <div className="lv-staff-confirm">
            <p className="agn-unlock-intro">
              <ShieldCheck size={20} aria-hidden="true" />
              {status?.reasons.length
                ? why(status.reasons)
                : 'This action involves money, access or personal data. You won’t be asked again for 10 minutes.'}
            </p>
            <StaffConfirmForm
              key={request.id}
              apiUrl={apiUrl}
              accessToken={accessToken}
              deviceId={deviceId}
              authenticator={status?.authenticator ?? true}
              onConfirmed={(value) => {
                setStatus(value);
                answer(true);
              }}
            />
          </div>
        )}
      </Dialog>
      {cancelled && (
        <Toast floating tone="info" onClose={() => setCancelled(false)}>
          Nothing was done, because you didn’t confirm it’s you.
        </Toast>
      )}
    </>
  );
}

function GatePage({
  title,
  text,
  onSignOut,
  children,
}: {
  title: string;
  text: string;
  onSignOut(): void;
  children: ReactNode;
}) {
  return (
    <main className="lv-staff-gate" aria-labelledby="staff-gate-title">
      <BrandLogo />
      <section>
        <h1 id="staff-gate-title">{title}</h1>
        <p>{text}</p>
        {children}
      </section>
      <Button variant="ghost" onClick={onSignOut}>
        Sign out
      </Button>
    </main>
  );
}

/** Stays until two-step sign-in is on: the deadline is real. */
function TwoStepCountdown({
  dueAt,
  now,
  onSetUp,
}: {
  dueAt: string;
  now: number;
  onSetUp(): void;
}) {
  return (
    <aside
      className="agn-two-factor-reminder"
      aria-label="Two-step sign-in deadline"
    >
      <ShieldCheck size={20} strokeWidth={1.75} aria-hidden="true" />
      <div>
        <strong>
          Turn on two-step sign-in: {staffTwoStepTimeLeft(dueAt, now)} left
        </strong>
        <p>
          Staff accounts need a code from an authenticator app. After that the
          portal opens only once it’s set up.
        </p>
        <button
          type="button"
          className="agn-two-factor-reminder-action"
          onClick={onSetUp}
        >
          Turn on two-step sign-in
        </button>
      </div>
    </aside>
  );
}
