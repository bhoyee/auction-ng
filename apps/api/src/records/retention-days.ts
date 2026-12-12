import type { Prisma } from '../generated/prisma/client';
import {
  DEFAULT_RECORD_RETENTION_DAYS,
  type RecordRetentionDays,
} from '@auction-ng/shared';

/** Days a deleted item can be restored before it is removed (owner 2026-12-12). */
export async function retentionDays(
  db: Pick<Prisma.TransactionClient, 'recordRetention'>,
): Promise<RecordRetentionDays> {
  const row = await db.recordRetention.findUnique({
    where: { id: 1 },
    select: { purgeAfterDays: true },
  });
  return row?.purgeAfterDays === 60 ? 60 : DEFAULT_RECORD_RETENTION_DAYS;
}
