import { expect, it } from 'vitest';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { SafeExceptionFilter } from '../src/auth/safe-exception-filter';
function response(code: string, status = 409) {
  let text = '';
  const res = {
    statusCode: 0,
    setHeader: () => {},
    end: (value: string) => {
      text = value;
    },
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new SafeExceptionFilter().catch(
    new HttpException({ code, message: 'Private database details' }, status),
    host,
  );
  return JSON.parse(text) as { code?: string; message: string };
}
it('exposes only allowlisted storage codes and keeps internal messages private', () => {
  expect(response('PICKUP_STORAGE_POLICY_REQUIRED').code).toBe(
    'PICKUP_STORAGE_POLICY_REQUIRED',
  );
  expect(response('PICKUP_STORAGE_NOT_ELIGIBLE').code).toBe(
    'PICKUP_STORAGE_NOT_ELIGIBLE',
  );
  expect(response('PRIVATE_DATABASE_ERROR').code).toBeUndefined();
  expect(response('PICKUP_STORAGE_POLICY_REQUIRED').message).not.toContain(
    'Private database details',
  );
});
it('does not attach storage codes to unrelated failures or change authenticator responses', () => {
  expect(response('PICKUP_STORAGE_POLICY_REQUIRED', 500).code).toBeUndefined();
  expect(response('TWO_FACTOR_REQUIRED', 422)).toMatchObject({
    code: 'TWO_FACTOR_REQUIRED',
    message: 'Enter your authenticator or recovery code.',
  });
});
it('passes the withdrawal-in-progress code with its own fixed message only on a conflict', () => {
  expect(response('WITHDRAWAL_IN_PROGRESS')).toEqual({
    statusCode: 409,
    code: 'WITHDRAWAL_IN_PROGRESS',
    message:
      'You already have a withdrawal in progress. Finish or cancel it before starting another.',
  });
  expect(response('WITHDRAWAL_IN_PROGRESS', 500).code).toBeUndefined();
});
it('passes the already-linked BVN and bank account codes with fixed messages', () => {
  expect(response('BVN_ALREADY_LINKED')).toEqual({
    statusCode: 409,
    code: 'BVN_ALREADY_LINKED',
    message:
      'This BVN is already linked to another GiddyDeal account. Contact support.',
  });
  expect(response('BANK_ACCOUNT_ALREADY_LINKED')).toMatchObject({
    code: 'BANK_ACCOUNT_ALREADY_LINKED',
    message:
      'This bank account is already linked to another GiddyDeal account. Contact support.',
  });
  expect(response('BVN_ALREADY_LINKED', 500).code).toBeUndefined();
});
it('tells staff why a withdrawal approval was refused for a held or suspended buyer', () => {
  expect(response('WITHDRAWAL_ACCOUNT_HELD')).toMatchObject({
    statusCode: 409,
    code: 'WITHDRAWAL_ACCOUNT_HELD',
    message: expect.stringContaining('Release the hold in Fraud and risk'),
  });
  expect(response('WITHDRAWAL_BUYER_SUSPENDED').message).toContain(
    'This buyer is suspended',
  );
});
it('shows a notAllowed() message on a 403 but keeps every other 403 generic', () => {
  expect(response('NOT_ALLOWED', 403)).toEqual({
    statusCode: 403,
    message: 'Private database details',
  });
  expect(response('NOT_ALLOWED', 500).message).not.toContain(
    'Private database details',
  );
  expect(response('SOMETHING_ELSE', 403).message).toBe(
    'Your account or website does not have permission.',
  );
});
