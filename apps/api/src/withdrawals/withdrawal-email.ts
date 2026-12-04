import { z } from 'zod';
import {
  formatNaira,
  koboSchema,
  WITHDRAWAL_REVIEW_MESSAGE,
} from '@auction-ng/shared';
import template from './withdrawal-email.generated.json';
export const withdrawalMailSchema = z
  .object({
    reference: z.string().regex(/^[A-F0-9]{8}$/),
    last4: z.string().regex(/^\d{4}$/),
    status: z.enum([
      'review',
      'received',
      'id_requested',
      'success',
      'failed',
      'reversed',
      'rejected',
      'cancelled',
      'levy_returned',
      'levy_kept',
    ]),
    amountKobo: koboSchema,
    feeKobo: koboSchema,
    returnedKobo: koboSchema,
    /** ₦50 stamp duty set apart after a failed transfer (owner 2026-12-04). */
    levyHeldKobo: koboSchema.optional(),
    /** Finance's reason when declining, written for the buyer. */
    reason: z.string().trim().max(500).optional(),
    walletUrl: z.url().refine((value) => {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            ['localhost', '127.0.0.1'].includes(url.hostname)))
      );
    }),
  })
  .strict();
export function withdrawalEmail(input: z.input<typeof withdrawalMailSchema>) {
  const data = withdrawalMailSchema.parse(input),
    sent = data.status === 'success',
    // Refunds and payouts (2026-12-04): "we've got it" and "please send ID"
    // read like a review: the money is set aside, not yet sent.
    review = ['review', 'received', 'id_requested'].includes(data.status),
    levyReturned = data.status === 'levy_returned',
    levyKept = data.status === 'levy_kept',
    levy = levyReturned || levyKept;
  const heading = levyReturned
    ? 'The ₦50 stamp duty is back in your wallet'
    : levyKept
      ? 'About the ₦50 stamp duty on your withdrawal'
      : data.status === 'received'
        ? 'We’ve received your withdrawal'
        : data.status === 'id_requested'
          ? 'Please confirm your identity for your withdrawal'
          : review
            ? 'Your withdrawal is being reviewed'
            : sent
              ? 'Your withdrawal was sent'
              : data.status === 'cancelled'
                ? 'Your withdrawal was cancelled'
                : data.status === 'reversed'
                  ? 'Your withdrawal was reversed'
                  : data.status === 'rejected'
                    ? 'Your withdrawal was declined'
                    : 'Your withdrawal did not complete';
  const held = data.levyHeldKobo
    ? ` ${formatNaira(data.levyHeldKobo)} government stamp duty is set aside in your wallet while we confirm with Paystack whether it comes back. If it does, we’ll add it to your wallet.`
    : '';
  const values: Record<string, string> = {
    heading,
    message: levyReturned
      ? `Paystack returned the ${formatNaira(data.returnedKobo)} stamp duty from your withdrawal that didn’t go through. It’s now in your available balance.`
      : levyKept
        ? `Paystack kept the ${formatNaira(data.feeKobo)} government stamp duty from your withdrawal that didn’t go through. It can’t be refunded, so it has been taken from the amount we set aside. The rest of your money was already back in your wallet.`
        : data.status === 'received'
          ? 'We’re processing your withdrawal now. The money is set aside in your wallet and we’ll email you when it’s sent to your bank.'
          : data.status === 'id_requested'
            ? 'Before we send this withdrawal, we need to confirm it’s you. Reply to this email with a clear photo of a government ID (NIN slip, driver’s licence, voter’s card or international passport) showing the same name as your bank account. Your money stays set aside in your wallet until we’ve checked it.'
            : review
              ? WITHDRAWAL_REVIEW_MESSAGE
              : data.status === 'rejected' && data.reason
                ? `We couldn’t send this withdrawal: ${data.reason} The full amount is back in your wallet.`
                : sent
                  ? 'Your withdrawal has been sent to your verified bank account. Your bank may take longer to display the credit.'
                  : data.status === 'cancelled'
                    ? 'You cancelled this withdrawal before approval. Any reserved funds have been released to your available wallet balance. No withdrawal fees were charged.'
                    : 'The available refund has been returned to your wallet. Any provider charges retained are shown below.' +
                      held,
    reference: data.reference,
    last4: data.last4,
    amountLabel: review
      ? 'Amount requested'
      : sent
        ? 'Sent to your bank'
        : 'Returned to your wallet',
    amount: formatNaira(sent || review ? data.amountKobo : data.returnedKobo),
    feeLabel:
      sent || review
        ? 'Fees and levy'
        : levy
          ? 'Stamp duty kept'
          : 'Retained provider charges',
    fees: formatNaira(data.feeKobo),
    walletUrl: data.walletUrl,
  };
  const escape = (value: string) =>
    value.replace(
      /[&<>"']/g,
      (char) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[char] ?? char,
    );
  const render = (value: string, html: boolean) =>
    value.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
      html ? escape(values[key] ?? '') : (values[key] ?? ''),
    );
  return {
    Subject: `${heading} — GiddyDeal`,
    HTML: render(template.html, true),
    Text: render(template.text, false),
  };
}
