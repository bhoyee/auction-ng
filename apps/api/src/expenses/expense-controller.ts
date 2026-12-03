import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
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
import * as shapes from '@auction-ng/shared';
import { Capabilities, Roles, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { ExpenseService } from './expense-service';

const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { target: 'openapi-3.0', io: 'input' }) as SchemaObject;
const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new BadRequestException('Check the expense link.');
  return r.data;
};

// Expenses (Finance part 2, 2026-12-02). The guard needs expenses.read for
// everything; each write checks its own permission in ExpenseService.
@ApiTags('Expenses')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Controller('admin/expenses')
@Roles(...shapes.staffRoles)
@Capabilities('expenses.read')
export class ExpenseController {
  constructor(
    @Inject(ExpenseService) private readonly expenses: ExpenseService,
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

  @Get('')
  @ApiOperation({
    summary:
      'Expenses, newest first (cursor pages, max 50), with the number waiting for approval.',
  })
  @ApiOkResponse({ schema: schema(shapes.expensePageSchema) })
  async list(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.list(await this.who(r, s), q);
  }

  @Get('options')
  @ApiOperation({
    summary:
      'What the Record expense form needs: categories, locations, thresholds and who can approve.',
  })
  @ApiOkResponse({ schema: schema(shapes.expenseOptionsSchema) })
  async options(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.options(await this.who(r, s));
  }

  @Get('budgets')
  @ApiOperation({
    summary:
      'One month: each category with its budget, what was spent and what waits for approval.',
  })
  @ApiOkResponse({ schema: schema(shapes.expenseBudgetSummarySchema) })
  async budgets(
    @Query() q: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.budgets(await this.who(r, s), q);
  }

  @Get('settings')
  @ApiOperation({ summary: 'The approval and receipt thresholds.' })
  @ApiOkResponse({ schema: schema(shapes.expenseSettingsSchema) })
  async settings(
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.settings(await this.who(r, s));
  }

  @Post('')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Record an expense. Over the approval threshold it waits for approval by someone else. Never touches the wallet ledger.',
  })
  @ApiBody({ schema: schema(shapes.expenseRecordSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async record(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.record(await this.who(r, s, true), b);
  }

  @Post('decide')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve or reject an expense recorded by someone else.',
  })
  @ApiBody({ schema: schema(shapes.expenseDecisionSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async decide(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.decide(await this.who(r, s, true), b);
  }

  @Post('void')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Void an expense recorded by mistake. Nothing is deleted.',
  })
  @ApiBody({ schema: schema(shapes.expenseVoidSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async void(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.void(await this.who(r, s, true), b);
  }

  @Post('budgets')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set or clear monthly budgets per category.' })
  @ApiBody({ schema: schema(shapes.expenseBudgetSetSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async setBudgets(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.setBudgets(await this.who(r, s, true), b);
  }

  @Post('budgets/copy')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Copy last month budgets into categories with none this month.',
  })
  @ApiBody({ schema: schema(shapes.expenseBudgetCopySchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async copyBudgets(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.copyBudgets(await this.who(r, s, true), b);
  }

  @Post('categories')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add, rename or switch off a category.' })
  @ApiBody({ schema: schema(shapes.expenseCategorySaveSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async saveCategory(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.saveCategory(await this.who(r, s, true), b);
  }

  @Post('settings')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Change the approval and receipt thresholds (admins only).',
  })
  @ApiBody({ schema: schema(shapes.expenseSettingsSaveSchema) })
  @ApiOkResponse({ schema: schema(shapes.expenseResultSchema) })
  async saveSettings(
    @Body() b: unknown,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.saveSettings(await this.who(r, s, true), b);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One expense with its decision and what this person can do.',
  })
  @ApiOkResponse({ schema: schema(shapes.expenseDetailSchema) })
  async get(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    return this.expenses.get(await this.who(r, s), uuid(id));
  }

  @Get(':id/receipt')
  @ApiOperation({ summary: 'Download the receipt.' })
  async receipt(
    @Param('id') id: string,
    @Req() r: AuthRequest,
    @Res({ passthrough: true }) s: ServerResponse,
  ) {
    const file = await this.expenses.receipt(await this.who(r, s), uuid(id));
    // Always a download: uploaded files are never shown inside our pages.
    s.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.content, {
      type: file.type,
      length: file.content.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, '_')}`,
    });
  }
}
