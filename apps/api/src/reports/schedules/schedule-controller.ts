import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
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
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import { Capabilities, Public, type AuthRequest } from '../../auth/auth-guard';
import { AuthService } from '../../auth/auth-service';
import { clientIp } from '../../security/client-ip';
import { ReportScheduleService } from './schedule-service';

const schema = (s: z.ZodType, io: 'input' | 'output' = 'output') =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io }) as SchemaObject;
const tokenBody = z.object({ token: z.string().max(200) }).strict();

// Scheduled email reports (Reports part 4, 2026-12-11).
@ApiTags('Report schedules')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/report-schedules')
@Capabilities('reports.manage')
export class ReportScheduleController {
  constructor(
    @Inject(ReportScheduleService)
    private readonly schedules: ReportScheduleService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(req: AuthRequest, res: ServerResponse, limit = false) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    if (limit)
      await this.auth.limitCatalogueRequests(
        req.identity.user.id,
        clientIp(req),
      );
    return req.identity;
  }

  @Get()
  @ApiOperation({
    summary:
      'Scheduled reports (needs reports.manage). Added addresses are shown in full to admins only.',
  })
  @ApiOkResponse({ schema: schema(shapes.scheduleListSchema) })
  async list(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.schedules.list(await this.who(req, res));
  }

  @Get('admins')
  @ApiOperation({ summary: 'Active admins who can receive reports.' })
  @ApiOkResponse({ schema: schema(shapes.scheduleAdminsSchema) })
  async admins(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.schedules.admins(await this.who(req, res));
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Schedule a report. Recipients are active admins; only an admin may add other email addresses. Audited.',
  })
  @ApiBody({ schema: schema(shapes.scheduleInputSchema, 'input') })
  @ApiOkResponse({ schema: schema(shapes.scheduleSchema) })
  async create(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Body() body: unknown,
  ) {
    return this.schedules.create(await this.who(req, res, true), body);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Change a scheduled report. Leave out emails to keep the added addresses (required for anyone who isn’t an admin). Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ schema: schema(shapes.scheduleInputSchema, 'input') })
  @ApiOkResponse({ schema: schema(shapes.scheduleSchema) })
  async update(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.schedules.update(await this.who(req, res, true), id, body);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pause a scheduled report. Audited.' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.scheduleSchema) })
  async pause(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.schedules.setStatus(await this.who(req, res), id, 'paused');
  }

  @Post(':id/resume')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Resume a scheduled report from its next send time; missed periods are not sent. Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.scheduleSchema) })
  async resume(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.schedules.setStatus(await this.who(req, res), id, 'active');
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a scheduled report; its send history is kept. Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.scheduleDeleteResultSchema) })
  async remove(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.schedules.setStatus(await this.who(req, res), id, 'deleted');
  }

  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Send the latest period now to the admin who asks, marked as a test. Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.scheduleTestResultSchema) })
  async test(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.schedules.testSend(await this.who(req, res, true), id);
  }

  @Get(':id/runs')
  @ApiOperation({
    summary: 'The last 20 sends of a scheduled report, with counts.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.scheduleRunListSchema) })
  async runs(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.schedules.runs(await this.who(req, res), id);
  }
}

// The link in emails to added addresses. No account: the signed token in
// the link is the proof.
@ApiTags('Report schedules')
@Controller('report-schedules/unsubscribe')
export class ReportUnsubscribeController {
  constructor(
    @Inject(ReportScheduleService)
    private readonly schedules: ReportScheduleService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async limit(req: AuthRequest) {
    await this.auth.limitUnsubscribe(clientIp(req));
  }
  @Post('check')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Which scheduled report a stop link belongs to.',
  })
  @ApiBody({ schema: schema(tokenBody, 'input') })
  @ApiOkResponse({ schema: schema(shapes.scheduleUnsubscribeResultSchema) })
  async check(@Req() req: AuthRequest, @Body() body: unknown) {
    await this.limit(req);
    const v = tokenBody.safeParse(body);
    return this.schedules.unsubscribeCheck(v.success ? v.data.token : null);
  }
  @Post()
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Stop sending a scheduled report to an address an admin added. Audited.',
  })
  @ApiBody({ schema: schema(tokenBody, 'input') })
  @ApiOkResponse({ schema: schema(shapes.scheduleUnsubscribeResultSchema) })
  async stop(@Req() req: AuthRequest, @Body() body: unknown) {
    await this.limit(req);
    const v = tokenBody.safeParse(body);
    return this.schedules.unsubscribe(v.success ? v.data.token : null);
  }
}

// The worker queues due periods and sends them.
@Controller('internal/report-schedules')
@ApiTags('Private report schedules')
export class ReportScheduleRunController {
  constructor(
    @Inject(ReportScheduleService)
    private readonly schedules: ReportScheduleService,
  ) {}
  @Post('run')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker run: queue due scheduled reports and send them; requires the maintenance bearer token.',
  })
  async run(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.schedules.run();
  }
}
