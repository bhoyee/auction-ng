import {
  Body,
  Controller,
  Get,
  Headers,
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
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  groupCampaignPageSchema,
  groupCampaignSchema,
  groupCancelSchema,
  groupCountInputSchema,
  groupCountSchema,
  groupDecisionSchema,
  groupDraftSchema,
  groupLotOptionsSchema,
  groupMembersPageSchema,
  groupPreviewInputSchema,
  groupPreviewSchema,
  groupRecipientsPageSchema,
  groupSubmitSchema,
  savedGroupListSchema,
  groupSettingsSchema,
  groupSettingsSaveSchema,
  savedGroupSaveSchema,
} from '@auction-ng/shared';
import { Capabilities, Public, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { EmailGroupService } from './email-group-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

// Email a group of buyers (owner brief, 2026-12-01).
@ApiTags('Group emails (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/email-groups')
export class EmailGroupController {
  constructor(
    @Inject(EmailGroupService) private readonly groups: EmailGroupService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(request: AuthRequest, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.limitCatalogueRequests(
      request.identity.user.id,
      clientIp(request),
    );
    return request.identity;
  }

  @Post('count')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({
    summary:
      'How many buyers the filters pick and how many will get the email, with who is left out and why.',
  })
  @ApiBody({ schema: schema(groupCountInputSchema) })
  @ApiOkResponse({ schema: schema(groupCountSchema) })
  async count(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.count(await this.who(r, s), body);
  }

  @Post('members')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'The buyers who will get it, 50 at a time.' })
  @ApiOkResponse({ schema: schema(groupMembersPageSchema) })
  async members(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.members(await this.who(r, s), body);
  }

  @Get('lots')
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Live or scheduled lots to show as cards.' })
  @ApiOkResponse({ schema: schema(groupLotOptionsSchema) })
  async lots(
    @Query() query: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.lotOptions(await this.who(r, s), query);
  }

  @Post('preview')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'The email exactly as buyers will see it.' })
  @ApiBody({ schema: schema(groupPreviewInputSchema) })
  @ApiOkResponse({ schema: schema(groupPreviewSchema) })
  async preview(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.preview(await this.who(r, s), body);
  }

  @Post('test')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Send a test to yourself (20 an hour).' })
  @ApiBody({ schema: schema(groupPreviewInputSchema) })
  async test(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.test(await this.who(r, s), body);
  }

  @Get('settings')
  @Capabilities('buyers.email_group')
  @ApiOperation({
    summary: 'When a group email needs another admin’s approval.',
  })
  @ApiOkResponse({ schema: schema(groupSettingsSchema) })
  async settings(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.settings(await this.who(r, s));
  }

  @Post('settings')
  @HttpCode(200)
  @Capabilities('buyers.email_approve')
  @ApiOperation({
    summary:
      'Change the approval limit (admins who approve group emails; audited).',
  })
  @ApiBody({ schema: schema(groupSettingsSaveSchema) })
  async saveSettings(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.saveSettings(await this.who(r, s), body);
  }

  @Get('saved')
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Saved groups staff made.' })
  @ApiOkResponse({ schema: schema(savedGroupListSchema) })
  async saved(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.savedGroups(await this.who(r, s));
  }

  @Post('saved')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Save the current filters as a named group.' })
  @ApiBody({ schema: schema(savedGroupSaveSchema) })
  async saveGroup(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.saveGroup(await this.who(r, s), body);
  }

  @Post('saved/:id/remove')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Remove a saved group.' })
  async removeGroup(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.removeGroup(await this.who(r, s), id);
  }

  @Get('campaigns')
  @Capabilities('buyers.email_group')
  @ApiOperation({
    summary:
      'Recent group emails with sent, delivered, opened and clicked (opens are estimates).',
  })
  @ApiOkResponse({ schema: schema(groupCampaignPageSchema) })
  async list(
    @Query() query: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.list(await this.who(r, s), query);
  }

  @Post('campaigns')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({
    summary: 'Save a draft (create or change, revision-checked).',
  })
  @ApiBody({ schema: schema(groupDraftSchema) })
  async save(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.saveDraft(await this.who(r, s), body);
  }

  @Post('campaigns/submit')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({
    summary:
      'Send now or schedule (Lagos time, not 9pm–7am). Groups over the approval limit wait for another admin.',
  })
  @ApiBody({ schema: schema(groupSubmitSchema) })
  async submit(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.submit(await this.who(r, s), body);
  }

  @Post('campaigns/decide')
  @HttpCode(200)
  @Capabilities('buyers.email_approve')
  @ApiOperation({
    summary: 'Approve or reject a group email (not your own), with a note.',
  })
  @ApiBody({ schema: schema(groupDecisionSchema) })
  async decide(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.decide(await this.who(r, s), body);
  }

  @Post('campaigns/cancel')
  @HttpCode(200)
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Cancel a group email before it starts sending.' })
  @ApiBody({ schema: schema(groupCancelSchema) })
  async cancel(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.cancel(await this.who(r, s), body);
  }

  @Get('campaigns/:id')
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'One group email with its report.' })
  @ApiOkResponse({ schema: schema(groupCampaignSchema) })
  async detail(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.detail(await this.who(r, s), id);
  }

  @Get('campaigns/:id/recipients')
  @Capabilities('buyers.email_group')
  @ApiOperation({ summary: 'Who it went to, with each email’s status.' })
  @ApiOkResponse({ schema: schema(groupRecipientsPageSchema) })
  async recipients(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.groups.recipients(await this.who(r, s), id, query);
  }
}

// The worker starts due group emails and queues their next batch.
@Controller('internal/email-groups')
@ApiTags('Private group email sending')
export class EmailGroupRunController {
  constructor(
    @Inject(EmailGroupService) private readonly groups: EmailGroupService,
  ) {}
  @Post('run')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker run: start due group emails and queue the next batch; requires the maintenance bearer token.',
  })
  async run(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.groups.run();
  }
}
