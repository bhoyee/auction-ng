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
  ApiExcludeEndpoint,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import {
  Capabilities,
  Public,
  Roles,
  type AuthRequest,
} from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { parseInput } from '../lot-setup/lot-setup-base';
import { ReconciliationService } from './reconciliation-service';

const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

// Paystack reconciliation (Finance part 4, 2026-12-03). The guard needs
// finance.read; every change also checks reconciliation.manage.
@ApiTags('Finance')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/finance/reconciliation')
@Roles(...shapes.staffRoles)
@Capabilities('finance.read')
export class ReconciliationController {
  constructor(
    @Inject(ReconciliationService)
    private readonly reconciliation: ReconciliationService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(req: AuthRequest, res: ServerResponse, write = false) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    if (write)
      await this.auth.staffActionRate(
        req.identity.user.id,
        req.socket.remoteAddress ?? 'unknown',
      );
    return req.identity;
  }

  @Get('days')
  @ApiOperation({
    summary:
      'Checked Lagos days, newest first (cursor pages, max 50), with everything still open.',
  })
  @ApiOkResponse({ schema: schema(shapes.reconciliationDaysPageSchema) })
  async days(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.days(await this.who(r, s), q);
  }

  @Get('days/:day')
  @ApiParam({ name: 'day', example: '2026-12-02' })
  @ApiOperation({
    summary:
      'One day: Paystack and our totals, and what doesn’t match, open first (cursor pages of 50).',
  })
  @ApiOkResponse({ schema: schema(shapes.reconciliationDayDetailSchema) })
  async day(
    @Param('day') day: string,
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.day(await this.who(r, s), day, q);
  }

  @Post('check')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Check one day against Paystack again. Problems no longer found are cleared; explained ones stay explained.',
  })
  @ApiBody({ schema: schema(shapes.reconciliationCheckSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async check(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.check(await this.who(r, s, true), b);
  }

  @Post('explain')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark an open item as explained, with a note.' })
  @ApiBody({ schema: schema(shapes.reconciliationExplainSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async explain(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.explain(await this.who(r, s, true), b);
  }

  @Post('apply')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Apply a payment Paystack received that never reached us, through the same verified, credit-once path as the webhook.',
  })
  @ApiBody({ schema: schema(shapes.reconciliationApplySchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async apply(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.apply(await this.who(r, s, true), b);
  }

  @Get('months/:month')
  @ApiParam({ name: 'month', example: '2026-12' })
  @ApiOperation({
    summary:
      'One calendar month of checked days for the calendar, and a one-line summary of the month before.',
  })
  @ApiOkResponse({ schema: schema(shapes.reconciliationMonthSchema) })
  async month(
    @Param('month') month: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.month(await this.who(r, s), month);
  }

  @Get('exceptions/:id/attachment')
  @ApiParam({ name: 'id' })
  @ApiOperation({ summary: 'The photo or PDF attached to an explanation.' })
  async attachment(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res() s: ServerResponse,
  ) {
    const file = await this.reconciliation.attachment(await this.who(r, s), id);
    s.setHeader('Content-Type', file.type);
    s.setHeader('X-Content-Type-Options', 'nosniff');
    s.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`,
    );
    s.end(file.content);
  }

  @Post('correct')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Post the correction the check worked out to the buyer’s wallet (admins only, one approval). Posted once per item; optionally opens a support ticket with the buyer.',
  })
  @ApiBody({ schema: schema(shapes.reconciliationCorrectSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async correct(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.correct(await this.who(r, s, true), b);
  }

  @Post('refund')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Refund money paid into a top-up account no wallet owns to the sender, through Paystack. Tracked until Paystack says it was processed.',
  })
  @ApiBody({ schema: schema(shapes.reconciliationRefundSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async refund(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.refund(await this.who(r, s, true), b);
  }

  @Post('refund/check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ask Paystack how a refund is going.' })
  @ApiBody({ schema: schema(shapes.reconciliationItemSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async checkRefund(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.checkRefund(await this.who(r, s, true), b);
  }

  @Post('sync')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Sync a payout’s status from Paystack through the withdrawal flow (money back to the wallet if the transfer failed).',
  })
  @ApiBody({ schema: schema(shapes.reconciliationItemSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async sync(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.sync(await this.who(r, s, true), b);
  }

  @Post('close')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Close a day once it is over and nothing is left open.',
  })
  @ApiBody({ schema: schema(shapes.reconciliationCloseSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async close(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.close(await this.who(r, s, true), b);
  }

  @Post('reopen')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reopen a closed day (admins only, with a reason).',
  })
  @ApiBody({ schema: schema(shapes.reconciliationReopenSchema) })
  @ApiOkResponse({ schema: schema(shapes.reconciliationResultSchema) })
  async reopen(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.reconciliation.reopen(await this.who(r, s, true), b);
  }
}

/** The nightly worker's private entry point (token, not a staff session). */
@Controller('payments')
export class ReconciliationJobController {
  constructor(
    @Inject(ReconciliationService)
    private readonly reconciliation: ReconciliationService,
  ) {}
  @Post('reconcile')
  @Public()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async reconcile(
    @Headers('authorization') authorization: unknown,
    @Body() body: unknown,
  ) {
    this.authorised(authorization);
    const v = parseInput(
      z.object({ day: shapes.reconciliationDaySchema.optional() }).strict(),
      body ?? {},
    );
    return this.reconciliation.nightly(v.day);
  }
  /** Monday's summary for finance and admins (bell and email). */
  @Post('reconcile/weekly')
  @Public()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async weekly(@Headers('authorization') authorization: unknown) {
    this.authorised(authorization);
    return this.reconciliation.weekly();
  }
  private authorised(authorization: unknown) {
    const secret = process.env.RECONCILIATION_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const actual = Buffer.from(authorization);
    const expected = Buffer.from(`Bearer ${secret}`);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      throw new UnauthorizedException();
  }
}
