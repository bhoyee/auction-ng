import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { z } from 'zod';
import { batchRecalcSchema, batchCleanupSchema } from '@auction-ng/shared';
import { BatchService } from './batch-service';
import { InternalJob } from '../security/internal-job';

@Controller('internal/batches')
@ApiTags('Private batch maintenance')
export class BatchMaintenanceController {
  constructor(@Inject(BatchService) private readonly batches: BatchService) {}

  @Post('cleanup-deleted')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private scheduled removal of expired deleted unused batches; retains audit history.',
  })
  @ApiOkResponse({
    schema: z.toJSONSchema(batchCleanupSchema, {
      target: 'openapi-3.0',
      io: 'input',
    }) as SchemaObject,
  })
  async cleanup(@Body() body: unknown) {
    this.requireEmpty(body);
    return this.batches.cleanupDeleted();
  }

  @Post('recalculate')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker recalculation of changed batches; requires a signed service key.',
  })
  @ApiOkResponse({
    schema: z.toJSONSchema(batchRecalcSchema, {
      target: 'openapi-3.0',
      io: 'input',
    }) as SchemaObject,
  })
  async recalculate(@Body() body: unknown) {
    this.requireEmpty(body);
    return this.batches.recalculate();
  }
  private requireEmpty(body: unknown) {
    if (!z.object({}).strict().safeParse(body).success)
      throw new BadRequestException();
  }
}
