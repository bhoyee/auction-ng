import { ApiError } from '@auction-ng/api-client/auth';
import {
  WITHDRAWAL_IN_PROGRESS,
  withdrawalConflictCode,
  withdrawalConflictMessages,
  withdrawalInProgressMessage,
} from '@auction-ng/shared/withdrawal-schemas';

// What a buyer reads when a withdrawal step fails (2026-12-03). Every step is
// safe to repeat: the same button resends the same request, which the server
// never applies twice, so the messages say so plainly.

export const WITHDRAWAL_UNREACHABLE =
  'We couldn’t reach GiddyDeal. Nothing was sent twice — check your connection and tap the same button again.';
export const WITHDRAWAL_SERVER_ERROR =
  'Something went wrong on our side. Nothing was sent twice. Try the same button again in a minute, or check your withdrawal history.';
// The bank service (Paystack) is busy or limiting checks; nothing was saved.
export const WITHDRAWAL_BANK_BUSY =
  'The bank service is busy right now. Nothing was saved or sent. Try again in a few minutes.';

export function withdrawalError(
  error: unknown,
  conflictMessage?: string,
): { message: string; inProgress: boolean } {
  const plain = (message: string) => ({ message, inProgress: false });
  if (!(error instanceof ApiError)) return plain(WITHDRAWAL_UNREACHABLE);
  if (error.code === WITHDRAWAL_IN_PROGRESS)
    return { message: withdrawalInProgressMessage, inProgress: true };
  const linked = withdrawalConflictCode(error.code);
  if (linked) return plain(withdrawalConflictMessages[linked]);
  if (error.status === 429)
    return plain('Too many attempts. Please wait before trying again.');
  if (error.status === 422)
    return plain(
      'Insufficient funds. Your available balance must cover the withdrawal amount, transfer fee and any applicable levy. Enter a lower amount or add funds.',
    );
  if (error.status === 400)
    return plain('Check your bank details or withdrawal code and try again.');
  if (error.status === 401)
    return plain('Check your password or sign in again.');
  if (error.status === 409)
    return plain(
      conflictMessage ??
        'Check your available funds, daily limit and verification details before retrying.',
    );
  if (error.status === 503) return plain(WITHDRAWAL_BANK_BUSY);
  if (error.status >= 500) return plain(WITHDRAWAL_SERVER_ERROR);
  return plain(
    'This couldn’t be completed. Reload the page and check your withdrawal history before trying again.',
  );
}

/**
 * The request key for a withdrawal the buyer is entering, kept for this tab
 * so a retry after a reload sends the same request instead of a new one.
 */
export function savedWithdrawalKey(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  userId: string,
  request: { bankId: string; amountKobo: number },
  make: () => string = () => crypto.randomUUID(),
) {
  const slot = 'giddydeal:withdrawal-request:' + userId;
  try {
    const saved: unknown = JSON.parse(storage?.getItem(slot) ?? 'null');
    if (
      saved &&
      typeof saved === 'object' &&
      'key' in saved &&
      typeof saved.key === 'string' &&
      'bankId' in saved &&
      saved.bankId === request.bankId &&
      'amountKobo' in saved &&
      saved.amountKobo === request.amountKobo
    )
      return saved.key;
  } catch {
    // A broken saved value is replaced below.
  }
  const key = make();
  try {
    storage?.setItem(slot, JSON.stringify({ key, ...request }));
  } catch {
    // Private browsing can refuse storage; the in-memory key still works.
  }
  return key;
}
export function forgetWithdrawalKey(
  storage: Pick<Storage, 'removeItem'> | undefined,
  userId: string | undefined,
) {
  if (!userId) return;
  try {
    storage?.removeItem('giddydeal:withdrawal-request:' + userId);
  } catch {
    // Nothing to forget.
  }
}
