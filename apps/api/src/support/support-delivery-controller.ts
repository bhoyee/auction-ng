import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { NotificationService } from '../closing/notification-service';
import { SupportService } from './support-service';
import { SupportRetentionService } from './support-retention';
import { SupportTicketService } from './support-ticket-service';
import { InternalJob } from '../security/internal-job';
@Controller('internal/support')
@ApiTags('Support delivery worker')
export class SupportDeliveryController {
  constructor(
    @Inject(NotificationService)
    private readonly notifications: NotificationService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(SupportTicketService)
    private readonly tickets: SupportTicketService,
    @Inject(SupportRetentionService)
    private readonly retention: SupportRetentionService,
  ) {}
  @Post('deliver')
  @InternalJob('SUPPORT_DELIVERY_TOKEN')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Private worker only: deliver the bounded support email outbox independently of deal activity.',
  })
  @ApiBody({ schema: { type: 'object', additionalProperties: false } })
  @ApiOkResponse({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok'],
      properties: { ok: { type: 'boolean', enum: [true] } },
    },
  })
  async deliver(@Body() body: unknown, @Query() query: unknown) {
    if (
      !z
        .object({})
        .strict()
        .safeParse(body ?? {}).success ||
      !z.object({}).strict().safeParse(query).success
    )
      throw new BadRequestException();
    await this.notifications.deliver(true);
    await this.support.flushAttachments();
    // Reply clocks, snoozes, auto-close, idle agents and routing; throttled
    // inside, and a failure never blocks email delivery.
    try {
      await this.tickets.tick();
    } catch {
      console.warn('Support ticket upkeep will retry.');
    }
    // Chats closed 2 years ago are cleared; hourly, and never blocks email.
    try {
      await this.retention.run();
    } catch {
      console.warn('Support retention will retry.');
    }
    return { ok: true };
  }
}
