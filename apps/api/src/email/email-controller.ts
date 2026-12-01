import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  emailUnsubscribeInputSchema,
  emailUnsubscribeResultSchema,
} from '@auction-ng/shared';
import { Public, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { LedgerService } from '../ledger/ledger-service';
import { clientIp } from '../security/client-ip';
import {
  applyBrevoEvents,
  brevoWebhookBodySchema,
  EmailSender,
  unsubscribe,
} from './email-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0' }) as SchemaObject;

function sameSecret(expected: string, actual: string) {
  const a = Buffer.from(expected),
    b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Email service endpoints (2026-12-01).
@ApiTags('Email')
@Controller()
export class EmailController {
  constructor(
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(EmailSender) private readonly sender: EmailSender,
  ) {}

  @Post('webhooks/brevo/email')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Brevo transactional email events (delivered, opened, clicked, bounced, spam, unsubscribed). Requires the webhook token as a Bearer token or Basic password.',
  })
  async brevo(
    @Headers('authorization') authorization: unknown,
    @Body() body: unknown,
  ) {
    const secret = process.env.BREVO_WEBHOOK_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    let supplied = '';
    if (authorization.startsWith('Bearer ')) supplied = authorization.slice(7);
    else if (authorization.startsWith('Basic ')) {
      const decoded = Buffer.from(authorization.slice(6), 'base64').toString(
        'utf8',
      );
      supplied = decoded.slice(decoded.indexOf(':') + 1);
    }
    if (!sameSecret(secret, supplied)) throw new UnauthorizedException();
    const parsed = brevoWebhookBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException();
    return applyBrevoEvents(this.ledger.db, parsed.data);
  }

  @Post('email/unsubscribe')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Turn off news and offers from an email unsubscribe link, without signing in. Service emails about orders still go.',
  })
  @ApiBody({ schema: schema(emailUnsubscribeInputSchema) })
  @ApiOkResponse({ schema: schema(emailUnsubscribeResultSchema) })
  async unsubscribe(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    await this.auth.limitUnsubscribe(clientIp(request));
    const parsed = emailUnsubscribeInputSchema.safeParse(body);
    if (
      !parsed.success ||
      !(await unsubscribe(this.ledger.db, parsed.data.token))
    )
      throw new BadRequestException(
        'This unsubscribe link is not valid. Sign in and change your email choices in your account settings.',
      );
    return emailUnsubscribeResultSchema.parse({ newsAndOffers: false });
  }

  @Post('internal/email/send')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private email worker run: sends queued emails within the rate limit; requires the maintenance bearer token.',
  })
  async send(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (
      !secret ||
      secret.length < 32 ||
      typeof authorization !== 'string' ||
      !sameSecret('Bearer ' + secret, authorization)
    )
      throw new UnauthorizedException();
    return this.sender.run();
  }
}
