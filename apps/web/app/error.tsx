'use client';
import { useEffect } from 'react';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { ErrorState } from '@auction-ng/ui/web/error-state';
import { reportClientError } from '../lib/error-reporting';
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => reportClientError(error), [error]);
  return (
    <BuyerPage narrow title="Page unavailable">
      <ErrorState onRetry={reset}>
        Check your connection and try loading the page again.
      </ErrorState>
    </BuyerPage>
  );
}
