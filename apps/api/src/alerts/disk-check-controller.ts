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
import { DiskCheckService } from './disk-check';

// Server disk alert (2026-12-02): the worker calls this every hour.
@Controller('internal/system')
@ApiTags('Private system maintenance')
export class DiskCheckController {
  constructor(
    @Inject(DiskCheckService) private readonly disk: DiskCheckService,
  ) {}
  @Post('disk-check')
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker check of server disk use; alerts admins at 80% and 90% full, once a day per level. Requires the maintenance bearer token.',
  })
  async check(@Headers('authorization') authorization: unknown) {
    const secret = process.env.BID_MAINTENANCE_TOKEN;
    if (!secret || secret.length < 32 || typeof authorization !== 'string')
      throw new UnauthorizedException();
    const expected = Buffer.from('Bearer ' + secret),
      actual = Buffer.from(authorization);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      throw new UnauthorizedException();
    return this.disk.run();
  }
}
