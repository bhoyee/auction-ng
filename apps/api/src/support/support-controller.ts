import { clientIp } from '../security/client-ip';
import { Capabilities } from '../auth/auth-guard';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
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
  supportActionSchema,
  supportAvailabilitySchema,
  supportConversationSchema,
  supportCreateSchema,
  supportListInputSchema,
  supportMessageInputSchema,
  supportMessagePageSchema,
  supportMessagesInputSchema,
  supportPageSchema,
  supportPresenceSchema,
  supportSeenInputSchema,
  supportSeenResultSchema,
  supportLiveAccessSchema,
  supportStaffCreateSchema,
  bidCancellationRequestSchema,
  bidCancellationStateSchema,
  supportCardsSchema,
  supportAssistantGreetingSchema,
  supportHomeSchema,
  supportUnreadSchema,
  supportChatStatusSchema,
  supportRatingInputSchema,
  supportMessageEditSchema,
  supportMessageSchema,
} from '@auction-ng/shared';
import { AuthService } from '../auth/auth-service';
import { Roles, type AuthRequest } from '../auth/auth-guard';
import { SupportService } from './support-service';
import { SupportComposerService } from './support-composer-service';
const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;
const parse = <T>(value: z.ZodType<T>, input: unknown) => {
  const result = value.safeParse(input);
  if (!result.success)
    throw new BadRequestException('Check the conversation fields.');
  return result.data;
};
@Controller('support')
@ApiTags('Customer support')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles('buyer', 'admin', 'support')
@Capabilities('support.manage', true)
export class SupportController {
  constructor(
    @Inject(SupportService) private readonly service: SupportService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SupportComposerService)
    private readonly composer: SupportComposerService,
  ) {}
  private async owner(req: AuthRequest, write = false) {
    if (!req.identity) throw new UnauthorizedException();
    await this.auth.supportRate(req.identity.user.id, clientIp(req), write);
    return req.identity;
  }
  @Get('lots/:id/bid-cancellation')
  @Roles('buyer')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Read your accepted commitment and human-review conversation; never changes a bid.',
  })
  @ApiOkResponse({ schema: schema(bidCancellationStateSchema) })
  async bidCancellation(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.service.bidCancellation(
      await this.owner(req),
      parse(z.uuid(), id),
    );
  }
  @Post('lots/:id/bid-cancellation')
  @HttpCode(200)
  @Roles('buyer')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Ask a human to review an owned live bid; leaves bids and reserved funds active.',
  })
  @ApiBody({ schema: schema(bidCancellationRequestSchema) })
  @ApiOkResponse({ schema: schema(bidCancellationStateSchema) })
  async requestBidCancellation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.requestBidCancellation(
      await this.owner(req, true),
      parse(z.uuid(), id),
      parse(bidCancellationRequestSchema, body),
    );
  }
  @Get('availability')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Whether an active support agent is accepting conversations; no fabricated online claim.',
  })
  @ApiOkResponse({ schema: schema(supportAvailabilitySchema) })
  async availability(@Query() query: unknown, @Req() req: AuthRequest) {
    parse(z.object({}).strict(), query);
    await this.owner(req);
    return this.service.availability();
  }
  @Post('presence')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'support')
  @Capabilities('support.manage')
  @ApiOperation({
    summary: 'Heartbeat your own support availability for sixty seconds.',
  })
  @ApiBody({ schema: schema(supportPresenceSchema) })
  @ApiOkResponse({ schema: schema(supportAvailabilitySchema) })
  async presence(@Body() body: unknown, @Req() req: AuthRequest) {
    const value = parse(supportPresenceSchema, body);
    return this.service.presence(await this.owner(req, true), value.accepting);
  }
  @Get('conversations')
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['all', 'open', 'in_progress', 'resolved'],
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, maximum: 50 })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Cursor-paginated owned buyer conversations or authorised staff inbox.',
  })
  @ApiOkResponse({ schema: schema(supportPageSchema) })
  async list(@Query() query: unknown, @Req() req: AuthRequest) {
    return this.service.list(
      await this.owner(req),
      parse(supportListInputSchema, query),
    );
  }
  @Post('conversations')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('buyer')
  @ApiOperation({
    summary: 'Create one buyer conversation with an immutable retry key.',
  })
  @ApiBody({ schema: schema(supportCreateSchema) })
  @ApiOkResponse({ schema: schema(supportConversationSchema) })
  async create(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.create(
      await this.owner(req, true),
      parse(supportCreateSchema, body),
    );
  }
  @Post('staff/conversations')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'support')
  @Capabilities('support.manage')
  @ApiOperation({
    summary:
      'Open a conversation on behalf of an active buyer; public replies notify that buyer.',
  })
  @ApiBody({ schema: schema(supportStaffCreateSchema) })
  @ApiOkResponse({ schema: schema(supportConversationSchema) })
  async staffCreate(@Body() body: unknown, @Req() req: AuthRequest) {
    return this.service.create(
      await this.owner(req, true),
      parse(supportStaffCreateSchema, body),
    );
  }
  @Get('conversations/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Read an authorised conversation; never another buyer’s conversation.',
  })
  @ApiOkResponse({ schema: schema(supportConversationSchema) })
  async get(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
  ) {
    parse(z.object({}).strict(), query);
    return this.service.get(await this.owner(req), parse(z.uuid(), id));
  }
  @Get('conversations/:id/messages')
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({
    name: 'after',
    required: false,
    type: Number,
    description:
      'Catch-up after a reconnect: only messages with a higher sequence, oldest first. Ask again while a full page comes back.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, maximum: 50 })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Newest message page, displayed chronologically; older cursor pages, or newer messages with after=. Buyer reads exclude private notes and their files. Includes both sides’ seen markers.',
  })
  @ApiOkResponse({ schema: schema(supportMessagePageSchema) })
  async messages(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
  ) {
    const value = parse(supportMessagesInputSchema, query);
    return this.service.messages(
      await this.owner(req),
      parse(z.uuid(), id),
      value.limit,
      value.cursor,
      value.after,
    );
  }
  @Post('conversations/:id/seen')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Mark messages up to this sequence as seen by your side (buyer or staff). Only moves forward; the other side is told live.',
  })
  @ApiBody({ schema: schema(supportSeenInputSchema) })
  @ApiOkResponse({ schema: schema(supportSeenResultSchema) })
  async seen(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    const value = parse(supportSeenInputSchema, body);
    // A read-rate call: it fires as messages scroll into view.
    return supportSeenResultSchema.parse(
      await this.service.seen(
        await this.owner(req),
        parse(z.uuid(), id),
        value.sequence,
      ),
    );
  }
  @Post('conversations/:id/live-access')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Realtime server only, with the caller’s own session: may this person show typing in this conversation? Never another buyer’s conversation.',
  })
  @ApiBody({ schema: { type: 'object', additionalProperties: false } })
  @ApiOkResponse({ schema: schema(supportLiveAccessSchema) })
  async liveAccess(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    parse(z.object({}).strict(), body ?? {});
    return supportLiveAccessSchema.parse(
      await this.service.liveAccess(await this.owner(req), parse(z.uuid(), id)),
    );
  }
  @Post('conversations/:id/messages')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Save an idempotent text/image reply or staff-only private note; guided FAQ replies stop after human handoff.',
  })
  @ApiBody({ schema: schema(supportMessageInputSchema) })
  @ApiOkResponse({ schema: schema(supportConversationSchema) })
  async send(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.send(
      await this.owner(req, true),
      parse(z.uuid(), id),
      parse(supportMessageInputSchema, body),
    );
  }
  @Post('conversations/:id/actions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Request human handoff, claim/release a staff conversation, resolve or reopen with version checks and idempotency.',
  })
  @ApiBody({ schema: schema(supportActionSchema) })
  @ApiOkResponse({ schema: schema(supportConversationSchema) })
  async action(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.action(
      await this.owner(req, true),
      parse(z.uuid(), id),
      parse(supportActionSchema, body),
    );
  }
  @Get('conversations/:id/cards')
  @ApiQuery({
    name: 'refs',
    required: true,
    type: String,
    description:
      'Up to five links from the messages, e.g. lot:LOT-2XXGQGJX,invoice:<id>,wallet:me.',
  })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Link cards for this conversation, built for its buyer now: lot price, end time and their position; their own invoice; their wallet. Anything else is "missing".',
  })
  @ApiOkResponse({ schema: schema(supportCardsSchema) })
  async cards(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.composer.cards(
      await this.owner(req),
      parse(z.uuid(), id),
      query,
    );
  }
  @Get('assistant/greeting')
  @Roles('buyer')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'The assistant’s first message and topic buttons, shown before you start a chat, and when a person will reply outside support hours.',
  })
  @ApiOkResponse({ schema: schema(supportAssistantGreetingSchema) })
  async greeting(@Req() req: AuthRequest) {
    return this.service.assistantGreeting(await this.owner(req));
  }
  @Get('home')
  @Roles('buyer')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Your Help home: your latest conversations with the last message and unread replies, the typical reply time and when a person will reply outside support hours.',
  })
  @ApiOkResponse({ schema: schema(supportHomeSchema) })
  async home(@Req() req: AuthRequest) {
    return this.service.home(await this.owner(req));
  }
  @Get('unread')
  @Roles('buyer')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'How many support replies you haven’t read yet, across your conversations. Shown as a red count on Help.',
  })
  @ApiOkResponse({ schema: schema(supportUnreadSchema) })
  async unread(@Req() req: AuthRequest) {
    return this.service.unread(await this.owner(req));
  }
  @Get('conversations/:id/status')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Ticket number, place in line and rough wait while waiting for a person, the support-hours note, and whether you can rate it.',
  })
  @ApiOkResponse({ schema: schema(supportChatStatusSchema) })
  async status(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.service.chatStatus(await this.owner(req), parse(z.uuid(), id));
  }
  @Post('conversations/:id/rating')
  @Roles('buyer')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Rate your solved conversation 1–5 stars with an optional comment. Once only; a retry with the same stars returns the same result.',
  })
  @ApiBody({ schema: schema(supportRatingInputSchema) })
  @ApiOkResponse({ schema: schema(supportChatStatusSchema) })
  async rate(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.rate(
      await this.owner(req, true),
      parse(z.uuid(), id),
      body,
    );
  }
  @Patch('messages/:id')
  @Roles('admin', 'support')
  @Capabilities('support.manage')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Change ({text}) or delete ({delete: true}) your own staff message within 5 minutes of sending. Repeats are harmless; every change is audited.',
  })
  @ApiBody({ schema: schema(supportMessageEditSchema) })
  @ApiOkResponse({ schema: schema(supportMessageSchema) })
  async edit(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.service.edit(
      await this.owner(req, true),
      parse(z.uuid(), id),
      parse(supportMessageEditSchema, body),
    );
  }
  @Get('attachments/:id')
  @ApiQuery({ name: 'size', required: false, enum: ['full', 'thumb'] })
  @ApiOkResponse({
    description:
      'Authorised private file, no-store: a WebP image (shown) or a PDF (always downloaded).',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiOperation({
    summary:
      'Download an authorised private attachment: a re-encoded WebP image (size=thumb for the chat preview) or a checked PDF. Bearer session required.',
  })
  async attachment(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
    @Res() res: ServerResponse,
  ) {
    const { size } = parse(
      z.object({ size: z.enum(['full', 'thumb']).default('full') }).strict(),
      query,
    );
    const file = await this.service.attachment(
      await this.owner(req),
      parse(z.uuid(), id),
      size,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (file.mime === 'application/pdf') {
      // Always a download, never opened in the browser.
      const safe =
        (file.name ?? 'support-file.pdf')
          .replace(/[^\w.\- ]+/g, '_')
          .replace(/\.pdf$/i, '')
          .slice(0, 100) + '.pdf';
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent((file.name ?? 'support-file.pdf').slice(0, 120)).replace(/'/g, '%27')}`,
      );
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    } else
      res.setHeader(
        'Content-Disposition',
        'inline; filename="support-image.webp"',
      );
    res.end(file.bytes);
  }
}
