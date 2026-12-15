import {
  Controller,
  Get,
  Inject,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
  databaseBackupKinds,
  databaseBackupPageSchema,
  mobileLogDetailSchema,
  mobileLogPageSchema,
  mobileLogPeriods,
  mobileLogStatuses,
  systemLogLevels,
  systemLogPageSchema,
  systemLogPeriods,
  systemLogServices,
} from '@auction-ng/shared';
import { Capabilities, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { EngineeringService } from './engineering-service';
import { MobileLogsService } from './mobile-logs-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0' }) as SchemaObject;

// Engineering › System logs, Mobile logs and Database backups (2026-12-15). Read-only,
// system.view only: nothing here can restore, delete or download a backup.
@ApiTags('Engineering')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin')
@Capabilities('system.view')
export class EngineeringController {
  constructor(
    @Inject(EngineeringService) private readonly service: EngineeringService,
    @Inject(MobileLogsService) private readonly mobile: MobileLogsService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async prepare(request: AuthRequest, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.limitCatalogueRequests(
      request.identity.user.id,
      clientIp(request),
    );
  }

  @Get('system-logs')
  @ApiOperation({
    summary:
      'Warnings and errors from every service over the last 30 days, newest first, repeats grouped per day. Personal data and secrets are masked. Cursor pages, max 50.',
  })
  @ApiQuery({ name: 'service', required: false, enum: systemLogServices })
  @ApiQuery({ name: 'level', required: false, enum: systemLogLevels })
  @ApiQuery({ name: 'period', required: false, enum: systemLogPeriods })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ schema: schema(systemLogPageSchema) })
  async systemLogs(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.prepare(request, response);
    return this.service.systemLogs(query);
  }

  @Get('mobile-logs')
  @ApiOperation({
    summary:
      'Crashes and errors from the mobile app, newest first, read from Sentry and remembered for a minute. Never who reported them. Cursor pages of 25.',
  })
  @ApiQuery({ name: 'status', required: false, enum: mobileLogStatuses })
  @ApiQuery({ name: 'period', required: false, enum: mobileLogPeriods })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiOkResponse({ schema: schema(mobileLogPageSchema) })
  async mobileLogs(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.prepare(request, response);
    return this.mobile.list(query);
  }

  @Get('mobile-logs/:id')
  @ApiOperation({
    summary:
      'One mobile app error with its newest report: app version, phone model, system version and where it failed.',
  })
  @ApiOkResponse({ schema: schema(mobileLogDetailSchema) })
  async mobileLog(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.prepare(request, response);
    return this.mobile.detail(id);
  }

  @Get('database-backups')
  @ApiOperation({
    summary:
      'Database backup summary (last daily, next due, off-site copy, weekly restore test, problems) and the backups kept on the server, newest first. Cursor pages, max 50.',
  })
  @ApiQuery({ name: 'kind', required: false, enum: databaseBackupKinds })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ schema: schema(databaseBackupPageSchema) })
  async databaseBackups(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.prepare(request, response);
    return this.service.databaseBackups(query);
  }
}
