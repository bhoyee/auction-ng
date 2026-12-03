import { describe, expect, it } from 'vitest';
import { ApiError } from '../packages/api-client/src/auth';
import {
  forgetWithdrawalKey,
  savedWithdrawalKey,
  withdrawalError,
} from '../apps/web/lib/withdrawal-errors';

describe('buyer withdrawal messages', () => {
  it.each([
    [new TypeError('fetch failed'), 'couldn’t reach GiddyDeal', false],
    [new ApiError(500), 'Nothing was sent twice', false],
    [new ApiError(503), 'bank service is busy', false],
    [
      new ApiError(409, 'WITHDRAWAL_IN_PROGRESS'),
      'already have a withdrawal in progress',
      true,
    ],
    [new ApiError(409), 'daily limit', false],
    [
      new ApiError(409, 'BVN_ALREADY_LINKED'),
      'This BVN is already linked',
      false,
    ],
    [
      new ApiError(409, 'BANK_ACCOUNT_ALREADY_LINKED'),
      'This bank account is already linked',
      false,
    ],
    [new ApiError(422), 'Insufficient funds', false],
    [new ApiError(429), 'Too many attempts', false],
    [new ApiError(401), 'password', false],
    [new ApiError(400), 'withdrawal code', false],
  ])('%s', (error, text, inProgress) => {
    const shown = withdrawalError(error);
    expect(shown.message).toContain(text);
    expect(shown.inProgress).toBe(inProgress);
    expect(shown.message).not.toContain('could not be confirmed');
  });
  it('uses the step’s own conflict message', () => {
    expect(withdrawalError(new ApiError(409), 'Bank changed.').message).toBe(
      'Bank changed.',
    );
  });
});

describe('saved withdrawal request key', () => {
  const memory = () => {
    const values = new Map<string, string>();
    return {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => void values.set(k, v),
      removeItem: (k: string) => void values.delete(k),
    };
  };
  const request = { bankId: 'bank-1', amountKobo: 100_000 };
  it('reuses the same key for the same withdrawal after a reload', () => {
    const storage = memory();
    let n = 0;
    const make = () => 'key-' + ++n;
    const first = savedWithdrawalKey(storage, 'buyer-1', request, make);
    expect(savedWithdrawalKey(storage, 'buyer-1', request, make)).toBe(first);
    // A different amount, bank or buyer is a different request.
    expect(
      savedWithdrawalKey(
        storage,
        'buyer-1',
        { ...request, amountKobo: 200_000 },
        make,
      ),
    ).not.toBe(first);
    expect(savedWithdrawalKey(storage, 'buyer-2', request, make)).not.toBe(
      first,
    );
  });
  it('starts fresh once forgotten, and survives broken or refused storage', () => {
    const storage = memory();
    const first = savedWithdrawalKey(storage, 'b', request, () => 'one');
    forgetWithdrawalKey(storage, 'b');
    expect(savedWithdrawalKey(storage, 'b', request, () => 'two')).toBe('two');
    expect(first).toBe('one');
    storage.setItem('giddydeal:withdrawal-request:c', '{not json');
    expect(savedWithdrawalKey(storage, 'c', request, () => 'three')).toBe(
      'three',
    );
    const refusing = {
      getItem: () => {
        throw Error('blocked');
      },
      setItem: () => {
        throw Error('blocked');
      },
    };
    expect(savedWithdrawalKey(refusing, 'd', request, () => 'four')).toBe(
      'four',
    );
  });
});
