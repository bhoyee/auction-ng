import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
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
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import {
  Capabilities,
  Public,
  Roles,
  type AuthRequest,
} from '../auth/auth-guard';
import { LedgerIntegrityService } from './ledger-integrity-service';
import { WalletFreezeService } from './wallet-freeze-service';
import { WalletLedgerService } from './wallet-ledger-service';

const doc = (schema: z.ZodType) => ({
  schema: z.toJSONSchema(schema, { target: 'openapi-3.0' }) as SchemaObject,
});
const identity = (req: AuthRequest) => {
  if (!req.identity) throw new UnauthorizedException();
  return req.identity;
};

// Finance › Wallets and ledger (owner mockups, 2026-12-03). No endpoint here
// writes ledger entries; freezing only stops new holds and charges.
@ApiTags('Finance')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/finance/ledger')
@Roles(...shapes.staffRoles)
export class WalletLedgerController {
  constructor(
    @Inject(WalletLedgerService) private readonly ledger: WalletLedgerService,
    @Inject(LedgerIntegrityService)
    private readonly integrity: LedgerIntegrityService,
  ) {}

  @Get('summary')
  @Capabilities('finance.read')
  @ApiOperation({
    summary:
      'The five cards: customer wallet float (available and held, refreshed every minute), wallets with money and the latest integrity check.',
  })
  @ApiOkResponse(doc(shapes.ledgerSummarySchema))
  summary(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ledger.summary(identity(req));
  }

  @Get()
  @Capabilities('finance.read')
  @ApiOperation({
    summary:
      'Ledger entries, newest first, 50 per page (cursor; Newer/Older). Filter by type (several), period, amount range and who made it; search a buyer name, buyer or wallet number, entry number, ID or any reference. The count stops at 100,000.',
  })
  @ApiOkResponse(doc(shapes.ledgerPageSchema))
  list(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ledger.list(identity(req), query);
  }

  @Get('entries/:id')
  @Capabilities('wallets.read')
  @ApiOperation({
    summary:
      'One entry with both sides of the journal (debits equal credits), the request key and, for a win, the invoice split.',
  })
  @ApiOkResponse(doc(shapes.ledgerEntrySchema))
  entry(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ledger.entry(identity(req), id);
  }

  @Post('integrity/run')
  @HttpCode(200)
  @Capabilities('finance.read')
  @ApiOperation({
    summary:
      'Run the six ledger integrity checks now (admins only). Read-only; records the result.',
  })
  @ApiOkResponse(doc(shapes.ledgerIntegritySchema))
  run(@Req() req: AuthRequest) {
    return this.integrity.runNow(identity(req));
  }
}

@ApiTags('Finance')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/finance/wallets')
@Roles(...shapes.staffRoles)
@Capabilities('wallets.read')
export class WalletPageController {
  constructor(
    @Inject(WalletLedgerService) private readonly ledger: WalletLedgerService,
    @Inject(WalletFreezeService) private readonly freezes: WalletFreezeService,
  ) {}

  @Post(':id/freeze')
  @HttpCode(200)
  @Capabilities('wallets.freeze')
  @ApiBody(doc(shapes.walletFreezeInputSchema))
  @ApiOperation({
    summary:
      'Freeze a buyer’s wallet (MONEY CHANGE): no new bids, pre-bids, Buy Now or withdrawals; withdrawals not yet sent to Paystack are stopped and returned. Top-ups, outbid releases, wins already held and storage still post. Audited; the buyer gets a service email without the reason. Idempotent on the request key.',
  })
  @ApiOkResponse(doc(shapes.walletFreezeResultSchema))
  freeze(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.freezes.freeze(identity(req), id, body);
  }

  @Post(':id/unfreeze')
  @HttpCode(200)
  @Capabilities('wallets.freeze')
  @ApiBody(doc(shapes.walletFreezeInputSchema))
  @ApiOperation({
    summary:
      'Unfreeze a buyer’s wallet with a reason. Audited; the buyer gets a service email. Idempotent on the request key.',
  })
  @ApiOkResponse(doc(shapes.walletFreezeResultSchema))
  unfreeze(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.freezes.unfreeze(identity(req), id, body);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'One buyer’s wallet: header, balances, top-ups in the last 30 days, the latest ledger check and money on hold.',
  })
  @ApiOkResponse(doc(shapes.walletPageSchema))
  wallet(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ledger.wallet(identity(req), id);
  }

  @Get(':id/entries')
  @ApiOperation({
    summary:
      'One wallet’s entries, newest first, 50 per page (cursor), last 30 days by default.',
  })
  @ApiOkResponse(doc(shapes.ledgerPageSchema))
  entries(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ledger.walletEntries(identity(req), id, query);
  }
}

/** The worker's private calls: the float every minute, checks every hour. */
@Controller('internal/finance/ledger')
@ApiTags('Private system maintenance')
export class LedgerMaintenanceController {
  constructor(
    @Inject(LedgerIntegrityService)
    private readonly integrity: LedgerIntegrityService,
  ) {}
  private authorise(authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
  }

  @Post('float')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker call: refresh the customer wallet float from cached wallet balances. Requires the maintenance bearer token.',
  })
  float(@Headers('authorization') authorization: unknown) {
    this.authorise(authorization);
    return this.integrity.refreshFloat();
  }

  @Post('integrity')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker call: run the hourly ledger integrity checks. Requires the maintenance bearer token.',
  })
  async check(@Headers('authorization') authorization: unknown) {
    this.authorise(authorization);
    const result = await this.integrity.run('schedule');
    return { ok: result.ok };
  }
}
