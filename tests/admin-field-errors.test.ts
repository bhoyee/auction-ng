import { expect, it, vi } from 'vitest';
import { ApiError } from '../packages/api-client/src/auth';

vi.stubGlobal('window', { dispatchEvent: () => true });
const { fieldErrors } = await import('../apps/admin/app/batches/field-errors');

// A definite server answer must never read as a connection problem
// (owner, 2026-12-03: approving a held withdrawal said "check your connection").
it.each([
  [
    new ApiError(
      409,
      'WITHDRAWAL_ACCOUNT_HELD',
      undefined,
      'Release the hold first.',
    ),
    'Release the hold first.',
  ],
  [new ApiError(409), 'Reload the page'],
  [new ApiError(404), 'Check the details'],
  [new ApiError(401), 'Sign in again'],
  [new ApiError(403), 'Ask an admin'],
  [new ApiError(429), 'Wait a moment'],
  [new ApiError(503), 'couldn’t be confirmed'],
  [new TypeError('fetch failed'), 'couldn’t be confirmed'],
])('%s', (failure, text) => {
  expect(fieldErrors(failure).form).toContain(text);
});
it('still puts a named field error next to its field', () => {
  expect(
    fieldErrors(new ApiError(400, 'FIELD_ERROR', 'title', 'Add a title.')),
  ).toEqual({ title: 'Add a title.' });
});
