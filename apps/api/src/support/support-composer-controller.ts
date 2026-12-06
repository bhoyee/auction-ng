import {
  Body,
  Controller,
  Get,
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
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  staffRoles,
  supportLinkSearchSchema,
  supportSavedReplyCreateSchema,
  supportSavedReplyPageSchema,
  supportSavedReplySchema,
  supportSavedReplySuggestSchema,
  supportSavedReplyUpdateSchema,
} from '@auction-ng/shared';
import { Capabilities, Roles, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { SupportComposerService } from './support-composer-service';

const schema = (value: z.ZodType, io: 'input' | 'output' = 'input') =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io }) as SchemaObject;

// Staff composer tools (support part 2b, 2026-12-06): saved replies and the
// "insert link" search.
@ApiTags('Support tickets (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles(...staffRoles)
@Capabilities('support.manage')
@Controller('admin/support')
export class SupportComposerController {
  constructor(
    @Inject(SupportComposerService)
    private readonly composer: SupportComposerService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(
    request: AuthRequest,
    response: ServerResponse,
    write = false,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.supportRate(
      request.identity.user.id,
      clientIp(request),
      write,
    );
    return request.identity;
  }

  @Get('saved-replies')
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({
    name: 'scope',
    required: false,
    enum: ['all', 'mine', 'shared', 'archived'],
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, maximum: 50 })
  @ApiOperation({
    summary:
      'Your own and the team’s saved replies, by title, a page at a time. Search matches title and text.',
  })
  @ApiOkResponse({ schema: schema(supportSavedReplyPageSchema, 'output') })
  async list(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.composer.listReplies(await this.who(request, response), query);
  }

  @Get('saved-replies/suggest')
  @ApiQuery({ name: 'ticket', required: true, type: String })
  @ApiOperation({
    summary:
      'Up to three saved replies for this ticket: same category first, then words from the buyer’s last message.',
  })
  @ApiOkResponse({ schema: schema(supportSavedReplySuggestSchema, 'output') })
  async suggest(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const parsed = z.object({ ticket: z.string() }).strict().safeParse(query);
    return this.composer.suggest(
      await this.who(request, response),
      parsed.success ? parsed.data.ticket : '',
    );
  }

  @Post('saved-replies')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Save a reply for yourself, or share it with the team (team lead). Audited. Sending the same title and text again returns the saved one.',
  })
  @ApiBody({ schema: schema(supportSavedReplyCreateSchema) })
  @ApiOkResponse({ schema: schema(supportSavedReplySchema, 'output') })
  async create(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.composer.createReply(
      await this.who(request, response, true),
      body,
    );
  }

  @Patch('saved-replies/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'Change or archive a saved reply: your own, or a shared one (team lead). Needs the version you saw. Audited.',
  })
  @ApiBody({ schema: schema(supportSavedReplyUpdateSchema) })
  @ApiOkResponse({ schema: schema(supportSavedReplySchema, 'output') })
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.composer.updateReply(
      await this.who(request, response, true),
      id,
      body,
    );
  }

  @Get('link-search')
  @ApiQuery({ name: 'ticket', required: true, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiOperation({
    summary:
      'Lots (this buyer’s first), this buyer’s invoices and their wallet, to insert as a link that shows a card.',
  })
  @ApiOkResponse({ schema: schema(supportLinkSearchSchema, 'output') })
  async linkSearch(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.composer.linkSearch(await this.who(request, response), query);
  }
}
