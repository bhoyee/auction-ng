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
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import { Capabilities, type AuthRequest } from '../auth/auth-guard';
import { ReportService } from './report-service';

const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0' }) as SchemaObject;
const settings = [
  ApiQuery({ name: 'period', required: false, enum: shapes.reportPeriods }),
  ApiQuery({ name: 'group', required: false, enum: shapes.reportGroups }),
  ApiQuery({ name: 'compare', required: false, enum: shapes.reportCompares }),
  ApiQuery({ name: 'location', required: false, example: 'all' }),
  ApiQuery({ name: 'category', required: false, example: 'all' }),
  ApiQuery({ name: 'from', required: false, example: '2026-10-01' }),
  ApiQuery({ name: 'to', required: false, example: '2026-10-31' }),
];
const withSettings = (): MethodDecorator => (target, key, descriptor) => {
  for (const d of settings) d(target, key, descriptor);
};

// Insights › Reports (2026-12-10). Read-only; each report checks its own
// permission (reports.view, finance.read for Finance, support.lead for
// Support) in the service.
@ApiTags('Reports')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/reports')
// Finance reports need finance.read, Support support.lead; the service checks.
@Capabilities([
  'reports.view',
  'reports.manage',
  'finance.read',
  'support.lead',
])
export class ReportController {
  constructor(@Inject(ReportService) private readonly reports: ReportService) {}

  @Get()
  @ApiOperation({
    summary:
      'One card per report this person may open, with a headline number and a 12-bar sparkline.',
  })
  @ApiOkResponse({ schema: schema(shapes.reportsOverviewSchema) })
  async overview(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.reports.overview(req.identity);
  }

  @Get('sales')
  @ApiOperation({
    summary:
      'Sales report: GMV, lots sold, average hammer and recovery, GMV by period with a comparison, by category and location, and the bids heatmap. A sale counts on the Lagos day its lot closed.',
  })
  @withSettings()
  @ApiOkResponse({ schema: schema(shapes.reportResponseSchema) })
  async sales(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.reports.sales(req.identity, query);
  }

  @Get('sales/:kind/:id')
  @ApiOperation({
    summary:
      "Drill-down from the Sales report: one category's or location's GMV trend and its ten highest hammers.",
  })
  @ApiParam({ name: 'kind', enum: ['category', 'location'] })
  @ApiParam({ name: 'id', format: 'uuid' })
  @withSettings()
  @ApiOkResponse({ schema: schema(shapes.reportDrillSchema) })
  async drill(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param() params: Record<string, unknown>,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.reports.drill(req.identity, params, query);
  }

  @Get(':report')
  @ApiOperation({
    summary:
      'Any report by name (sales, auctions, inventory, buyers, finance, operations, support): headline cards, a chart by period with an optional comparison, and its tables. Finance needs finance.read and works in whole months; Support needs support.lead; the rest need reports.view.',
  })
  @ApiParam({ name: 'report', enum: shapes.reportIds })
  @withSettings()
  @ApiOkResponse({ schema: schema(shapes.reportResponseSchema) })
  async report(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('report') report: string,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.reports.report(req.identity, report, query);
  }
}
