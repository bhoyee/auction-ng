import { Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RiskScanService } from './risk-scan';
import { InternalJob } from '../security/internal-job';

// Fraud and risk, part 2 (2026-11-30): the worker calls this every minute.
@Controller('internal/risk')
@ApiTags('Private fraud and risk maintenance')
export class RiskScanController {
  constructor(
    @Inject(RiskScanService) private readonly scanner: RiskScanService,
  ) {}
  @Post('scan')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker scan of new sign-ins, bids, bid cancellations, refund requests and disputes against the risk rules; requires a signed service key.',
  })
  async scan() {
    return this.scanner.scan();
  }
}
