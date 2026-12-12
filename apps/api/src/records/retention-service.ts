import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  recordPurgeResultSchema,
  recordRetentionSchema,
  recordRetentionUpdateSchema,
  type LotSetupDeletedKind,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission, staffAccess } from '../auth/staff-access';
import type { Prisma } from '../generated/prisma/client';
import type { LotsAdminService } from '../lots/lots-admin-service';
import type { TrashService } from '../lot-setup/trash-service';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import { decryptPii, encryptPii } from '../security/pii';
import { retentionDays } from './retention-days';

type Tx = Prisma.TransactionClient;
type Kind = 'lot' | 'role' | LotSetupDeletedKind;
type Outcome = 'removed' | 'kept' | 'skipped';

const DAY = 86_400_000;
const PAGE = 50;
// One nightly run stops after this many records per kind; the rest wait
// for the next night. Kept records (with history) are re-checked each run.
const MAX_PER_KIND = 2_000;

const json = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    typeof v === 'bigint' ? v.toString() : v,
  );

// Where each kind keeps its deletion time.
const sources: Record<Kind, { table: string; column: string; extra?: string }> =
  {
    lot: { table: 'lots', column: 'deleted_at' },
    category: { table: 'categories', column: 'archived_at' },
    location: { table: 'locations', column: 'archived_at' },
    bin: { table: 'bins', column: 'deleted_at' },
    supplier: { table: 'suppliers', column: 'deleted_at' },
    brand: { table: 'brands', column: 'deleted_at' },
    role: {
      table: 'staff_roles',
      column: 'archived_at',
      extra: 'NOT built_in',
    },
  };

/**
 * Deleted items (owner 2026-12-12): restorable for 30 or 60 days, then the
 * nightly clean-up removes them permanently through each kind's own removal
 * path, so records with sale, money or pickup history are always kept.
 * Inventory batches keep their own hourly job, which reads the same setting.
 */
export class RecordRetentionService {
  constructor(
    private readonly staff: StaffAdminService,
    private readonly lots: LotsAdminService,
    private readonly trash: TrashService,
  ) {}
  private get db() {
    return this.staff.ledger.db;
  }

  /** Any active staff member can see the days; changing them needs records.purge. */
  async read(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const access = await staffAccess(tx, who.user.id);
      if (!access.permissions.length) throw new ForbiddenException();
      return this.view(tx);
    });
  }

  async update(who: AuthIdentity, input: unknown) {
    const value = recordRetentionUpdateSchema.parse(input);
    return this.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, who.user.id, 'records.purge');
      const scope = 'record-retention',
        key = who.user.id + ':' + value.idempotencyKey,
        requestHash = createHash('sha256')
          .update(JSON.stringify(value))
          .digest('hex');
      await tx.$queryRaw`SELECT id FROM record_retention WHERE id = 1 FOR UPDATE`;
      const prior = await tx.idempotencyKey.findUnique({
        where: { scope_key: { scope, key } },
      });
      if (prior) {
        if (prior.requestHash !== requestHash || !prior.responseCiphertext)
          throw new ConflictException(
            'This key belongs to another settings request.',
          );
        return recordRetentionSchema.parse(
          JSON.parse(
            decryptPii(
              Buffer.from(prior.responseCiphertext),
              'record-retention',
            ),
          ),
        );
      }
      const before = await tx.recordRetention.findUniqueOrThrow({
        where: { id: 1 },
      });
      if (before.revision !== value.expectedRevision)
        throw new ConflictException(
          'Someone else changed this setting. Reload before saving.',
        );
      await tx.recordRetention.update({
        where: { id: 1 },
        data: {
          purgeAfterDays: value.days,
          revision: { increment: 1 },
          updatedAt: new Date(),
          updatedById: who.user.id,
        },
      });
      const result = await this.view(tx);
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'records.retention_updated',
          entityType: 'record_retention',
          entityId: value.idempotencyKey,
          beforeCiphertext: encryptPii(
            json({ days: before.purgeAfterDays, revision: before.revision }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            json({
              days: result.days,
              revision: result.revision,
              reason: value.reason,
            }),
            'audit',
          ),
        },
      });
      await tx.idempotencyKey.create({
        data: {
          userId: who.user.id,
          scope,
          key,
          requestHash,
          status: 'completed',
          responseCiphertext: encryptPii(json(result), 'record-retention'),
        },
      });
      return result;
    });
  }

  private async view(tx: Tx) {
    const row = await tx.recordRetention.findUniqueOrThrow({
      where: { id: 1 },
      include: { updatedBy: { select: { name: true } } },
    });
    const cutoff = new Date(Date.now() - 30 * DAY);
    const counts = await Promise.all(
      Object.values(sources).map(({ table, column, extra }) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(
          `SELECT count(*) AS n FROM ${table} WHERE ${column} <= $1${extra ? ` AND ${extra}` : ''}`,
          cutoff,
        ),
      ),
    );
    return recordRetentionSchema.parse({
      days: row.purgeAfterDays,
      revision: row.revision,
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: row.updatedBy?.name ?? null,
      dueAt30: counts.reduce((sum, [c]) => sum + Number(c?.n ?? 0n), 0),
    });
  }

  /** The nightly clean-up, run by the private worker. Safe to repeat. */
  async purgeExpired(now = new Date()) {
    const days = await retentionDays(this.db);
    const cutoff = new Date(now.getTime() - days * DAY);
    const totals = { removed: 0, kept: 0, skipped: 0 };
    for (const kind of Object.keys(sources) as Kind[]) {
      let after: { at: Date; id: string } | null = null;
      for (let seen = 0; seen < MAX_PER_KIND;) {
        const page = await this.expired(kind, cutoff, after);
        if (!page.length) break;
        for (const row of page) {
          totals[await this.removeOne(kind, row.id, cutoff, days)]++;
          after = row;
        }
        seen += page.length;
        if (page.length < PAGE) break;
      }
    }
    return recordPurgeResultSchema.parse({ days, ...totals });
  }

  private expired(
    kind: Kind,
    cutoff: Date,
    after: { at: Date; id: string } | null,
  ) {
    const { table, column, extra } = sources[kind];
    return this.db.$queryRawUnsafe<{ id: string; at: Date }[]>(
      `SELECT id::text AS id, ${column} AS at FROM ${table}
        WHERE ${column} <= $1${extra ? ` AND ${extra}` : ''}
          AND ($2::timestamptz IS NULL OR (${column}, id::text) > ($2::timestamptz, $3::text))
        ORDER BY ${column}, id::text
        LIMIT ${PAGE}`,
      cutoff,
      after?.at ?? null,
      after?.id ?? null,
    );
  }

  // Each record in its own transaction: one that can't be removed never
  // stops the rest.
  private async removeOne(
    kind: Kind,
    id: string,
    cutoff: Date,
    days: number,
  ): Promise<Outcome> {
    try {
      return await this.db.$transaction(
        async (tx): Promise<Outcome> => {
          if (kind === 'lot')
            return this.lots.removeExpired(tx, id, cutoff, days);
          if (kind === 'role')
            return this.staff.removeExpiredRole(tx, id, cutoff, days);
          const removed = await this.trash.removeExpired(tx, kind, id, cutoff);
          if (!removed) return 'skipped';
          await tx.auditLog.create({
            data: {
              actorId: null,
              action: `lot_setup.${kind}.purged`,
              entityType: kind,
              entityId: id,
              beforeCiphertext: encryptPii(json(removed.before), 'audit'),
              afterCiphertext: encryptPii(
                json({ removed: true, automatic: true, afterDays: days }),
                'audit',
              ),
            },
          });
          return 'removed';
        },
        { timeout: 30_000 },
      );
    } catch (error) {
      // Gone already: nothing to do. History or a restore since: kept.
      if (error instanceof NotFoundException) return 'skipped';
      if (error instanceof HttpException) return 'kept';
      console.warn('Deleted-item clean-up will retry one record next run.');
      return 'kept';
    }
  }
}
