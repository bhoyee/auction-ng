import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Query,
  BadRequestException,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { z } from 'zod';
import {
  overviewRefreshSchema,
  overviewRefreshReportSchema,
} from '@auction-ng/shared';
import { StaffAdminService } from './staff-admin-service';
import { OverviewMaintenance } from './overview-maintenance';
import { InternalJob } from '../security/internal-job';
const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;
@Controller('internal/analytics')
@ApiTags('Private analytics maintenance')
export class OverviewMaintenanceController {
  constructor(
    @Inject(StaffAdminService) private readonly staff: StaffAdminService,
  ) {}
  @Post('refresh')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker refresh of derived analytics only; requires a signed service key.',
  })
  @ApiBody({ schema: schema(overviewRefreshSchema) })
  @ApiOkResponse({ schema: schema(overviewRefreshReportSchema) })
  async refresh(@Body() body: unknown, @Query() query: unknown) {
    const parsed = overviewRefreshSchema.safeParse(body);
    if (!parsed.success || !z.object({}).strict().safeParse(query).success)
      throw new BadRequestException();
    return new OverviewMaintenance(this.staff.ledger).refresh(
      parsed.data.history,
    );
  }
}
