import { ApiError } from '@auction-ng/api-client/auth';

export function reportExpiry(failure: unknown) {
  if (failure instanceof ApiError && failure.status === 401)
    window.dispatchEvent(new Event('giddydeal:staff-unauthorized'));
  // An answer this page couldn't read may mean a newer deploy (2026-12-02).
  if (!(failure instanceof ApiError))
    window.dispatchEvent(new Event('giddydeal:staff-version-check'));
}
/** Messages for a form: next to a field when the server named one. */
export function fieldErrors(failure: unknown): Record<string, string> {
  reportExpiry(failure);
  if (failure instanceof ApiError) {
    if (failure.code === 'FIELD_ERROR' && failure.field && failure.detail)
      return { [failure.field]: failure.detail };
    if (failure.status === 403)
      return { form: 'Your role can’t do this. Ask an admin.' };
    if (failure.status === 429)
      return { form: 'Too many changes at once. Wait a moment and try again.' };
    // The server answered with a reason staff can act on (2026-12-03).
    if (failure.detail && failure.status < 500) return { form: failure.detail };
    if (failure.status === 401)
      return { form: 'Your session ended. Sign in again, then retry.' };
    if (failure.status === 409)
      return {
        form: 'This changed since you opened it. Reload the page, check it again, then retry.',
      };
    if (failure.status < 500)
      return {
        form: 'This couldn’t be saved. Check the details, then try again.',
      };
  }
  // No answer, or a server failure: the outcome is unknown, so the same
  // request (and key) is retried.
  return {
    form: 'This couldn’t be confirmed. Check your connection and try again; nothing is saved twice.',
  };
}
