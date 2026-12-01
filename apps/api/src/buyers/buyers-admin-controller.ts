import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Put,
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
import {
  buyerExportSchema,
  buyerListPageSchema,
  buyerOverviewSchema,
  buyerPreferencesSchema,
} from '@auction-ng/shared';
import { Capabilities, Public, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { BuyersAdminService } from './buyers-admin-service';
import { BuyerStatsService } from './buyer-stats';

const schema = (value: z.ZodType) =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;

// Buyers list (owner decisions 2026-12-01).
@ApiTags('Buyers (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/buyers')
export class BuyersAdminController {
  constructor(
    @Inject(BuyersAdminService) private readonly buyers: BuyersAdminService,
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

  @Get()
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Buyers list: tabs with counts, search by name, full phone, full email or buyer ID, filters, sort and cursor paging (50 per page). Phone numbers are masked.',
  })
  @ApiOkResponse({ schema: schema(buyerListPageSchema) })
  async list(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.list(await this.identity(request, response), query);
  }

  @Get('overview')
  @Capabilities('buyers.read')
  @ApiOperation({
    summary:
      'Buyers cards: registered, new this month, active bidders (30 days), resellers, repeat buyers and suspended.',
  })
  @ApiOkResponse({ schema: schema(buyerOverviewSchema) })
  async overview(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.overview(await this.identity(request, response));
  }

  @Get('export')
  @Capabilities('buyers.export')
  @ApiOperation({
    summary:
      'The filtered buyers list as CSV (up to 50,000). Phone numbers and emails are included only for staff allowed to see them. Every export is logged.',
  })
  @ApiOkResponse({ schema: schema(buyerExportSchema) })
  async export(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.exportCsv(await this.identity(request, response), query);
  }

  @Get('preferences')
  @Capabilities('buyers.read')
  @ApiOperation({ summary: 'Your hidden Buyers list columns.' })
  @ApiOkResponse({ schema: schema(buyerPreferencesSchema) })
  async preferences(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.preferences(await this.identity(request, response));
  }

  @Put('preferences')
  @Capabilities('buyers.read')
  @ApiOperation({ summary: 'Save your hidden Buyers list columns.' })
  @ApiBody({ schema: schema(buyerPreferencesSchema) })
  @ApiOkResponse({ schema: schema(buyerPreferencesSchema) })
  async savePreferences(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.buyers.savePreferences(
      await this.identity(request, response),
      body,
    );
  }
}

// The worker refreshes buyer figures every minute.
@Controller('internal/buyers')
@ApiTags('Private buyers maintenance')
export class BuyerStatsController {
  constructor(
    @Inject(BuyerStatsService) private readonly stats: BuyerStatsService,
  ) {}
  @Post('stats')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker run: recompute buyer figures that changed; requires the maintenance bearer token.',
  })
  async run(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.stats.run();
  }
}
