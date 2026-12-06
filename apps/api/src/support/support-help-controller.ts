import {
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
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  helpArticleCreateSchema,
  helpArticlePageSchema,
  helpArticleSchema,
  helpArticleStaffPageSchema,
  helpArticleStaffSchema,
  helpArticleUpdateSchema,
  helpTopicKeys,
  staffRoles,
  supportAssistantFlowKeys,
  supportAssistantPageSchema,
  supportAssistantUpdateSchema,
} from '@auction-ng/shared';
import {
  Capabilities,
  Public,
  Roles,
  type AuthRequest,
} from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { HelpArticleService } from './help-article-service';
import { SupportAssistantService } from './support-assistant-service';

const schema = (value: z.ZodType, io: 'input' | 'output' = 'output') =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io }) as SchemaObject;

// Help articles for buyers (support part 3a, 2026-12-06): published only,
// no sign-in, cached for a minute.
@ApiTags('Help')
@Controller('help')
export class HelpController {
  constructor(
    @Inject(HelpArticleService) private readonly articles: HelpArticleService,
  ) {}
  @Get('articles')
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'topic', required: false, enum: helpTopicKeys })
  @ApiQuery({ name: 'limit', required: false, type: Number, maximum: 50 })
  @ApiOperation({
    summary:
      'Published help articles, by topic, or the best matches for some words; with every topic and how many articles it has.',
  })
  @ApiOkResponse({ schema: schema(helpArticlePageSchema) })
  list(@Query() query: unknown) {
    return this.articles.publicList(query);
  }
  @Get('articles/:slug')
  @Public()
  @Header('Cache-Control', 'public, max-age=60')
  @ApiParam({ name: 'slug', example: 'how-to-bid' })
  @ApiOperation({ summary: 'One published help article.' })
  @ApiOkResponse({ schema: schema(helpArticleSchema) })
  get(@Param('slug') slug: string) {
    return this.articles.publicGet(slug);
  }
}

// Staff: Support › Help articles and Support › Assistant. Everyone in
// support reads them; team leads change them (audited).
@ApiTags('Support tickets (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles(...staffRoles)
@Capabilities('support.manage')
@Controller('admin/support')
export class SupportHelpAdminController {
  constructor(
    @Inject(HelpArticleService) private readonly articles: HelpArticleService,
    @Inject(SupportAssistantService)
    private readonly assistant: SupportAssistantService,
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

  @Get('help-articles')
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'topic', required: false, enum: helpTopicKeys })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['all', 'published', 'draft', 'archived'],
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, maximum: 50 })
  @ApiOperation({
    summary: 'Every help article, drafts included, by title, a page at a time.',
  })
  @ApiOkResponse({ schema: schema(helpArticleStaffPageSchema) })
  async listArticles(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.articles.staffList(await this.who(request, response), query);
  }
  @Post('help-articles')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Write a help article (team lead). Audited. Sending the same address, title and topic again returns the saved one.',
  })
  @ApiBody({ schema: schema(helpArticleCreateSchema, 'input') })
  @ApiOkResponse({ schema: schema(helpArticleStaffSchema) })
  async createArticle(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.articles.create(await this.who(request, response, true), body);
  }
  @Patch('help-articles/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'Change, publish or archive a help article (team lead). Needs the version you saw. Audited.',
  })
  @ApiBody({ schema: schema(helpArticleUpdateSchema, 'input') })
  @ApiOkResponse({ schema: schema(helpArticleStaffSchema) })
  async updateArticle(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.articles.update(
      await this.who(request, response, true),
      id,
      body,
    );
  }

  @Get('assistant')
  @ApiOperation({
    summary:
      'Each assistant flow: on or off, the words buyers see (and the defaults), and the last 30 days: started, solved by the assistant, handed to a person.',
  })
  @ApiOkResponse({ schema: schema(supportAssistantPageSchema) })
  async assistantSettings(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.assistant.settings(await this.who(request, response));
  }
  @Patch('assistant/:key')
  @ApiParam({ name: 'key', enum: supportAssistantFlowKeys })
  @ApiOperation({
    summary:
      'Turn a flow on or off, or change its words (team lead). An empty text goes back to the default. Needs the version you saw. Audited.',
  })
  @ApiBody({ schema: schema(supportAssistantUpdateSchema, 'input') })
  @ApiOkResponse({ schema: schema(supportAssistantPageSchema) })
  async updateAssistant(
    @Param('key') key: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.assistant.update(
      await this.who(request, response, true),
      key,
      body,
    );
  }
}
