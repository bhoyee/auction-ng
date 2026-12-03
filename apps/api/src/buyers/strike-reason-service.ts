import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  strikeReasonArchiveSchema,
  strikeReasonListSchema,
  strikeReasonSaveSchema,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { encryptPii } from '../security/pii';

// Strike reasons staff edit in Fees and rules (owner, 2026-12-02). Old
// strikes keep their reason; "other" can't be removed.
type Tx = Prisma.TransactionClient;
const KEEP = 'other';

function badField(field: string, message: string): never {
  throw new BadRequestException({ code: 'FIELD_ERROR', field, message });
}
/** A short code from a label: "Abusive to staff" → "abusive_to_staff". */
function codeFor(label: string) {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 20);
  return base.length >= 2 ? base : 'reason';
}

export class StrikeReasonService {
  constructor(private readonly ledger: LedgerService) {}
  private get db() {
    return this.ledger.db;
  }

  /** Active reasons for the Add strike dialog, or all for Fees and rules. */
  async list(who: AuthIdentity, all = false) {
    return this.db.$transaction(async (tx) => {
      await requireStaffPermission(
        tx,
        who.user.id,
        all ? 'fees.manage' : 'buyers.read',
      );
      const rows = await tx.strikeReason.findMany({
        where: all ? {} : { archivedAt: null },
        orderBy: [{ position: 'asc' }, { label: 'asc' }],
        take: 100,
      });
      return strikeReasonListSchema.parse({
        items: rows.map((r) => ({
          code: r.code,
          label: r.label,
          archived: !!r.archivedAt,
        })),
      });
    });
  }

  private audit(
    tx: Tx,
    who: AuthIdentity,
    action: string,
    key: string,
    after: unknown,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: who.user.id,
        action: 'strike_reason.' + action,
        entityType: 'strike-reason-key',
        entityId: key,
        afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
      },
    });
  }
  private async done(tx: Tx, key: string) {
    return !!(await tx.auditLog.findFirst({
      where: { entityType: 'strike-reason-key', entityId: key },
      select: { id: true },
    }));
  }

  async save(who: AuthIdentity, input: unknown) {
    const parsed = strikeReasonSaveSchema.safeParse(input);
    if (!parsed.success)
      badField('label', 'Write a reason of 2 to 60 characters.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, who.user.id, 'fees.manage');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('strike-reasons'))`;
      if (await this.done(tx, v.idempotencyKey))
        return { id: v.code ?? '', message: 'Strike reason saved.' };
      const clash = await tx.strikeReason.findFirst({
        where: {
          archivedAt: null,
          label: { equals: v.label, mode: 'insensitive' },
          ...(v.code ? { code: { not: v.code } } : {}),
        },
        select: { code: true },
      });
      if (clash) badField('label', 'That reason is already on the list.');
      let code = v.code;
      if (code) {
        const row = await tx.strikeReason.findUnique({ where: { code } });
        if (!row) throw new NotFoundException('Reason not found.');
        await tx.strikeReason.update({
          where: { code },
          data: {
            label: v.label,
            archivedAt: null,
            updatedAt: new Date(),
            updatedById: who.user.id,
          },
        });
      } else {
        const base = codeFor(v.label);
        code = base;
        for (
          let n = 2;
          await tx.strikeReason.findUnique({ where: { code } });
          n++
        )
          code = `${base}_${n}`.slice(0, 24);
        const last = await tx.strikeReason.aggregate({
          _max: { position: true },
          where: { code: { not: KEEP } },
        });
        await tx.strikeReason.create({
          data: {
            code,
            label: v.label,
            position: Math.min((last._max.position ?? 0) + 1, 98),
            updatedById: who.user.id,
          },
        });
      }
      await this.audit(tx, who, 'saved', v.idempotencyKey, {
        code,
        label: v.label,
      });
      return { id: code, message: 'Strike reason saved.' };
    });
  }

  async archive(who: AuthIdentity, input: unknown) {
    const parsed = strikeReasonArchiveSchema.safeParse(input);
    if (!parsed.success) badField('form', 'Reload and try again.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, who.user.id, 'fees.manage');
      if (v.code === KEEP)
        throw new ConflictException(
          '“Other” stays on the list so staff can always give a strike.',
        );
      if (await this.done(tx, v.idempotencyKey))
        return { id: v.code, message: 'Strike reason removed.' };
      const row = await tx.strikeReason.findUnique({ where: { code: v.code } });
      if (!row) throw new NotFoundException('Reason not found.');
      await tx.strikeReason.update({
        where: { code: v.code },
        data: {
          archivedAt: new Date(),
          updatedAt: new Date(),
          updatedById: who.user.id,
        },
      });
      await this.audit(tx, who, 'removed', v.idempotencyKey, { code: v.code });
      return {
        id: v.code,
        message: 'Strike reason removed. Strikes already given keep it.',
      };
    });
  }
}
