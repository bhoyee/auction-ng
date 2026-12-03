import {
  WITHDRAWAL_IN_PROGRESS,
  withdrawalConflictCode,
  withdrawalConflictMessages,
  withdrawalInProgressMessage,
  type WithdrawalStartInput,
} from '@auction-ng/shared';
import { ApiError } from '@auction-ng/api-client/auth';

// Every withdrawal step is safe to repeat: the same button resends the same
// request, which the server never applies twice (2026-12-03).
export const withdrawalUnreachable =
  'We couldn’t reach GiddyDeal. Nothing was sent twice — check your connection and tap the same button again.';
export const withdrawalServerError =
  'Something went wrong on our side. Your withdrawal wasn’t sent twice. Try the same button again in a minute, or check your withdrawal history.';
export const isWithdrawalInProgress = (error: unknown) =>
  error instanceof ApiError && error.code === WITHDRAWAL_IN_PROGRESS;

export function withdrawalConfirmationError(error: unknown) {
  if (isWithdrawalInProgress(error)) return withdrawalInProgressMessage;
  if (error instanceof ApiError) {
    if (error.code === 'TWO_FACTOR_INVALID')
      return 'Enter a new authenticator code. Each code can be used once; wait for the next code if you already used it to sign in.';
    if (error.code === 'TWO_FACTOR_REQUIRED')
      return 'Enter your authenticator code as well as the email code.';
    if (error.status === 400)
      return 'Check the six-digit withdrawal email code. If it has expired or too many attempts were made, start again.';
    if (error.status === 401 || error.status === 403)
      return 'Your withdrawal session could not be verified. Sign in again and check withdrawal history before starting another request.';
    if (error.status === 409)
      return 'The withdrawal could not be confirmed. Check your available balance, daily limit and verified bank account before retrying.';
    if (error.status === 429)
      return 'Too many attempts. Wait before retrying this same withdrawal.';
    if (error.status >= 500) return withdrawalServerError;
  }
  if (error instanceof Error && error.name === 'ZodError')
    return 'Check that both required codes contain exactly six digits. If they do, check withdrawal history before retrying this same withdrawal.';
  if (!(error instanceof ApiError)) return withdrawalUnreachable;
  return 'The confirmation result could not be checked. Check your withdrawal history, then retry this same withdrawal.';
}

export function withdrawalStartError(error: unknown) {
  if (!(error instanceof ApiError)) return withdrawalUnreachable;
  if (isWithdrawalInProgress(error)) return withdrawalInProgressMessage;
  if (error.status === 401)
    return 'Your password could not be verified. Check it and try again.';
  if (error.status === 429)
    return 'Too many attempts. Wait a little, then retry this same withdrawal.';
  if (error.status === 409)
    return 'Check your available balance, daily limit and verified bank account, then try again.';
  if (error.status >= 500) return withdrawalServerError;
  return 'This couldn’t be completed. Check your withdrawal history before trying again.';
}

export function bankVerificationError(error: unknown) {
  const linked =
    error instanceof ApiError ? withdrawalConflictCode(error.code) : undefined;
  if (linked) return withdrawalConflictMessages[linked];
  if (error instanceof ApiError && error.status === 503)
    return 'The bank service is busy right now. Nothing was saved. Try again in a few minutes.';
  return 'Bank verification could not be completed. Check the details and retry.';
}

/** Credentials may be corrected; the pending monetary instruction must not change. */
export function withdrawalAttempt(
  pending: Readonly<WithdrawalStartInput> | undefined,
  entered: WithdrawalStartInput,
): WithdrawalStartInput {
  return pending ? { ...pending, password: entered.password } : { ...entered };
}
