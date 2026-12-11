'use client';
import { useEffect, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { BuyerLink, BuyerSkeleton } from '@auction-ng/ui/web/buyer';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { ErrorState } from '@auction-ng/ui/web/error-state';
import { EmptyState } from '@auction-ng/ui/web/empty-state';
import { useBuyer } from '../lib/session';

export function PrivateGate({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { tokens, ready, unchecked, retryCheck } = useBuyer();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (
      ready &&
      !unchecked &&
      !tokens &&
      pathname !== '/sign-in' &&
      pathname !== '/sign-up'
    )
      router.replace(
        `/sign-in?${new URLSearchParams({ next: pathname + window.location.search })}`,
      );
  }, [ready, unchecked, tokens, router, pathname]);
  return !ready ? (
    <BuyerPage narrow title={title}>
      <BuyerSkeleton />
    </BuyerPage>
  ) : unchecked ? (
    <BuyerPage narrow title={title}>
      <ErrorState title="We could not check your sign-in" onRetry={retryCheck}>
        Check your connection and try again in a moment.
      </ErrorState>
    </BuyerPage>
  ) : !tokens ? (
    <BuyerPage narrow title={title}>
      <EmptyState
        title="Sign in to view your account"
        action={<BuyerLink href="/sign-in">Sign in with email</BuyerLink>}
      >
        Your wallet, bids and pickup passes are private.
      </EmptyState>
    </BuyerPage>
  ) : (
    <>{children}</>
  );
}
