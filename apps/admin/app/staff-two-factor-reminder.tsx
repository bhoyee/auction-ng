'use client';
import { useEffect, useState } from 'react';
import { createTwoFactorClient } from '@auction-ng/api-client/two-factor';
import { TWO_FACTOR_REMINDER_STAFF_MESSAGE } from '@auction-ng/shared/two-factor-reminder';
import { TwoFactorReminder } from '@auction-ng/ui/web/two-factor-reminder';

/**
 * Staff without two-step sign-in (2026-12-11). Status is read again whenever
 * the Account security window closes, so turning it on hides this at once.
 */
export function StaffTwoFactorReminder({
  apiUrl,
  accessToken,
  deviceId,
  userId,
  securityOpen,
  onSetUp,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  userId: string;
  securityOpen: boolean;
  onSetUp(): void;
}) {
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    if (securityOpen) return;
    let active = true;
    createTwoFactorClient(apiUrl, { accessToken, deviceId })
      .status()
      .then((value) => {
        if (active) setEnabled(value.enabled);
      })
      // Unknown status shows nothing; the reminder is never worth an error.
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [apiUrl, accessToken, deviceId, securityOpen]);
  return (
    <TwoFactorReminder
      ownerId={userId}
      enabled={enabled}
      message={TWO_FACTOR_REMINDER_STAFF_MESSAGE}
      action={{ label: 'Turn on two-step sign-in', onClick: onSetUp }}
    />
  );
}
