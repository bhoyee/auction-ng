import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClosingService } from './closing-service';
import { NotificationService } from './notification-service';
import { InternalJob } from '../security/internal-job';

@ApiTags('Internal settlement')
@Controller('internal/lots')
export class ClosingController {
  constructor(
    @Inject(ClosingService) private readonly closer: ClosingService,
    @Inject(NotificationService)
    private readonly notifications: NotificationService,
  ) {}
  @Post('close')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker-only closing batch. Requires a signed service key.',
  })
  @ApiBody({ schema: { type: 'object', additionalProperties: false } })
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['checked', 'failed'],
      additionalProperties: false,
      properties: {
        checked: { type: 'integer', minimum: 0, maximum: 100 },
        failed: { type: 'integer', minimum: 0, maximum: 100 },
      },
    },
  })
  async run(@Body() body: unknown, @Query() query: unknown) {
    if (
      !z
        .object({})
        .strict()
        .safeParse(body ?? {}).success ||
      !z.object({}).strict().safeParse(query).success
    )
      throw new BadRequestException();
    // Emails go out even when closing fails (for example while bidding is
    // paused), so buyers' receipts and the admin "bidding paused" alert are
    // never held up behind it.
    let report: Awaited<ReturnType<typeof this.closer.run>>;
    try {
      report = await this.closer.run();
    } catch (error) {
      await this.notifications.deliver().catch(() => {
        console.warn('Notification delivery will retry.');
      });
      throw error;
    }
    await this.notifications.deliver();
    return report;
  }
}
