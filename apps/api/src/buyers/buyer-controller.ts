import {
  BadRequestException,
  Body,
  Controller,
  Patch,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  buyerBidPageSchema,
  buyerPreBidPageSchema,
  buyerNotificationPageSchema,
  buyerNotificationSummarySchema,
  buyerSavingsSchema,
  buyerNotificationReadInputSchema,
  buyerNotificationReadResultSchema,
  buyerInvoiceDetailSchema,
  buyerInvoicePageSchema,
  pageQuerySchema,
  watchInputSchema,
  watchCountSchema,
  buyerRemindersSchema,
  buyerEmailPreferencesSchema,
  watchPageSchema,
  watchStatusInputSchema,
  watchStatusSchema,
  lotBidHistorySchema,
  watchActivityQuerySchema,
  watchActivityPageSchema,
  bidStatusInputSchema,
  bidStatusSchema,
} from '@auction-ng/shared';
import { Public, Roles, type AuthRequest } from '../auth/auth-guard';
import { BuyerService } from './buyer-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0' }) as SchemaObject;
function parse<T>(value: z.ZodType<T>, input: unknown) {
  const parsed = value.safeParse(input);
  if (!parsed.success)
    throw new BadRequestException('Check the request fields.');
  return parsed.data;
}
function owner(request: AuthRequest, response: ServerResponse) {
  response.setHeader('Cache-Control', 'no-store');
  if (!request.identity) throw new UnauthorizedException();
  return request.identity.user.id;
}
@ApiTags('Buyer account')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles('buyer')
@Controller('buyers')
export class BuyerController {
  constructor(@Inject(BuyerService) private readonly buyers: BuyerService) {}
  @Get('prebids')
  @ApiOperation({
    summary:
      'Owned incoming or cancelled pre-bids, with launch time and current reservation.',
  })
  @ApiQuery({ name: 'view', enum: ['incoming', 'cancelled'], required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerPreBidPageSchema) })
  preBids(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = parse(
      pageQuerySchema.extend({
        view: z.enum(['incoming', 'cancelled']).default('incoming'),
      }),
      query,
    );
    return this.buyers.preBids(
      owner(request, response),
      input.limit,
      input.cursor,
      input.view,
    );
  }
  @Get('notifications/summary')
  @ApiOperation({
    summary:
      'Unread result notices and paid orders awaiting pickup, for the signed-in buyer only.',
  })
  @ApiOkResponse({ schema: schema(buyerNotificationSummarySchema) })
  notificationSummary(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    parse(z.object({}).strict(), query);
    return this.buyers.notificationSummary(owner(request, response));
  }
  @Get('savings')
  @ApiOperation({
    summary:
      'Estimated savings on your paid items: retail estimate minus the item price paid, never below zero per item. Signed-in buyer only.',
  })
  @ApiOkResponse({ schema: schema(buyerSavingsSchema) })
  savings(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    parse(z.object({}).strict(), query);
    return this.buyers.savings(owner(request, response));
  }
  @Post('notifications/read')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Mark up to fifty owned result notices as read; repeated requests are harmless.',
  })
  @ApiBody({ schema: schema(buyerNotificationReadInputSchema) })
  @ApiOkResponse({ schema: schema(buyerNotificationReadResultSchema) })
  readNotifications(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const input = parse(buyerNotificationReadInputSchema, body);
    return this.buyers.readNotifications(owner(request, response), input.ids);
  }
  @Get('notifications')
  @ApiOperation({
    summary:
      'Your auction-result notices, without encrypted delivery payloads or other buyers’ data.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerNotificationPageSchema) })
  notifications(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(pageQuerySchema, query);
    return this.buyers.notifications(userId, page.limit, page.cursor);
  }
  @Get('notifications/messages')
  @ApiOperation({
    summary:
      'Unread staff bidder messages owned by this buyer, for foreground alerts; no delivery payloads.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerNotificationPageSchema) })
  bidderMessages(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const page = parse(pageQuerySchema, query);
    return this.buyers.notifications(
      owner(request, response),
      page.limit,
      page.cursor,
      true,
    );
  }
  @Get('lots/:id/bid-history')
  @ApiOperation({
    summary:
      'Recorded public price changes with lot-scoped aliases. Never private limits or current live prices.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(lotBidHistorySchema) })
  async history(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    owner(request, response);
    const page = parse(pageQuerySchema, query);
    return lotBidHistorySchema.parse(
      await this.buyers.lotHistory(
        parse(z.uuid(), id),
        page.limit,
        page.cursor,
      ),
    );
  }
  @Get('lots/:id/my-bids')
  @ApiOperation({
    summary:
      'Your own bid requests for one lot; never another buyer’s requests or limits.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerBidPageSchema) })
  lotBids(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(pageQuerySchema, query);
    return this.buyers.bids(
      userId,
      page.limit,
      page.cursor,
      parse(z.uuid(), id),
    );
  }
  @Post('watchlist/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Read your saved state for up to 50 displayed lots in one query.',
  })
  @ApiBody({ schema: schema(watchStatusInputSchema) })
  @ApiOkResponse({ schema: schema(watchStatusSchema) })
  watched(
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.watched(
      userId,
      parse(watchStatusInputSchema, body).lotIds,
    );
  }

  @Post('bids/status')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Read your own position (bidding, won or lost) on up to 50 displayed lots in one query. Display only.',
  })
  @ApiBody({ schema: schema(bidStatusInputSchema) })
  @ApiOkResponse({ schema: schema(bidStatusSchema) })
  bidStatus(
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.bidStatus(
      userId,
      parse(bidStatusInputSchema, body).lotIds,
    );
  }
  @Get('reminders')
  @ApiOperation({
    summary:
      'Your reminder settings: ending-soon reminders for watched items you have not bid on.',
  })
  @ApiOkResponse({ schema: schema(buyerRemindersSchema) })
  reminders(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.reminders(userId);
  }
  @Patch('reminders')
  @ApiOperation({
    summary:
      'Turn ending-soon reminders (about an hour before a watched item ends) on or off.',
  })
  @ApiBody({ schema: schema(buyerRemindersSchema) })
  @ApiOkResponse({ schema: schema(buyerRemindersSchema) })
  setReminders(
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.setReminders(
      userId,
      parse(buyerRemindersSchema, body).endingSoon,
    );
  }
  @Get('email-preferences')
  @ApiOperation({
    summary:
      'Your email choices: whether you get news and offers. Emails about your own orders always go.',
  })
  @ApiOkResponse({ schema: schema(buyerEmailPreferencesSchema) })
  emailPreferences(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.emailPreferences(userId);
  }
  @Patch('email-preferences')
  @ApiOperation({ summary: 'Turn news and offers emails on or off.' })
  @ApiBody({ schema: schema(buyerEmailPreferencesSchema) })
  @ApiOkResponse({ schema: schema(buyerEmailPreferencesSchema) })
  setEmailPreferences(
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.setEmailPreferences(
      userId,
      parse(buyerEmailPreferencesSchema, body).newsAndOffers,
    );
  }
  @Get('watchlist/count')
  @ApiOperation({
    summary:
      'Count your active Watching lots, excluding Won and Lost history; uncached.',
  })
  @ApiOkResponse({ schema: schema(watchCountSchema) })
  watchCount(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.watchCount(userId);
  }
  @Get('watchlist')
  @ApiOperation({
    summary:
      'Read your own watchlist. Starting-price metadata only; no live bids.',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: '1–50',
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(watchPageSchema) })
  watches(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(pageQuerySchema, query);
    return this.buyers.watches(userId, page.limit, page.cursor);
  }
  @Get('watchlist/activity')
  @ApiOperation({
    summary:
      'Saved items only, grouped by active watching, owned wins/purchases, or closed non-wins. No private bidder data.',
  })
  @ApiQuery({
    name: 'view',
    required: false,
    enum: ['watching', 'won', 'lost'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(watchActivityPageSchema) })
  watchActivity(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(watchActivityQuerySchema, query);
    return this.buyers.watchActivity(
      userId,
      page.view,
      page.limit,
      page.cursor,
    );
  }
  @Post('watchlist/:id')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Idempotently save or remove a lot from your own watchlist.',
  })
  @ApiBody({ schema: schema(watchInputSchema) })
  @ApiOkResponse({ schema: schema(watchInputSchema) })
  watch(
    @Param('id') id: string,
    @Body() body: unknown,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.watch(
      userId,
      parse(z.uuid(), id),
      parse(watchInputSchema, body).watching,
    );
  }
  @Get('bids')
  @ApiOperation({
    summary:
      'Read your own persisted bid history. Amounts are historical, not current prices.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerBidPageSchema) })
  bids(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(pageQuerySchema, query);
    return this.buyers.bids(userId, page.limit, page.cursor);
  }
  @Get('invoices')
  @ApiOperation({ summary: 'Read your own invoices, newest first.' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerInvoicePageSchema) })
  invoices(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    const page = parse(pageQuerySchema, query);
    return this.buyers.invoices(userId, page.limit, page.cursor);
  }
  @Get('purchases')
  @ApiOperation({
    summary:
      'Your completed Buy Now purchase invoices only, including subsequent refund statuses. No deal wins or unpaid reservations.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerInvoicePageSchema) })
  purchases(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response),
      page = parse(pageQuerySchema, query);
    return this.buyers.invoices(userId, page.limit, page.cursor, 'purchases');
  }
  @Get('collections')
  @ApiOperation({
    summary:
      'Your paid pickup orders that have not been collected or cancelled. No pickup tokens in this list.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(buyerInvoicePageSchema) })
  collections(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response),
      page = parse(pageQuerySchema, query);
    return this.buyers.invoices(userId, page.limit, page.cursor, 'collections');
  }
  @Get('invoices/:id')
  @ApiOperation({
    summary:
      'Read one invoice you own. Pickup token requires a separate authenticated request.',
  })
  @ApiOkResponse({ schema: schema(buyerInvoiceDetailSchema) })
  invoice(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const userId = owner(request, response);
    parse(z.object({}).strict(), query);
    return this.buyers.invoice(userId, parse(z.uuid(), id));
  }
}

@ApiTags('Public bid history')
@Controller('lots')
export class PublicBidHistoryController {
  constructor(@Inject(BuyerService) private readonly buyers: BuyerService) {}
  @Get(':id/bid-history')
  @Public()
  @ApiOperation({
    summary:
      'Public recorded leading prices with lot-scoped aliases; no personal data or private spending limits.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiOkResponse({ schema: schema(lotBidHistorySchema) })
  async history(
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    const page = parse(pageQuerySchema, query);
    return lotBidHistorySchema.parse(
      await this.buyers.lotHistory(
        parse(z.uuid(), id),
        page.limit,
        page.cursor,
      ),
    );
  }
}
