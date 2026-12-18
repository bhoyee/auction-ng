import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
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
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  staffRoles,
  supportBulkActionSchema,
  supportBulkResultSchema,
  supportKpisSchema,
  supportMeSchema,
  supportMeUpdateSchema,
  supportSettingsSchema,
  supportTeamSchema,
  supportTicketActionSchema,
  supportTicketDetailSchema,
  supportTicketPageSchema,
} from '@auction-ng/shared';
import { supportTicketCheckSchema } from '@auction-ng/shared';
import { Capabilities, Roles, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { SupportTicketService } from './support-ticket-service';
import { SupportTicketCheck } from './support-ticket-check';

const schema = (value: z.ZodType, io: 'input' | 'output' = 'input') =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io }) as SchemaObject;

@ApiTags('Support tickets (staff)')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Roles(...staffRoles)
@Capabilities('support.manage')
@Controller('admin/support')
export class SupportTicketController {
  constructor(
    @Inject(SupportTicketService)
    private readonly tickets: SupportTicketService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SupportTicketCheck) private readonly checks: SupportTicketCheck,
  ) {}
  private async who(
    request: AuthRequest,
    response: ServerResponse,
    write = false,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    await this.auth.supportRate(
      request.identity.user.id,
      clientIp(request),
      write,
    );
    return request.identity;
  }

  @Get('tickets')
  @ApiOperation({
    summary:
      'Tickets by tab (open, waiting, assistant, mine, unassigned, past SLA, waiting on buyer, solved) with filters, search (T-number, buyer name or email), counts and Previous/Next cursors. 50 a page.',
  })
  @ApiOkResponse({ schema: schema(supportTicketPageSchema, 'output') })
  async list(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.list(await this.who(request, response), query);
  }

  @Get('kpis')
  @ApiOperation({
    summary:
      'Open, waiting, past-SLA, first-reply median, solved by assistant and satisfaction figures for All tickets.',
  })
  @ApiOkResponse({ schema: schema(supportKpisSchema, 'output') })
  async kpis(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.kpis(await this.who(request, response));
  }

  @Get('team')
  @ApiOperation({
    summary:
      'Team right now: each agent’s status and chats against their limit.',
  })
  @ApiOkResponse({ schema: schema(supportTeamSchema, 'output') })
  async team(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.team(await this.who(request, response));
  }

  @Get('me')
  @ApiOperation({ summary: 'Your support status, chats and chat limit.' })
  @ApiOkResponse({ schema: schema(supportMeSchema, 'output') })
  async me(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.me(await this.who(request, response));
  }

  @Post('me')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Set online, away or offline, or send an empty body as a heartbeat while the Inbox is open.',
  })
  @ApiBody({ schema: schema(supportMeUpdateSchema) })
  @ApiOkResponse({ schema: schema(supportMeSchema, 'output') })
  async updateMe(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.updateMe(await this.who(request, response, true), body);
  }

  @Post('tickets/bulk')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Assign, solve or set priority on up to 50 tickets. Team leads assign; a retry with the same key changes nothing twice.',
  })
  @ApiBody({ schema: schema(supportBulkActionSchema) })
  @ApiOkResponse({ schema: schema(supportBulkResultSchema, 'output') })
  async bulk(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.bulk(await this.who(request, response, true), body);
  }

  @Get('tickets/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'One ticket with buyer context (wallet, spend, strikes, last top-up, earlier tickets), its history and what you may do.',
  })
  @ApiOkResponse({ schema: schema(supportTicketDetailSchema, 'output') })
  async detail(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.detail(await this.who(request, response), id);
  }

  @Get('tickets/:id/check')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'Ticket check: what our records show for this buyer (sign-in lock, email, top-ups, withdrawals, held money, pickups, pauses), each linked to a playbook guide. Read-only.',
  })
  @ApiOkResponse({ schema: schema(supportTicketCheckSchema, 'output') })
  async check(
    @Param('id') id: string,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.checks.check(await this.who(request, response), id);
  }

  @Post('tickets/:id/actions')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'Take, assign/transfer (team lead), change status, snooze, reopen, priority, category or tags. Needs the ticket version you saw.',
  })
  @ApiBody({ schema: schema(supportTicketActionSchema) })
  @ApiOkResponse({ schema: schema(supportTicketDetailSchema, 'output') })
  async action(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.action(
      await this.who(request, response, true),
      id,
      body,
    );
  }

  @Get('settings')
  @ApiOperation({ summary: 'Support hours, SLA targets and chat limits.' })
  @ApiOkResponse({ schema: schema(supportSettingsSchema, 'output') })
  async settings(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.settings(await this.who(request, response));
  }

  @Put('settings')
  @ApiOperation({
    summary: 'Change support hours and SLA targets (team lead).',
  })
  @ApiBody({ schema: schema(supportSettingsSchema) })
  @ApiOkResponse({ schema: schema(supportSettingsSchema, 'output') })
  async updateSettings(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.tickets.updateSettings(
      await this.who(request, response, true),
      body,
    );
  }
}
