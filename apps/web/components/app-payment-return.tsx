'use client';
import { useEffect } from 'react';
import { BuyerPage } from '@auction-ng/ui/web/buyer-page';
import { BuyerStack } from '@auction-ng/ui/web/buyer';
import {
  PaymentReturnLink,
  PaymentStatusCard,
} from '@auction-ng/ui/web/payment-status';

/**
 * Paystack's return (or Cancel) for a checkout started in the mobile app
 * (2026-12-12). The phone's browser isn't signed in to the website, so this
 * page only hands the buyer back to the app; the app checks the payment
 * with the API itself. Nothing here proves or shows a payment.
 */
export function AppPaymentReturn({ link }: { link: string }) {
  useEffect(() => {
    window.location.replace(link);
  }, [link]);
  return (
    <BuyerPage narrow title="Payment status">
      <BuyerStack>
        <PaymentStatusCard status="pending" title="Returning you to the app">
          <p>
            We’re opening the GiddyDeal app so it can check your payment. If it
            doesn’t open, tap the button below.
          </p>
        </PaymentStatusCard>
        <PaymentReturnLink href={link}>
          Back to the GiddyDeal app
        </PaymentReturnLink>
      </BuyerStack>
    </BuyerPage>
  );
}
