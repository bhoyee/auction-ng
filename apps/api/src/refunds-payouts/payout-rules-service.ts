import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  fromLedgerKobo,
  payoutRulesSchema,
  payoutRulesUpdateSchema,
  type PayoutRulesUpdate,
} from '@auction-ng/shared';
import { requireStaffPermission } from '../auth/staff-access';
import type { Prisma } from '../generated/prisma/client';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';

type Row = Prisma.PayoutRulesGetPayload<{
  include: { updatedBy: { select: { name: true } } };
}>;
const view = (row: Row) =>
  payoutRulesSchema.parse({
    approvalAboveKobo: fromLedgerKobo(row.approvalAboveKobo),
    dailyLimitKobo: fromLedgerKobo(row.dailyLimitKobo),
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy?.name ?? null,
  });

/**
 * The withdrawal approval amount (owner 2026-12-04): above it a withdrawal
 * waits for one finance approval. Admins (wallet.manage) can set any amount;
 * a change applies to withdrawals confirmed after it. The daily withdrawal
 * limit per buyer (owner 2026-12-12) lives in the same row and works the same.
 */
export class PayoutRulesService {
  constructor(private readonly ledger: LedgerService) {}
  async read() {
    return view(
      await this.ledger.db.payoutRules.findUniqueOrThrow({
        where: { id: 1 },
        include: { updatedBy: { select: { name: true } } },
      }),
    );
  }
  async update(actorId: string, input: PayoutRulesUpdate) {
    const value = payoutRulesUpdateSchema.parse(input);
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'wallet.manage');
      const scope = 'payout-rules',
        key = actorId + ':' + value.idempotencyKey,
        requestHash = createHash('sha256')
          .update(JSON.stringify(value))
          .digest('hex');
      await tx.$queryRaw`SELECT id FROM payout_rules WHERE id = 1 FOR UPDATE`;
      const prior = await tx.idempotencyKey.findUnique({
        where: { scope_key: { scope, key } },
      });
      if (prior) {
        if (prior.requestHash !== requestHash || !prior.responseCiphertext)
          throw new ConflictException(
            'This key belongs to another settings request.',
          );
        return payoutRulesSchema.parse(
          JSON.parse(
            decryptPii(Buffer.from(prior.responseCiphertext), 'payout-rules'),
          ),
        );
      }
      const before = await tx.payoutRules.findUniqueOrThrow({
        where: { id: 1 },
      });
      if (before.revision !== value.expectedRevision)
        throw new ConflictException(
          'Someone else changed these rules. Reload before saving.',
        );
      const result = view(
        await tx.payoutRules.update({
          where: { id: 1 },
          data: {
            ...(value.approvalAboveKobo !== undefined && {
              approvalAboveKobo: BigInt(value.approvalAboveKobo),
            }),
            ...(value.dailyLimitKobo !== undefined && {
              dailyLimitKobo: BigInt(value.dailyLimitKobo),
            }),
            revision: { increment: 1 },
            updatedAt: new Date(),
            updatedById: actorId,
          },
          include: { updatedBy: { select: { name: true } } },
        }),
      );
      await tx.auditLog.create({
        data: {
          actorId,
          action: 'payouts.rules_updated',
          entityType: 'payout_rules',
          entityId: value.idempotencyKey,
          beforeCiphertext: encryptPii(
            JSON.stringify({
              approvalAboveKobo: fromLedgerKobo(before.approvalAboveKobo),
              dailyLimitKobo: fromLedgerKobo(before.dailyLimitKobo),
              revision: before.revision,
            }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({
              approvalAboveKobo: result.approvalAboveKobo,
              dailyLimitKobo: result.dailyLimitKobo,
              revision: result.revision,
              reason: value.reason,
            }),
            'audit',
          ),
        },
      });
      await tx.idempotencyKey.create({
        data: {
          userId: actorId,
          scope,
          key,
          requestHash,
          status: 'completed',
          responseCiphertext: encryptPii(
            JSON.stringify(result),
            'payout-rules',
          ),
        },
      });
      return result;
    });
  }
}
