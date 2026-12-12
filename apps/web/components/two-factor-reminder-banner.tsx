'use client';
import { TwoFactorReminder } from '@auction-ng/ui/web/two-factor-reminder';
import { TWO_FACTOR_REMINDER_BUYER_MESSAGE } from '@auction-ng/shared/two-factor-reminder';
import { useBuyer } from '../lib/session';

/** Buyers without two-step sign-in (2026-12-11); hidden on the account page itself. */
export function BuyerTwoFactorReminder({ pathname }: { pathname: string }) {
  const user = useBuyer().tokens?.user;
  if (!user || user.role !== 'buyer' || pathname === '/account') return null;
  return (
    <TwoFactorReminder
      ownerId={user.id}
      enabled={user.twoFactorEnabled}
      message={TWO_FACTOR_REMINDER_BUYER_MESSAGE}
      action={{
        label: 'Turn on two-step sign-in',
        href: '/account#two-factor',
      }}
    />
  );
}
