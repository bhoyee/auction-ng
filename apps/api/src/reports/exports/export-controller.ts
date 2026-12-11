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
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import * as shapes from '@auction-ng/shared';
import { Capabilities, Public, type AuthRequest } from '../../auth/auth-guard';
import { AuthService } from '../../auth/auth-service';
import { clientIp } from '../../security/client-ip';
import { ReportExportService } from './export-service';

const schema = (s: z.ZodType, io: 'input' | 'output' = 'output') =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io }) as SchemaObject;

// Report files and the custom export builder (Reports part 3, 2026-12-11).
@ApiTags('Report exports')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/report-exports')
@Capabilities([
  'reports.view',
  'reports.manage',
  'finance.read',
  'support.lead',
])
export class ReportExportController {
  constructor(
    @Inject(ReportExportService) private readonly exports: ReportExportService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(req: AuthRequest, res: ServerResponse, limit = false) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.identity) throw new UnauthorizedException();
    if (limit)
      await this.auth.limitCatalogueRequests(
        req.identity.user.id,
        clientIp(req),
      );
    return req.identity;
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Queue a report file (Excel, PDF, or one table as CSV) or a custom export. The same idempotency key returns the same job. Audited.',
  })
  @ApiBody({ schema: schema(shapes.exportRequestSchema, 'input') })
  @ApiOkResponse({ schema: schema(shapes.exportJobSchema) })
  async create(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Body() body: unknown,
  ) {
    return this.exports.create(await this.who(req, res, true), body);
  }

  @Get()
  @ApiOperation({ summary: 'Your last 20 exports, newest first.' })
  @ApiOkResponse({ schema: schema(shapes.exportJobListSchema) })
  async list(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.exports.list(await this.who(req, res));
  }

  @Get('datasets')
  @ApiOperation({
    summary:
      'The custom export builder: the datasets and columns you may export (needs reports.manage). Phone columns say when they are masked.',
  })
  @ApiOkResponse({ schema: schema(shapes.datasetCatalogueSchema) })
  async datasets(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ) {
    return this.exports.catalogue(await this.who(req, res));
  }

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'The first 50 rows of a custom export, with the same columns and masking as the file.',
  })
  @ApiBody({ schema: schema(shapes.customExportSpecSchema, 'input') })
  @ApiOkResponse({ schema: schema(shapes.datasetPreviewSchema) })
  async preview(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Body() body: unknown,
  ) {
    return this.exports.preview(await this.who(req, res, true), body);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One of your exports.' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.exportJobSchema) })
  async get(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.exports.get(await this.who(req, res), id);
  }

  @Post(':id/link')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'A download link for your ready file, valid for five minutes. Your access is checked again.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ schema: schema(shapes.exportLinkSchema) })
  async link(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: ServerResponse,
    @Param('id') id: string,
  ) {
    return this.exports.link(await this.who(req, res), id);
  }
}

// The file behind a signed link: no bearer token, so a browser can download
// it directly. The signature, expiry and the person's access are checked.
@ApiTags('Report exports')
@Controller('report-exports')
export class ReportExportFileController {
  constructor(
    @Inject(ReportExportService) private readonly exports: ReportExportService,
  ) {}
  @Get(':id/file')
  @Public()
  @ApiOperation({
    summary:
      'Download an export through a signed five-minute link from POST /admin/report-exports/{id}/link. Audited.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiQuery({ name: 'exp', required: true })
  @ApiQuery({ name: 'sig', required: true })
  async file(
    @Param('id') id: string,
    @Query('exp') exp: unknown,
    @Query('sig') sig: unknown,
    @Res() res: ServerResponse,
  ) {
    const file = await this.exports.file(id, exp, sig);
    res.statusCode = 200;
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.fileName}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    await pipeline(file.body, res);
  }
}

// The worker makes queued files and removes expired ones.
@Controller('internal/report-exports')
@ApiTags('Private report exports')
export class ReportExportRunController {
  constructor(
    @Inject(ReportExportService) private readonly exports: ReportExportService,
  ) {}
  @Post('run')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker run: make queued export files and delete expired ones; requires the maintenance bearer token.',
  })
  async run(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.exports.run();
  }
}
