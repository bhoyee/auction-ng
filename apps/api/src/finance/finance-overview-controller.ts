import {
  Controller,
  Get,
  Inject,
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
import * as shapes from '@auction-ng/shared';
import { Capabilities, Roles, type AuthRequest } from '../auth/auth-guard';
import { parseInput } from '../lot-setup/lot-setup-base';
import { FinanceOverviewService } from './finance-overview-service';

// Finance overview (Finance part 3, 2026-12-03). Read-only.
@ApiTags('Finance')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/finance')
@Roles(...shapes.staffRoles)
@Capabilities('finance.read')
export class FinanceOverviewController {
  constructor(
    @Inject(FinanceOverviewService)
    private readonly finance: FinanceOverviewService,
  ) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'P&L, revenue by month, wallet flows and budgets for whole Lagos months, with the previous equal-length period.',
  })
  @ApiQuery({ name: 'from', example: '2026-10' })
  @ApiQuery({ name: 'to', example: '2026-10' })
  @ApiOkResponse({
    schema: z.toJSONSchema(shapes.financeOverviewSchema, {
      target: 'openapi-3.0',
    }) as SchemaObject,
  })
  async overview(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.finance.overview(req.identity, query);
  }

  @Get('overview/pnl-export')
  @ApiOperation({
    summary:
      'The P&L for the chosen Lagos months as CSV: a column per month, the total, the previous equal-length period, change and % of net sales. Every export is logged.',
  })
  @ApiQuery({ name: 'from', example: '2026-10' })
  @ApiQuery({ name: 'to', example: '2026-12' })
  @ApiOkResponse({
    schema: z.toJSONSchema(shapes.financePnlExportSchema, {
      target: 'openapi-3.0',
    }) as SchemaObject,
  })
  async pnlExport(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.finance.pnlExport(req.identity, query);
  }

  @Get('approvals')
  @ApiOperation({
    summary:
      'Refunds, held withdrawals and expenses waiting for approval, oldest first. Each is decided through its own endpoint.',
  })
  @ApiOkResponse({
    schema: z.toJSONSchema(shapes.financeApprovalsSchema, {
      target: 'openapi-3.0',
    }) as SchemaObject,
  })
  async approvals(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    parseInput(z.object({}).strict(), query);
    return this.finance.approvals(req.identity);
  }
}
