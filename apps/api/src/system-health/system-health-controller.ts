import { Controller, Get, Inject, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import { systemHealthSchema } from '@auction-ng/shared';
import { Capabilities } from '../auth/auth-guard';
import { SystemHealthService } from './system-health-service';

// Engineering › System health (2026-12-14). Read-only, system.view only.
@ApiTags('Engineering')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/system-health')
@Capabilities('system.view')
export class SystemHealthController {
  constructor(
    @Inject(SystemHealthService) private readonly health: SystemHealthService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Status of the API, database, Redis, search, realtime, worker heartbeat, bid saving and closing, email, payments and storage; job queue counts; bid speed over the last hour; server disk, memory and load. Cached for 10 seconds; never returns secrets.',
  })
  @ApiOkResponse({
    schema: z.toJSONSchema(systemHealthSchema, {
      target: 'openapi-3.0',
    }) as SchemaObject,
  })
  read(@Res({ passthrough: true }) res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    return this.health.read();
  }
}
