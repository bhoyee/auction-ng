import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Param,
  Put,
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
  buyerDetailSchema,
  buyerExportSchema,
  buyerListPageSchema,
  buyerMentionStaffSchema,
  buyerNoteInputSchema,
  buyerOverviewSchema,
  buyerPhoneRevealSchema,
  buyerPreferencesSchema,
  buyerSpendSchema,
  buyerEmailDraftSchema,
  buyerEmailLinkOptionsSchema,
  buyerEmailPreviewSchema,
  buyerEmailSendSchema,
  buyerEmailSentSchema,
  buyerEmailViewSchema,
  emailTemplateArchiveSchema,
  emailTemplateListSchema,
  emailTemplateSaveSchema,
  strikeReasonArchiveSchema,
  strikeReasonListSchema,
  strikeReasonSaveSchema,
  staffMutationResultSchema,
} from '@auction-ng/shared';
import { Capabilities, Public, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { BuyersAdminService } from './buyers-admin-service';
import { BuyerStatsService } from './buyer-stats';
import { BuyerDetailService } from './buyer-detail-service';
import { BuyerEmailService } from './buyer-email-service';
import { StrikeReasonService } from './strike-reason-service';
import { StaffAdminService } from '../staff-admin/staff-admin-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

// Buyers list (owner decisions 2026-12-01).
@ApiTags('Buyers (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/buyers')
export class BuyersAdminController {
  constructor(
    @Inject(BuyersAdminService) private readonly buyers: BuyersAdminService,
    @Inject(BuyerDetailService) private readonly detail: BuyerDetailService,
    @Inject(BuyerEmailService) private readonly mail: BuyerEmailService,
    @Inject(StrikeReasonService) private readonly reasons: StrikeReasonService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async identity(request: AuthRequest, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.limitCatalogueRequests(
      request.identity.user.id,
      clientIp(request),
    );
    return request.identity;
  }

  @Get()
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Buyers list: tabs with counts, search by name, full phone, full email or buyer ID, filters, sort and cursor paging (50 per page). Phone numbers are masked.',
  })
  @ApiOkResponse({ schema: schema(buyerListPageSchema) })
  async list(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.list(await this.identity(request, response), query);
  }

  @Get('overview')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Buyers cards: registered, new this month, active bidders (30 days), resellers, repeat buyers and suspended.',
  })
  @ApiOkResponse({ schema: schema(buyerOverviewSchema) })
  async overview(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.overview(await this.identity(request, response));
  }

  @Get('export')
  @Capabilities('buyers.export')
  @ApiOperation({
    summary:
      'The filtered buyers list as CSV (up to 50,000). Phone numbers and emails are included only for staff allowed to see them. Every export is logged.',
  })
  @ApiOkResponse({ schema: schema(buyerExportSchema) })
  async export(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.exportCsv(await this.identity(request, response), query);
  }

  @Get('preferences')
  @Capabilities('buyers.read')
  @ApiOperation({ summary: 'Your hidden Buyers list columns.' })
  @ApiOkResponse({ schema: schema(buyerPreferencesSchema) })
  async preferences(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.preferences(await this.identity(request, response));
  }

  @Put('preferences')
  @Capabilities('buyers.read')
  @ApiOperation({ summary: 'Save your hidden Buyers list columns.' })
  @ApiBody({ schema: schema(buyerPreferencesSchema) })
  @ApiOkResponse({ schema: schema(buyerPreferencesSchema) })
  async savePreferences(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.savePreferences(
      await this.identity(request, response),
      body,
    );
  }

  // Buyer page (2026-12-01). Fixed paths stay above ':id'.
  @Get('mention-staff')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Staff who can be @mentioned in a buyer note (they can see buyers).',
  })
  @ApiOkResponse({ schema: schema(buyerMentionStaffSchema) })
  async mentionStaff(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.mentionStaff(
      await this.identity(request, response),
      query,
    );
  }

  @Get('email-templates')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Email templates staff start from (needs buyers.email or email.templates).',
  })
  @ApiOkResponse({ schema: schema(emailTemplateListSchema) })
  async templates(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.templates(await this.identity(request, response), query);
  }

  @Get('strike-reasons')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Strike reasons for the Add strike dialog (?all=1 lists removed ones too, for Fees and rules).',
  })
  @ApiOkResponse({ schema: schema(strikeReasonListSchema) })
  async strikeReasons(
    @Query('all') all: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.reasons.list(
      await this.identity(request, response),
      all === '1',
    );
  }

  @Post('strike-reasons')
  @HttpCode(200)
  @Capabilities('fees.manage')
  @ApiOperation({ summary: 'Add or rename a strike reason (audited).' })
  @ApiBody({ schema: schema(strikeReasonSaveSchema) })
  async saveStrikeReason(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.reasons.save(await this.identity(request, response), body);
  }

  @Post('strike-reasons/remove')
  @HttpCode(200)
  @Capabilities('fees.manage')
  @ApiOperation({
    summary: 'Remove a strike reason; strikes already given keep it (audited).',
  })
  @ApiBody({ schema: schema(strikeReasonArchiveSchema) })
  async removeStrikeReason(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.reasons.archive(await this.identity(request, response), body);
  }

  @Post('email-templates')
  @HttpCode(200)
  @Capabilities('email.templates')
  @ApiOperation({
    summary: 'Add or change an email template (revision-checked, audited).',
  })
  @ApiBody({ schema: schema(emailTemplateSaveSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async saveTemplate(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.saveTemplate(await this.identity(request, response), body);
  }

  @Post('email-templates/remove')
  @HttpCode(200)
  @Capabilities('email.templates')
  @ApiOperation({ summary: 'Remove an email template (audited).' })
  @ApiBody({ schema: schema(emailTemplateArchiveSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async removeTemplate(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.archiveTemplate(
      await this.identity(request, response),
      body,
    );
  }

  @Get(':id')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'One buyer: header, cards (wallet, lots won, total spent, average win, collected within 5 days), profile and tab counts. Phone is masked; email is masked without buyers.contact.',
  })
  @ApiOkResponse({ schema: schema(buyerDetailSchema) })
  async one(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.detail(await this.identity(request, response), id);
  }

  @Get(':id/spend')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary: 'Paid invoice totals per month (Lagos time), last six months.',
  })
  @ApiOkResponse({ schema: schema(buyerSpendSchema) })
  async spend(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.spend(await this.identity(request, response), id);
  }

  @Get(':id/records/:tab')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'One tab of the buyer page (bids, invoices, wallet, pickups, tickets, strikes, emails, notes, activity), newest first, cursor paged (up to 50).',
  })
  async records(
    @Param('id') id: string,
    @Param('tab') tab: string,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.tab(
      await this.identity(request, response),
      id,
      tab,
      query,
    );
  }

  @Get(':id/email-links')
  @Capabilities('buyers.email')
  @ApiOperation({
    summary: 'The buyer’s recent invoices and lots, for an email link button.',
  })
  @ApiOkResponse({ schema: schema(buyerEmailLinkOptionsSchema) })
  async emailLinks(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.linkOptions(await this.identity(request, response), id);
  }

  @Post(':id/emails/preview')
  @HttpCode(200)
  @Capabilities('buyers.email')
  @ApiOperation({
    summary:
      'The email exactly as the buyer will get it, with any placeholders still missing.',
  })
  @ApiBody({ schema: schema(buyerEmailDraftSchema) })
  @ApiOkResponse({ schema: schema(buyerEmailPreviewSchema) })
  async previewEmail(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.preview(await this.identity(request, response), id, body);
  }

  @Post(':id/emails')
  @HttpCode(200)
  @Capabilities('buyers.email')
  @ApiOperation({
    summary:
      'Send a service email to the buyer (or a test to yourself). Up to 20 per staff member per buyer per hour; retries with the same key send once.',
  })
  @ApiBody({ schema: schema(buyerEmailSendSchema) })
  @ApiOkResponse({ schema: schema(buyerEmailSentSchema) })
  async sendEmail(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.send(await this.identity(request, response), id, body);
  }

  @Get(':id/emails/:emailId')
  @Capabilities('buyers.email')
  @ApiOperation({ summary: 'One email the buyer got, exactly as sent.' })
  @ApiOkResponse({ schema: schema(buyerEmailViewSchema) })
  async viewEmail(
    @Param('id') id: string,
    @Param('emailId') emailId: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.mail.view(await this.identity(request, response), id, emailId);
  }

  @Post(':id/reveal-phone')
  @HttpCode(200)
  @Capabilities('buyers.contact')
  @ApiOperation({
    summary:
      "Show the buyer's full phone number. Every reveal is logged with who and when.",
  })
  @ApiOkResponse({ schema: schema(buyerPhoneRevealSchema) })
  async revealPhone(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.revealPhone(await this.identity(request, response), id);
  }

  @Post(':id/notes')
  @HttpCode(200)
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Add a staff note about the buyer; @mentioned staff are told in their bell.',
  })
  @ApiBody({ schema: schema(buyerNoteInputSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async addNote(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.detail.addNote(
      await this.identity(request, response),
      id,
      body,
    );
  }
}

// The worker refreshes buyer figures every minute.
@Controller('internal/buyers')
@ApiTags('Private buyers maintenance')
export class BuyerStatsController {
  constructor(
    @Inject(BuyerStatsService) private readonly stats: BuyerStatsService,
    @Inject(StaffAdminService) private readonly staff: StaffAdminService,
  ) {}
  @Post('stats')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker run: end suspensions whose date has passed, then recompute buyer figures that changed; requires the maintenance bearer token.',
  })
  async run(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    // Suspensions with an end date end on time (owner brief, 2026-12-01).
    // Figures still refresh if ending suspensions fails.
    const ended = await this.staff
      .reactivateDue()
      .catch(() => ({ reactivated: 0, reactivationFailed: -1 }));
    return { ...(await this.stats.run()), ...ended };
  }
}
