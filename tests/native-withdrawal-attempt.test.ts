import { expect, it } from 'vitest';
import type { WithdrawalStartInput } from '../packages/shared/src/withdrawal-schemas';
import {
  withdrawalAttempt,
  withdrawalStartError,
  withdrawalConfirmationError,
  bankVerificationError,
} from '../apps/mobile/lib/withdrawal-attempt';
import { ApiError } from '../packages/api-client/src/auth';

const original: WithdrawalStartInput = {
  bankId: '11111111-1111-4111-8111-111111111111',
  amountKobo: 100000,
  acceptedTotalKobo: 101000,
  password: 'synthetic-incorrect-proof',
  idempotencyKey: '22222222-2222-4222-8222-222222222222',
};
it.each([
  [new ApiError(422, 'TWO_FACTOR_INVALID'), 'new authenticator code'],
  [new ApiError(422, 'TWO_FACTOR_REQUIRED'), 'authenticator code'],
  [new ApiError(400), 'email code'],
  [new ApiError(401), 'Sign in again'],
  [new ApiError(409), 'bank account'],
  [new ApiError(429), 'Too many attempts'],
  [new ApiError(503), 'our side'],
  [new Error('private details'), 'couldn’t reach GiddyDeal'],
  [new ApiError(409, 'WITHDRAWAL_IN_PROGRESS'), 'already have a withdrawal'],
])('explains confirmation failure safely: %s', (error, text) => {
  const message = withdrawalConfirmationError(error);
  expect(message).toContain(text);
  expect(message).not.toContain('private details');
});
it('offers password correction for an authentication rejection', () => {
  expect(withdrawalStartError(new ApiError(401))).toContain(
    'password could not be verified',
  );
});
it('keeps uncertain outcomes on the same request without exposing internal errors', () => {
  const message = withdrawalStartError(
    new Error('private implementation detail'),
  );
  expect(message).toContain('couldn’t reach GiddyDeal');
  expect(message).toContain('tap the same button again');
  expect(message).not.toContain('private implementation detail');
});
it('says plainly when another withdrawal is already in progress', () => {
  expect(
    withdrawalStartError(new ApiError(409, 'WITHDRAWAL_IN_PROGRESS')),
  ).toBe(
    'You already have a withdrawal in progress. Finish or cancel it before starting another.',
  );
  expect(withdrawalStartError(new ApiError(502))).toContain(
    'wasn’t sent twice',
  );
});
it('asks throttled users to wait rather than create another request', () => {
  expect(withdrawalStartError(new ApiError(429))).toContain('Wait a little');
  expect(withdrawalStartError(new ApiError(429))).toContain('same withdrawal');
});

it('allows correcting a rejected password without creating a new withdrawal reference', () => {
  const corrected = withdrawalAttempt(original, {
    ...original,
    password: 'synthetic-correct-proof',
  });
  expect(corrected).toEqual({
    ...original,
    password: 'synthetic-correct-proof',
  });
  expect(original.password).toBe('synthetic-incorrect-proof');
});
it('retains the pending bank, amount, accepted fees and idempotency key after an uncertain result', () => {
  const retry = withdrawalAttempt(original, {
    bankId: '33333333-3333-4333-8333-333333333333',
    amountKobo: 900000,
    acceptedTotalKobo: 950000,
    password: 'synthetic-new-proof',
    idempotencyKey: '44444444-4444-4444-8444-444444444444',
  });
  expect(retry).toEqual({ ...original, password: 'synthetic-new-proof' });
});
it('snapshots the first request and returns stable exact retry values', () => {
  const first = withdrawalAttempt(undefined, original);
  expect(first).toEqual(original);
  expect(first).not.toBe(original);
  expect(withdrawalAttempt(first, original)).toEqual(first);
});
it('explains an already-linked BVN or bank account and a busy bank service', () => {
  expect(bankVerificationError(new ApiError(409, 'BVN_ALREADY_LINKED'))).toBe(
    'This BVN is already linked to another GiddyDeal account. Contact support.',
  );
  expect(
    bankVerificationError(new ApiError(409, 'BANK_ACCOUNT_ALREADY_LINKED')),
  ).toContain('bank account is already linked');
  expect(bankVerificationError(new ApiError(503))).toContain('busy');
  expect(bankVerificationError(new Error('private'))).not.toContain('private');
});
