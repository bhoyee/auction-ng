import {
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/auth-guard';
import { RiskScanService } from './risk-scan';

// Fraud and risk, part 2 (2026-11-30): the worker calls this every minute.
@Controller('internal/risk')
@ApiTags('Private fraud and risk maintenance')
export class RiskScanController {
  constructor(
    @Inject(RiskScanService) private readonly scanner: RiskScanService,
  ) {}
  @Post('scan')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker scan of new sign-ins, bids, bid cancellations, refund requests and disputes against the risk rules; requires the maintenance bearer token.',
  })
  async scan(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.scanner.scan();
  }
}
