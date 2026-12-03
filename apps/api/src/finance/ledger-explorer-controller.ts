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
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import { Capabilities, Roles, type AuthRequest } from '../auth/auth-guard';
import { LedgerExplorerService } from './ledger-explorer-service';

// Ledger explorer (Finance part 4b, 2026-12-03). Read-only: there is no
// endpoint here that changes the ledger.
@ApiTags('Finance')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/finance/ledger')
@Roles(...shapes.staffRoles)
@Capabilities('finance.read')
export class LedgerExplorerController {
  constructor(
    @Inject(LedgerExplorerService)
    private readonly ledger: LedgerExplorerService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Ledger transactions, newest first (cursor pages, max 50), with their double-entry lines and the customer wallet float. Filter by type, buyer, reference (ledger, Paystack, Buy Now or withdrawal) and Lagos dates.',
  })
  @ApiOkResponse({
    schema: z.toJSONSchema(shapes.ledgerPageSchema, {
      target: 'openapi-3.0',
    }) as SchemaObject,
  })
  async list(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    return this.ledger.list(req.identity, query);
  }
}
