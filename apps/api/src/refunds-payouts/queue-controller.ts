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
  payoutRulesSchema,
  payoutRulesUpdateSchema,
  queueActionResultSchema,
  queueActionSchema,
  queueDetailSchema,
  queuePageSchema,
} from '@auction-ng/shared';
import { Capabilities, type AuthRequest } from '../auth/auth-guard';
import { AuthService } from '../auth/auth-service';
import { clientIp } from '../security/client-ip';
import { RefundsPayoutsService } from './queue-service';
import { PayoutRulesService } from './payout-rules-service';

const schema = (value: z.ZodType, io: 'input' | 'output' = 'input') =>
  z.toJSONSchema(value, { target: 'openapi-3.0', io }) as SchemaObject;
const actions = [
  'approve',
  'reject',
  'send-back',
  'resubmit',
  'ask-for-id',
  'retry',
  'send-now',
  'levy-returned',
  'levy-kept',
  'id-received',
] as const;

@ApiTags('Finance refunds and payouts')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Device-Id', required: true })
@Capabilities([
  'finance.read',
  'refunds.manage',
  'withdrawals.manage',
  'refunds.request',
])
@Controller('admin/refunds-payouts')
export class RefundsPayoutsController {
  constructor(
    @Inject(RefundsPayoutsService)
    private readonly queue: RefundsPayoutsService,
    @Inject(PayoutRulesService) private readonly rules: PayoutRulesService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  private async who(
    request: AuthRequest,
    response: ServerResponse,
    mutation = false,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (!request.identity) throw new UnauthorizedException();
    const ip = clientIp(request);
    if (mutation)
      await this.auth.limitPaymentRequests(request.identity.user.id, ip);
    return request.identity;
  }
  @Get()
  @ApiOperation({
    summary:
      'One queue of refund requests and buyer withdrawals, by tab, with filters, search (name, invoice, REF-/PAY- reference) and tab counts.',
  })
  @ApiOkResponse({ schema: schema(queuePageSchema, 'output') })
  async list(
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    return this.queue.list(await this.who(request, response), query);
  }
  @Get('rules')
  @ApiOperation({ summary: 'The withdrawal approval amount.' })
  @ApiOkResponse({ schema: schema(payoutRulesSchema, 'output') })
  async readRules(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    await this.who(request, response);
    return this.rules.read();
  }
  @Post('rules')
  @HttpCode(200)
  @Capabilities('wallet.manage')
  @ApiOperation({
    summary:
      'MONEY/BID CHANGE — needs human review. Set the amount above which a withdrawal waits for one finance approval. Audited; idempotent.',
  })
  @ApiBody({ schema: schema(payoutRulesUpdateSchema) })
  @ApiOkResponse({ schema: schema(payoutRulesSchema, 'output') })
  async updateRules(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const who = await this.who(request, response, true);
    const parsed = payoutRulesUpdateSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Check the amount and reason.',
      );
    return this.rules.update(who.user.id, parsed.data);
  }
  @Get(':ref')
  @ApiParam({ name: 'ref', example: 'PAY-0112' })
  @ApiOperation({
    summary:
      'One refund (REF-…) or payout (PAY-…): amounts, checks, ledger entries, history and what this person may do.',
  })
  @ApiOkResponse({ schema: schema(queueDetailSchema, 'output') })
  async detail(
    @Param('ref') ref: string,
    @Query() query: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    if (!z.object({}).strict().safeParse(query).success)
      throw new BadRequestException('Unexpected query.');
    return this.queue.detail(
      await this.who(request, response),
      z.string().max(24).parse(ref),
    );
  }
  @Post(':ref/:action')
  @HttpCode(200)
  @ApiParam({ name: 'ref', example: 'REF-2291' })
  @ApiParam({ name: 'action', enum: actions })
  @ApiOperation({
    summary:
      'MONEY/BID CHANGE — needs human review. Approve, reject, send back, resubmit, ask for ID, retry a failed transfer, send an approved payout now, settle the ₦50 stamp duty of a failed ₦10,000+ transfer (levy-returned: it goes to the buyer; levy-kept: Paystack kept it), or record that the buyer sent the ID we asked for (id-received). A note is required; nobody decides their own request.',
  })
  @ApiBody({ schema: schema(queueActionSchema) })
  @ApiOkResponse({ schema: schema(queueActionResultSchema, 'output') })
  async act(
    @Param('ref') ref: string,
    @Param('action') action: string,
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const which = z.enum(actions).safeParse(action);
    if (!which.success) throw new BadRequestException('Unknown action.');
    return this.queue.act(
      await this.who(request, response, true),
      z.string().max(24).parse(ref),
      which.data,
      body,
    );
  }
}
