import { ForbiddenException } from '@nestjs/common';

export const NOT_ALLOWED = 'NOT_ALLOWED';

/**
 * A 403 whose message was written for the person who sees it (what they can't
 * do and who to ask). SafeExceptionFilter shows only these messages; every
 * other 403 keeps the generic text so internal detail never leaks.
 */
export const notAllowed = (message: string) =>
  new ForbiddenException({ code: NOT_ALLOWED, message });
