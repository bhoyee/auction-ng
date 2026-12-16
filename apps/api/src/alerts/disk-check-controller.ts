import { Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BackupCheckService } from '../engineering/backup-check';
import { DiskCheckService } from './disk-check';
import { InternalJob } from '../security/internal-job';

// Server disk alert (2026-12-02): the worker calls this every hour.
@Controller('internal/system')
@ApiTags('Private system maintenance')
export class DiskCheckController {
  constructor(
    @Inject(DiskCheckService) private readonly disk: DiskCheckService,
    @Inject(BackupCheckService) private readonly backups: BackupCheckService,
  ) {}
  @Post('disk-check')
  @InternalJob('BID_MAINTENANCE_TOKEN')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Private worker check of server disk use; alerts admins at 80% and 90% full, once a day per level, and reports database backup problems once a day each. Requires a signed service key.',
  })
  async check() {
    // One check failing must not hide the other.
    const [disk, backups] = await Promise.allSettled([
      this.disk.run(),
      this.backups.run(),
    ]);
    if (disk.status === 'rejected') throw disk.reason;
    if (backups.status === 'rejected') throw backups.reason;
    return { ...disk.value, backups: backups.value };
  }
}
