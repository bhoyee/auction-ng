import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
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
import { z } from 'zod';
import {
  riskAccountActionSchema,
  riskAccountPageSchema,
  riskAccountSchema,
  riskCountsSchema,
  riskFlagPageSchema,
  riskFlagResolveSchema,
  riskRuleUpdateSchema,
  riskRulesSchema,
  riskStrikePageSchema,
  riskStrikeRevokeSchema,
  staffMutationResultSchema,
} from '@auction-ng/shared';
import { Capabilities, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { RiskService } from './risk-service';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

// Fraud and risk (owner decisions 2026-11-30).
@ApiTags('Fraud and risk')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/risk')
export class RiskController {
  constructor(
    @Inject(RiskService) private readonly risk: RiskService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async identity(request: AuthRequest, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.limitCatalogueRequests(
      request.identity.user.id,
      clientIp(request),
    );
    return request.identity;
  }

  @Get('counts')
  @Capabilities('risk.read')
  @ApiOperation({ summary: 'Open flags, watched, held and suspended counts.' })
  @ApiOkResponse({ schema: schema(riskCountsSchema) })
  async counts(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.counts((await this.identity(request, response)).user.id);
  }

  @Get('flags')
  @Capabilities('risk.read')
  @ApiOperation({
    summary:
      'Risk flags, newest first, filtered by status, severity, rule or buyer (cursor pages, max 50).',
  })
  @ApiOkResponse({ schema: schema(riskFlagPageSchema) })
  async flags(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.flags(
      (await this.identity(request, response)).user.id,
      query,
    );
  }

  @Get('accounts')
  @Capabilities('risk.read')
  @ApiOperation({
    summary:
      'Watched, withdrawal-held or suspended buyers (cursor pages, max 50).',
  })
  @ApiOkResponse({ schema: schema(riskAccountPageSchema) })
  async accounts(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.accounts(
      (await this.identity(request, response)).user.id,
      query,
    );
  }

  @Get('accounts/:userId')
  @Capabilities('risk.read')
  @ApiOperation({
    summary: 'One buyer’s flags, strikes, linked accounts and holds.',
  })
  @ApiOkResponse({ schema: schema(riskAccountSchema) })
  async account(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.account(
      (await this.identity(request, response)).user.id,
      userId,
    );
  }

  @Get('strikes')
  @Capabilities('risk.read')
  @ApiOperation({ summary: 'Strike history, newest first (cursor pages).' })
  @ApiOkResponse({ schema: schema(riskStrikePageSchema) })
  async strikes(
    @Query() query: Record<string, string>,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.strikes(
      (await this.identity(request, response)).user.id,
      query,
    );
  }

  @Post('strikes/revoke')
  @HttpCode(200)
  @Capabilities('buyers.manage')
  @ApiOperation({ summary: 'Revoke one active strike, with a reason.' })
  @ApiBody({ schema: schema(riskStrikeRevokeSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async revokeStrike(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.revokeStrike(await this.identity(request, response), body);
  }

  @Get('rules')
  @Capabilities('risk.read')
  @ApiOperation({ summary: 'Every risk rule with its settings.' })
  @ApiOkResponse({ schema: schema(riskRulesSchema) })
  async rules(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.rules((await this.identity(request, response)).user.id);
  }

  @Post('rules')
  @HttpCode(200)
  @Capabilities('risk.manage')
  @ApiOperation({
    summary:
      'Change one rule (admins only, verified staff session). Revision-checked, idempotent and audited.',
  })
  @ApiBody({ schema: schema(riskRuleUpdateSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async updateRule(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.updateRule(await this.identity(request, response), body);
  }

  @Post('flags/resolve')
  @HttpCode(200)
  @Capabilities('risk.manage')
  @ApiOperation({
    summary: 'Dismiss a flag as a false alarm, or close it as dealt with.',
  })
  @ApiBody({ schema: schema(riskFlagResolveSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async resolve(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.resolveFlag(await this.identity(request, response), body);
  }

  @Post('accounts/action')
  @HttpCode(200)
  @Capabilities('risk.manage')
  @ApiOperation({
    summary:
      'Watch or stop watching a buyer; hold or release their withdrawals.',
  })
  @ApiBody({ schema: schema(riskAccountActionSchema) })
  @ApiOkResponse({ schema: schema(staffMutationResultSchema) })
  async accountAction(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.risk.accountAction(
      await this.identity(request, response),
      body,
    );
  }
}
