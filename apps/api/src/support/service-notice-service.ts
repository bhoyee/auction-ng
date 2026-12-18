import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  publicServiceNoticeSchema,
  serviceNoticeStaffSchema,
  serviceNoticeUpdateSchema,
  type ServiceNotice,
} from '@auction-ng/shared';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';

// Status message for buyers (owner-approved 2026-12-17). Same safety pattern
// as the other one-row settings: revision check, safe retries, audit log.
// Buyers only ever get the text, the tone and the end time.

type Row = {
  message: string | null;
  tone: string;
  endsAt: Date | null;
  revision: number;
  updatedAt: Date;
};
const showing = (row: Row | null, now: Date): ServiceNotice | null =>
  row?.message && row.endsAt && row.endsAt > now
    ? {
        message: row.message,
        tone: row.tone === 'warning' ? 'warning' : 'info',
        endsAt: row.endsAt.toISOString(),
      }
    : null;
/** Public reads are cached this long in the process, so busy pages never
 * queue on the database. Changes show within this time. */
const PUBLIC_CACHE_MS = 5_000;

export class ServiceNoticeService {
  private cached?: { at: number; row: Row | null };
  constructor(
    private readonly ledger: LedgerService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read() {
    const now = this.now();
    if (!this.cached || now.getTime() - this.cached.at > PUBLIC_CACHE_MS)
      this.cached = {
        at: now.getTime(),
        row: await this.ledger.db.serviceNotice.findUnique({
          where: { id: 1 },
        }),
      };
    return publicServiceNoticeSchema.parse({
      notice: showing(this.cached.row, now),
    });
  }

  async staffRead(actorId: string) {
    return this.ledger.db.$transaction(async (tx) => {
      const access = await requireStaffPermission(
        tx,
        actorId,
        'support.manage',
      );
      const row = await tx.serviceNotice.findUniqueOrThrow({
        where: { id: 1 },
      });
      return this.staffView(row, access.permissions.includes('support.lead'));
    });
  }

  private staffView(row: Row, canEdit: boolean) {
    return serviceNoticeStaffSchema.parse({
      notice: showing(row, this.now()),
      revision: row.revision,
      updatedAt: row.updatedAt.toISOString(),
      canEdit,
    });
  }

  async update(actorId: string, input: unknown) {
    const parsed = serviceNoticeUpdateSchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Check the message.',
      );
    const value = parsed.data;
    const result = await this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'support.lead');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(531,3)`;
      const scope = 'service-notice',
        key = actorId + ':' + value.idempotencyKey,
        requestHash = createHash('sha256')
          .update(JSON.stringify(value))
          .digest('hex');
      const prior = await tx.idempotencyKey.findUnique({
        where: { scope_key: { scope, key } },
      });
      if (prior) {
        if (prior.requestHash !== requestHash || !prior.responseCiphertext)
          throw new ConflictException(
            'This key belongs to another status message change.',
          );
        return serviceNoticeStaffSchema.parse(
          JSON.parse(decryptPii(Buffer.from(prior.responseCiphertext), scope)),
        );
      }
      const before = await tx.serviceNotice.findUniqueOrThrow({
        where: { id: 1 },
      });
      if (before.revision !== value.expectedRevision)
        throw new ConflictException(
          'Someone changed the status message. Reload before saving.',
        );
      const now = this.now();
      const row = await tx.serviceNotice.update({
        where: { id: 1 },
        data:
          value.action === 'show'
            ? {
                message: value.message,
                tone: value.tone,
                endsAt: new Date(now.getTime() + value.hours * 3_600_000),
                revision: { increment: 1 },
                updatedAt: now,
              }
            : {
                message: null,
                tone: 'info',
                endsAt: null,
                revision: { increment: 1 },
                updatedAt: now,
              },
      });
      const view = this.staffView(row, true);
      await tx.auditLog.create({
        data: {
          actorId,
          action:
            value.action === 'show'
              ? 'support.service_notice_shown'
              : 'support.service_notice_cleared',
          entityType: 'service_notice',
          entityId: value.idempotencyKey,
          beforeCiphertext: encryptPii(
            JSON.stringify({
              message: before.message,
              tone: before.tone,
              endsAt: before.endsAt?.toISOString() ?? null,
              revision: before.revision,
            }),
            'audit',
          ),
          afterCiphertext: encryptPii(JSON.stringify(view), 'audit'),
        },
      });
      await tx.idempotencyKey.create({
        data: {
          userId: actorId,
          scope,
          key,
          requestHash,
          status: 'completed',
          responseCiphertext: encryptPii(JSON.stringify(view), scope),
        },
      });
      return view;
    });
    // This process shows the change at once; others within a few seconds.
    this.cached = undefined;
    return result;
  }
}
