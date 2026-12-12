import { formatNaira } from '@auction-ng/shared';

/** The app address Paystack's return and Cancel hand the phone back to. */
export const CHECKOUT_RETURN_URL = 'giddydeal://wallet';

export type CheckoutStatus = 'pending' | 'credited' | 'failed' | 'cancelled';
export type CheckoutResult = {
  tone: 'success' | 'info' | 'error';
  title: string;
  message: string;
};

/** True when the buyer pressed Cancel on Paystack's page. */
export function checkoutWasCancelled(returnUrl: string | undefined) {
  if (!returnUrl?.startsWith(CHECKOUT_RETURN_URL)) return false;
  try {
    return new URL(returnUrl).searchParams.get('cancelled') === '1';
  } catch {
    return false;
  }
}

/** What to tell the buyer after checking a wallet top-up (2026-12-12). */
export function checkoutResult(
  status: CheckoutStatus,
  creditKobo?: number,
): CheckoutResult {
  if (status === 'credited')
    return {
      tone: 'success',
      title: 'Wallet funded',
      message:
        creditKobo === undefined
          ? 'Your wallet has been funded.'
          : `${formatNaira(creditKobo)} has been added to your wallet.`,
    };
  if (status === 'pending')
    return {
      tone: 'info',
      title: 'Waiting for Paystack',
      message:
        'We’re still waiting for Paystack to confirm this payment. Your wallet updates by itself once it does, so don’t pay again.',
    };
  return {
    tone: 'info',
    title: 'Payment cancelled',
    message:
      'This top-up was cancelled and you weren’t charged. If money did leave your bank, it will still be added to your wallet once Paystack confirms it.',
  };
}

export const CHECKOUT_CHECK_FAILED: CheckoutResult = {
  tone: 'error',
  title: 'Couldn’t check this payment',
  message:
    'We couldn’t reach Paystack just now. Check your connection and tap Check status again. Don’t pay again.',
};

export const CHECKOUT_CANCEL_FAILED: CheckoutResult = {
  tone: 'error',
  title: 'Couldn’t cancel this top-up',
  message: 'Check your connection and try Cancel checkout again.',
};
