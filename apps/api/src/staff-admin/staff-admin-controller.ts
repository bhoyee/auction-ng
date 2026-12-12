import { clientIp } from '../security/client-ip';
import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Inject,
  Req,
  Query,
  Res,
  UnauthorizedException,
  BadRequestException,
  HttpCode,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiHeader,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import { Public, Capabilities, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { StaffAdminService } from './staff-admin-service';
import { StaffActivityService } from './staff-activity-service';
import { StaffSetupService } from './staff-setup-service';
import { StaffBidReviewService } from './staff-bid-review-service';
const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;
function parse<T extends z.ZodType>(s: T, v: unknown): z.output<T> {
  const r = s.safeParse(v);
  if (!r.success)
    throw new BadRequestException('Check the form fields and retry.');
  return r.data;
}
@ApiTags('Staff administration')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('staff')
export class StaffAdminController {
  constructor(
    @Inject(StaffBidReviewService)
    private readonly bidReview: StaffBidReviewService,
    @Inject(StaffSetupService) private readonly setup: StaffSetupService,
    @Inject(StaffAdminService) private readonly staff: StaffAdminService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(StaffActivityService)
    private readonly activity: StaffActivityService,
  ) {}
  @Get('bid-review')
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['all', 'open', 'scheduled', 'closed', 'cancelled'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @Capabilities('bids.read')
  @ApiOperation({
    summary:
      'Search auction items and recorded bid participation, including archived history.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffBidReviewPageSchema) })
  async bidReviewList(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.bidReview.list(
      await this.who(r, s),
      parse(shapes.staffBidReviewQuerySchema, q),
    );
  }
  @Get('bid-review/:id')
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'view', required: false, enum: ['bids', 'prebids'] })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @Capabilities('bids.read')
  @ApiOperation({
    summary:
      'Read paginated accepted bids or pre-bids, recorded leader and frozen auction/Buy Now outcome. Private spending limits are excluded.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffBidReviewDetailSchema) })
  async bidReviewDetail(
    @Param('id') id: string,
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.bidReview.detail(
      await this.who(r, s),
      parse(z.uuid(), id),
      parse(shapes.staffBidReviewHistoryQuerySchema, q),
    );
  }
  @Post('bid-review/:id/open')
  @HttpCode(200)
  @Capabilities('bids.read')
  @ApiOperation({
    summary:
      'Record an audited item inspection once per idempotency key; does not change bidding.',
  })
  @ApiBody({ schema: schema(z.object({ idempotencyKey: z.uuid() }).strict()) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async bidReviewOpened(
    @Param('id') id: string,
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    const body = parse(z.object({ idempotencyKey: z.uuid() }).strict(), b);
    return this.bidReview.opened(
      await this.who(r, s, true),
      parse(z.uuid(), id),
      body.idempotencyKey,
    );
  }
  @Get('setup')
  @Capabilities('setup.manage')
  @ApiOkResponse({ schema: schema(shapes.staffSetupPageSchema) })
  async setupList(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.list(
      await this.who(r, s),
      parse(shapes.staffSetupQuerySchema, q),
    );
  }
  @Post('setup')
  @HttpCode(200)
  @Capabilities('setup.manage')
  @ApiBody({ schema: schema(shapes.staffSetupSaveSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async setupSave(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.save(
      await this.who(r, s, true),
      parse(shapes.staffSetupSaveSchema, b),
    );
  }
  @Post('setup/archive')
  @HttpCode(200)
  @Capabilities('setup.manage')
  @ApiBody({ schema: schema(shapes.staffSetupArchiveSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async setupArchive(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.archive(
      await this.who(r, s, true),
      parse(shapes.staffSetupArchiveSchema, b),
    );
  }
  @Get('preferences')
  @ApiOkResponse({ schema: schema(shapes.staffPreferencesSchema) })
  async preferences(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.preferences(await this.who(r, s));
  }
  @Post('preferences')
  @HttpCode(200)
  @ApiBody({ schema: schema(shapes.staffPreferencesSaveSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async savePreferences(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.savePreferences(
      await this.who(r, s, true),
      parse(shapes.staffPreferencesSaveSchema, b),
    );
  }
  @Post('activity')
  @HttpCode(200)
  @ApiBody({ schema: schema(shapes.staffPageVisitSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async visit(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.visit(
      await this.who(r, s, true),
      parse(shapes.staffPageVisitSchema, b),
    );
  }
  @Get('audit/:id')
  @Capabilities('audit.read')
  @ApiOkResponse({ schema: schema(shapes.staffAuditDetailSchema) })
  async auditDetail(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.setup.audit(await this.who(r, s), parse(z.uuid(), id));
  }
  @Get('notifications')
  @ApiOkResponse({ schema: schema(shapes.staffInboxPageSchema) })
  async notifications(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.activity.inbox(
      await this.who(r, s),
      parse(shapes.staffInboxQuerySchema, q),
    );
  }
  @Post('notifications/read')
  @HttpCode(200)
  @ApiBody({ schema: schema(shapes.staffInboxReadSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffInboxReadResultSchema) })
  async readNotifications(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.activity.read(
      await this.who(r, s, true),
      parse(shapes.staffInboxReadSchema, body),
    );
  }
  private async who(req: AuthRequest, res: ServerResponse, write = false) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    if (write)
      await this.auth.staffActionRate(req.identity.user.id, clientIp(req));
    return req.identity;
  }
  @Get('lot-images/:id')
  @Capabilities('inventory.read')
  @ApiOkResponse({ schema: schema(shapes.staffImagesSchema) })
  async images(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.images(await this.who(r, s), parse(z.uuid(), id));
  }
  @Get('me')
  @ApiOkResponse({ schema: schema(shapes.staffAccessSchema) })
  async me(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.me(await this.who(r, s));
  }
  @Get('overview')
  @Capabilities('dashboard.view')
  @ApiOkResponse({ schema: schema(shapes.staffDashboardSchema) })
  async overview(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    parse(z.object({}).strict(), q);
    return this.staff.dashboard(await this.who(r, s));
  }
  @Get('analytics/overview/:widget')
  @ApiParam({ name: 'widget', enum: shapes.overviewWidgets })
  @Capabilities('dashboard.view')
  @ApiOperation({
    summary:
      'Read one independently loaded Overview widget. Synthetic fixtures require explicit local deployment and demo flags; unavailable aggregates never fall back to ledger/bid queries.',
  })
  @ApiQuery({ name: 'from', required: true, type: String })
  @ApiQuery({ name: 'to', required: true, type: String })
  @ApiQuery({
    name: 'compare',
    required: false,
    enum: ['prev', 'none', 'year'],
  })
  @ApiQuery({ name: 'grain', required: false, enum: ['day', 'week', 'month'] })
  @ApiOkResponse({ schema: schema(shapes.overviewResponseSchema) })
  async overviewWidget(
    @Param('widget') widget: string,
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    return this.staff.overviewWidget(
      await this.who(r, s),
      parse(shapes.overviewWidgetSchema, widget),
      parse(shapes.overviewQuerySchema, q),
    );
  }
  @Get('records')
  // The service checks the exact one for the kind of record asked for.
  @Capabilities([
    'inventory.read',
    'buyers.read',
    'staff.manage',
    'finance.read',
    'audit.read',
  ])
  @ApiOperation({
    summary:
      'Cursor-paginated permission-scoped staff operations records; private fields are never returned.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffRecordPageSchema) })
  async records(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.records(
      await this.who(r, s),
      parse(shapes.staffRecordQuerySchema, q),
    );
  }
  @Post('roles')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiBody({ schema: schema(shapes.staffRoleSaveSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async role(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.saveRole(
      await this.who(r, s, true),
      parse(shapes.staffRoleSaveSchema, b),
    );
  }
  @Post('invite')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiBody({ schema: schema(shapes.staffInviteSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async invite(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.invite(
      await this.who(r, s, true),
      parse(shapes.staffInviteSchema, b),
    );
  }
  @Post('assignment')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiBody({ schema: schema(shapes.staffAssignmentSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async assignment(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.assign(
      await this.who(r, s, true),
      parse(shapes.staffAssignmentSchema, b),
    );
  }
  @Post('reinvite')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiBody({ schema: schema(shapes.staffReinviteSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async reinvite(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.reinvite(
      await this.who(r, s, true),
      parse(shapes.staffReinviteSchema, b),
    );
  }
  @Post('rename')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiBody({ schema: schema(shapes.staffRenameSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async rename(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.rename(
      await this.who(r, s, true),
      parse(shapes.staffRenameSchema, b),
    );
  }
  @Get('members/:id')
  @Capabilities('staff.manage')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'One staff member: role, account security, live sign-ins, recent activity and work that would go back to the queue.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffMemberSchema) })
  async member(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    return this.staff.member(await this.who(r, s), id);
  }
  @Get('sessions')
  @Capabilities('staff.manage')
  @ApiQuery({ name: 'cursor', required: false })
  @ApiOperation({
    summary:
      'Every staff sign-in that is live now, with device name and masked address.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffSessionPageSchema) })
  async sessions(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    return this.staff.staffSessions(
      await this.who(r, s),
      parse(shapes.staffSessionQuerySchema, q),
    );
  }
  @Post('member-action')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiOperation({
    summary:
      'Sign a staff member out (one device or everywhere), unlock them, or email them a password reset link. Audited with a reason.',
  })
  @ApiBody({ schema: schema(shapes.staffMemberActionSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async memberAction(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.memberAction(
      await this.who(r, s, true),
      parse(shapes.staffMemberActionSchema, b),
    );
  }
  @Get('hub-options')
  @Capabilities('staff.manage')
  @ApiOperation({
    summary:
      'Hubs this person may give on the invite form and staff member page, and whether they may leave a person on every hub.',
  })
  @ApiOkResponse({ schema: schema(shapes.staffHubOptionsSchema) })
  async hubOptions(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    return this.staff.hubOptions(await this.who(r, s));
  }
  @Post('member-hubs')
  @HttpCode(200)
  @Capabilities('staff.manage')
  @ApiOperation({
    summary:
      'Replace the hubs a staff member works at (empty = every hub). Audited with a reason; signs them out so the new limit applies at once.',
  })
  @ApiBody({ schema: schema(shapes.staffMemberHubsSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async memberHubs(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.memberHubs(
      await this.who(r, s, true),
      parse(shapes.staffMemberHubsSchema, b),
    );
  }
  @Post('archive')
  @HttpCode(200)
  @Capabilities('records.archive')
  @ApiBody({ schema: schema(shapes.staffArchiveSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async archive(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.archive(
      await this.who(r, s, true),
      parse(shapes.staffArchiveSchema, b),
    );
  }
  @Post('buyer-action')
  @HttpCode(200)
  @Capabilities('buyers.manage')
  @ApiBody({ schema: schema(shapes.staffBuyerActionSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async buyer(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.buyerAction(
      await this.who(r, s, true),
      parse(shapes.staffBuyerActionSchema, b),
    );
  }
  @Post('import')
  @HttpCode(200)
  @Capabilities('inventory.write')
  @ApiBody({ schema: schema(shapes.staffCsvSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async importDrafts(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.staff.importDrafts(
      await this.who(r, s, true),
      parse(shapes.staffCsvSchema, b),
    );
  }
  @Post('enrollment/start')
  @Public()
  @HttpCode(200)
  @ApiBody({ schema: schema(shapes.staffEnrollmentStartSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffEnrollmentSchema) })
  async enrollStart(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    await this.auth.securityRate('staff-enrollment', clientIp(r));
    return this.staff.enrollStart(parse(shapes.staffEnrollmentStartSchema, b));
  }
  @Post('enrollment/finish')
  @Public()
  @HttpCode(200)
  @ApiBody({ schema: schema(shapes.staffEnrollmentFinishSchema) })
  @ApiOkResponse({ schema: schema(shapes.staffMutationResultSchema) })
  async enrollFinish(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    await this.auth.securityRate('staff-enrollment', clientIp(r));
    return this.staff.enrollFinish(
      parse(shapes.staffEnrollmentFinishSchema, b),
    );
  }
}
