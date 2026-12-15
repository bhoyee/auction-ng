import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { reportError } from '../error-reporting';
import { ledgerHttpError } from '../ledger/ledger-errors';
import { NOT_ALLOWED } from './not-allowed';
import {
  PURCHASE_UNLOCK_REQUIRED,
  STAFF_CONFIRM_REQUIRED,
  STAFF_TWO_STEP_SETUP,
  storageErrorCodeSchema,
  withdrawalConflictCode,
  withdrawalConflictMessages,
} from '@auction-ng/shared';

/** Never lets reporting change or break the safe error response. */
function reportUnexpected(error: unknown, host: ArgumentsHost) {
  let request: Partial<IncomingMessage> | undefined;
  try {
    request = host.switchToHttp().getRequest<IncomingMessage>();
  } catch {
    // Report without the route rather than not at all.
  }
  reportError(error, { method: request?.method, url: request?.url });
}

/** 403 answers that tell the page to ask for something first. */
const askFirst: unknown[] = [
  PURCHASE_UNLOCK_REQUIRED,
  STAFF_CONFIRM_REQUIRED,
  STAFF_TWO_STEP_SETUP,
];

@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const ledger = ledgerHttpError(error);
    const parserStatus =
      error &&
      typeof error === 'object' &&
      'type' in error &&
      'status' in error &&
      ((error.type === 'entity.too.large' && error.status === 413) ||
        (error.type === 'entity.parse.failed' && error.status === 400))
        ? error.status
        : undefined;
    const status =
      parserStatus ??
      ledger?.status ??
      (error instanceof HttpException ? error.getStatus() : 500);
    const messages: Record<number, string> = {
      400: 'Check the request fields and try again.',
      401: 'Code or session is invalid or expired. Sign in again.',
      403: 'Your account or website does not have permission.',
      404: 'This endpoint is not available.',
      409: 'This item changed or the request conflicts. Reload it before trying again.',
      413: 'Request is too large.',
      429: 'Too many attempts. Try again later.',
      503: 'This service is unavailable. Please try again later.',
    };
    // Unexpected failures go to error reporting; refusals and planned
    // "unavailable" answers (503) are normal and are not reported.
    if (status >= 500 && status !== 503) reportUnexpected(error, host);
    const response = host.switchToHttp().getResponse<ServerResponse>();
    const detail =
      error instanceof HttpException ? error.getResponse() : undefined;
    const factorCode =
      status === 422 &&
      detail &&
      typeof detail === 'object' &&
      'code' in detail &&
      (detail.code === 'TWO_FACTOR_REQUIRED' ||
        detail.code === 'TWO_FACTOR_INVALID')
        ? detail.code
        : undefined;
    // Bids and Buy Now ask the buyer to confirm it's them first, and the staff
    // access policy asks staff.
    const unlock =
      status === 403 &&
      detail &&
      typeof detail === 'object' &&
      'code' in detail &&
      askFirst.includes(detail.code) &&
      'message' in detail &&
      typeof detail.message === 'string'
        ? { code: detail.code, message: detail.message }
        : undefined;
    // Refusals written for the reader with notAllowed() say what to do next.
    const notAllowed =
      status === 403 &&
      detail &&
      typeof detail === 'object' &&
      'code' in detail &&
      detail.code === NOT_ALLOWED &&
      'message' in detail &&
      typeof detail.message === 'string'
        ? detail.message.slice(0, 300)
        : undefined;
    // Lot setup forms show this message next to the named field.
    const fieldError =
      (status === 400 || status === 409) &&
      detail &&
      typeof detail === 'object' &&
      'code' in detail &&
      detail.code === 'FIELD_ERROR' &&
      'field' in detail &&
      typeof detail.field === 'string' &&
      /^[a-zA-Z][a-zA-Z0-9.]{0,60}$/.test(detail.field) &&
      'message' in detail &&
      typeof detail.message === 'string'
        ? {
            code: 'FIELD_ERROR',
            field: detail.field,
            message: detail.message.slice(0, 300),
          }
        : undefined;
    // Withdrawal conflicts with fixed buyer messages (owner, 2026-12-03).
    const withdrawalConflict =
      status === 409 && detail && typeof detail === 'object' && 'code' in detail
        ? withdrawalConflictCode(detail.code)
        : undefined;
    const storageCode =
      status === 409 && detail && typeof detail === 'object' && 'code' in detail
        ? storageErrorCodeSchema.safeParse(detail.code).data
        : undefined;
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.setHeader('Cache-Control', 'no-store');
    if (status === 429) response.setHeader('Retry-After', '900');
    // Never serialize Prisma errors or request bodies; they may contain PII/tokens.
    response.end(
      JSON.stringify({
        statusCode: status,
        message:
          (factorCode === 'TWO_FACTOR_REQUIRED'
            ? 'Enter your authenticator or recovery code.'
            : factorCode === 'TWO_FACTOR_INVALID'
              ? 'Check your authenticator or unused recovery code.'
              : undefined) ??
          unlock?.message ??
          notAllowed ??
          (withdrawalConflict
            ? withdrawalConflictMessages[withdrawalConflict]
            : undefined) ??
          fieldError?.message ??
          ledger?.message ??
          messages[status] ??
          'The request could not be completed.',
        ...(factorCode
          ? { code: factorCode }
          : unlock
            ? { code: unlock.code }
            : withdrawalConflict
              ? { code: withdrawalConflict }
              : fieldError
                ? { code: fieldError.code, field: fieldError.field }
                : storageCode
                  ? { code: storageCode }
                  : ledger
                    ? { code: ledger.code }
                    : {}),
      }),
    );
  }
}
