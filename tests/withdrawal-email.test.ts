import { expect, it } from 'vitest';
import { withdrawalEmail } from '../apps/api/src/withdrawals/withdrawal-email';
import { signInEmail } from '../apps/api/src/auth/email-provider';
const input = {
  reference: 'A7D93BC2',
  last4: '6789',
  status: 'success' as const,
  amountKobo: 100000,
  feeKobo: 1000,
  returnedKobo: 0,
  walletUrl: 'https://auctionng.com/wallet',
};
it('renders professional status emails without private bank details or invented instant arrival', () => {
  const mail = withdrawalEmail(input);
  expect(mail.Subject).toContain('withdrawal was sent');
  expect(mail.Text).toContain('may take longer');
  expect(mail.HTML).toContain('ending <strong>6789');
  expect(mail.HTML).not.toContain('0123456789');
  for (const status of ['failed', 'reversed', 'rejected'] as const) {
    const result = withdrawalEmail({
      ...input,
      status,
      returnedKobo: 101000,
      feeKobo: 0,
    });
    expect(result.Text).toContain('returned to your wallet');
  }
  expect(() =>
    withdrawalEmail({ ...input, walletUrl: 'javascript:alert(1)' }),
  ).toThrow();
});
it('labels withdrawal codes separately from sign-in and recovery codes', () => {
  const mail = signInEmail('123456', 'withdraw');
  expect(mail.Subject.toLowerCase()).toContain('withdrawal');
  expect(mail.Text).toMatch(/confirm your wallet withdrawal/i);
});
it('explains cancellation without claiming a bank transfer or charging a fee', () => {
  const mail = withdrawalEmail({
    ...input,
    status: 'cancelled',
    feeKobo: 0,
    returnedKobo: 101000,
  });
  expect(mail.Subject).toContain('cancelled');
  expect(mail.Text).toContain('No withdrawal fees were charged');
  expect(mail.Text).not.toContain('has been sent');
});
it('explains the ₦50 stamp duty set apart after a failed transfer, and how it settled', () => {
  const failed = withdrawalEmail({
    ...input,
    status: 'failed',
    amountKobo: 2000000,
    feeKobo: 0,
    returnedKobo: 2002500,
    levyHeldKobo: 5000,
  });
  expect(failed.Text).toContain('₦20,025');
  expect(failed.Text).toContain('₦50 government stamp duty is set aside');
  const back = withdrawalEmail({
    ...input,
    status: 'levy_returned',
    feeKobo: 0,
    returnedKobo: 5000,
  });
  expect(back.Subject).toContain('stamp duty is back in your wallet');
  expect(back.Text).toContain('Paystack returned the ₦50');
  const kept = withdrawalEmail({
    ...input,
    status: 'levy_kept',
    feeKobo: 5000,
    returnedKobo: 0,
  });
  expect(kept.Text).toContain('Paystack kept the ₦50');
  expect(kept.Text).toContain('can’t be refunded');
});
