import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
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
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  recordPurgeResultSchema,
  recordRetentionSchema,
  recordRetentionUpdateSchema,
} from '@auction-ng/shared';
import { Capabilities, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { RecordRetentionService } from './retention-service';
import { InternalJob } from '../security/internal-job';

const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

@Controller('staff/record-retention')
@ApiTags('Staff administration')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
export class RecordRetentionController {
  constructor(
    @Inject(RecordRetentionService)
    private readonly retention: RecordRetentionService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get()
  @Capabilities([
    'records.purge',
    'records.archive',
    'setup.read',
    'setup.manage',
    'batches.read',
    'inventory.read',
  ])
  @ApiOperation({
    summary:
      'How many days deleted items can be restored before they are removed permanently (30 or 60).',
  })
  @ApiOkResponse({ schema: schema(recordRetentionSchema) })
  async read(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    if (!r.identity) throw new UnauthorizedException();
    return this.retention.read(r.identity);
  }

  @Post()
  @HttpCode(200)
  @Capabilities('records.purge')
  @ApiOperation({
    summary:
      'Change the days (30 or 60) with a reason. Audited and idempotent; the next nightly clean-up uses it.',
  })
  @ApiBody({ schema: schema(recordRetentionUpdateSchema) })
  @ApiOkResponse({ schema: schema(recordRetentionSchema) })
  async update(
    @Body() body: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    s.setHeader('Cache-Control', 'no-store');
    if (!r.identity) throw new UnauthorizedException();
    await this.auth.staffActionRate(r.identity.user.id, clientIp(r));
    const v = recordRetentionUpdateSchema.safeParse(body);
    if (!v.success)
      throw new BadRequestException('Check the form fields and retry.');
    return this.retention.update(r.identity, v.data);
  }
}

@Controller('internal/records')
@ApiTags('Private record maintenance')
export class RecordMaintenanceController {
  constructor(
    @Inject(RecordRetentionService)
    private readonly retention: RecordRetentionService,
  ) {}

  @Post('purge-expired')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private nightly removal of deleted items past the retention days; records with history are kept and audit history stays.',
  })
  @ApiOkResponse({ schema: schema(recordPurgeResultSchema) })
  async purge(@Body() body: unknown) {
    if (!z.object({}).strict().safeParse(body).success)
      throw new BadRequestException();
    return this.retention.purgeExpired();
  }
}
