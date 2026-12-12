import { expect, it } from 'vitest';
import {
  checkoutResult,
  checkoutWasCancelled,
} from '../apps/mobile/lib/checkout-result';

it('knows when the buyer pressed Cancel on Paystack', () => {
  const id = 'befb5e30-e497-47ec-ad8d-7258be80eadb';
  expect(
    checkoutWasCancelled(
      `giddydeal://wallet?payment=${id}&kind=wallet_transfer&cancelled=1`,
    ),
  ).toBe(true);
  expect(
    checkoutWasCancelled(`giddydeal://wallet?payment=${id}&kind=wallet`),
  ).toBe(false);
  expect(checkoutWasCancelled(undefined)).toBe(false);
  expect(checkoutWasCancelled('https://evil.example/?cancelled=1')).toBe(false);
});

it('explains every top-up result in plain words', () => {
  expect(checkoutResult('credited', 50000)).toEqual({
    tone: 'success',
    title: 'Wallet funded',
    message: '₦500 has been added to your wallet.',
  });
  expect(checkoutResult('pending', 50000).title).toBe('Waiting for Paystack');
  for (const status of ['failed', 'cancelled'] as const)
    expect(checkoutResult(status, 50000)).toMatchObject({
      title: 'Payment cancelled',
    });
});
