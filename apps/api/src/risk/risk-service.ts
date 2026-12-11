import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  RISK_RULE_KEYS,
  riskAccountActionSchema,
  riskAccountListInputSchema,
  riskAccountPageSchema,
  riskAccountSchema,
  riskCountsSchema,
  riskFlagListInputSchema,
  riskFlagPageSchema,
  riskFlagResolveSchema,
  riskRuleUpdateSchema,
  riskRulesSchema,
  riskStrikeListInputSchema,
  riskStrikePageSchema,
  riskStrikeRevokeSchema,
  type RiskRuleKey,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission, staffAccess } from '../auth/staff-access';
import { LedgerService } from '../ledger/ledger-service';
import { blocked } from '../lot-setup/lot-setup-base';
import { decryptPii, hashPii } from '../security/pii';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import {
  holdAccountWithdrawals,
  riskRules,
  type Evidence,
} from './risk-engine';

type Tx = Prisma.TransactionClient;
type Cursor = { t: string; id: string };
const encodeCursor = (value: Cursor) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
function decodeCursor(value?: string): Cursor | undefined {
  if (!value) return;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    );
    if (
      parsed &&
      typeof parsed === 'object' &&
      't' in parsed &&
      'id' in parsed &&
      typeof parsed.t === 'string' &&
      typeof parsed.id === 'string' &&
      !Number.isNaN(Date.parse(parsed.t)) &&
      /^[0-9a-f-]{36}$/.test(parsed.id)
    )
      return { t: parsed.t, id: parsed.id };
  } catch {
    /* fall through */
  }
  throw new BadRequestException('Reload the list and try again.');
}
// Staff see enough to recognise a buyer, never the full address.
export function maskEmail(ciphertext: Uint8Array | null) {
  if (!ciphertext) return '';
  try {
    const email = decryptPii(Buffer.from(ciphertext), 'email');
    const [local = '', domain = ''] = email.split('@');
    return local.slice(0, 2) + '***@' + domain;
  } catch {
    return '';
  }
}
const ruleKey = (value: string): RiskRuleKey => {
  const key = RISK_RULE_KEYS.find((k) => k === value);
  if (!key) throw new ConflictException('Unknown risk rule.');
  return key;
};
const person = (u: {
  id: string;
  name: string;
  emailCiphertext: Uint8Array | null;
}) => ({ id: u.id, name: u.name, email: maskEmail(u.emailCiphertext) });
const evidenceOf = (ciphertext: Uint8Array): Evidence => {
  try {
    const value: unknown = JSON.parse(
      decryptPii(Buffer.from(ciphertext), 'risk'),
    );
    return Array.isArray(value)
      ? value.filter(
          (v): v is { label: string; value: string } =>
            !!v &&
            typeof v === 'object' &&
            typeof (v as { label?: unknown }).label === 'string' &&
            typeof (v as { value?: unknown }).value === 'string',
        )
      : [];
  } catch {
    return [];
  }
};
const strikeReason = (value: string) => {
  try {
    return decryptPii(Buffer.from(value, 'base64'), 'audit');
  } catch {
    return 'Reason unavailable';
  }
};
/** Buyers whose name contains the search, or whose email is exactly it. */
function buyerMatch(q: string | undefined): Prisma.UserWhereInput | undefined {
  const text = q?.trim();
  if (!text) return undefined;
  return {
    OR: [
      { name: { contains: text, mode: 'insensitive' } },
      ...(text.includes('@')
        ? [{ emailHash: hashPii(text.toLowerCase(), 'email') }]
        : []),
    ],
  };
}
const userSelect = {
  id: true,
  name: true,
  emailCiphertext: true,
  status: true,
  updatedAt: true,
} as const;

/** Fraud and risk page (owner decisions 2026-11-30). */
export class RiskService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly staff: Pick<StaffAdminService, 'mutation'>,
    /** Bid eligibility fence: required before strike changes. */
    private readonly fence: (
      tx: Tx,
      userId: string,
    ) => Promise<void> = async () => {},
  ) {}

  /** Revokes one active strike (2026-11-30). Reactivation stays a separate step. */
  async revokeStrike(who: AuthIdentity, input: unknown) {
    const v = riskStrikeRevokeSchema.parse(input);
    return this.staff.mutation(
      who,
      { idempotencyKey: v.idempotencyKey, reason: v.note, id: v.id },
      'buyers.manage',
      'risk_strike_revoked',
      async (tx) => {
        const strike = await tx.strike.findUnique({ where: { id: v.id } });
        if (!strike) throw new NotFoundException();
        await this.fence(tx, strike.userId);
        const done = await tx.strike.updateMany({
          where: { id: v.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (!done.count)
          throw new ConflictException('This strike was already revoked.');
        return {
          id: v.id,
          message:
            'Strike revoked. A suspended buyer stays suspended until you reactivate them.',
        };
      },
      async (tx, id) =>
        tx.strike.findUnique({
          where: { id },
          select: { id: true, userId: true, revokedAt: true },
        }),
    );
  }

  private read<T>(actorId: string, work: (tx: Tx) => Promise<T>) {
    return this.ledger.db.$transaction(async (tx) => {
      await requireStaffPermission(tx, actorId, 'risk.read');
      return work(tx);
    });
  }

  async rules(actorId: string) {
    return this.read(actorId, async (tx) => {
      const rules = await riskRules(tx);
      const rows = await tx.riskRule.findMany({
        include: { updatedBy: { select: { name: true } } },
      });
      return riskRulesSchema.parse({
        items: RISK_RULE_KEYS.map((key) => {
          const row = rows.find((r) => r.key === key);
          return {
            ...rules[key],
            revision: row?.revision ?? 0,
            updatedAt: (row?.updatedAt ?? new Date(0)).toISOString(),
            updatedBy: row?.updatedBy?.name ?? null,
          };
        }),
      });
    });
  }

  async updateRule(who: AuthIdentity, input: unknown) {
    const v = riskRuleUpdateSchema.parse(input);
    return this.staff.mutation(
      who,
      { idempotencyKey: v.idempotencyKey, reason: v.reason },
      'risk.manage',
      'risk_rule_updated',
      async (tx) => {
        const { permissions } = await staffAccess(tx, who.user.id);
        if (!permissions.includes('risk.rules'))
          throw new ForbiddenException(
            'Your account does not have permission to change risk rules.',
          );
        await tx.$queryRaw`SELECT key FROM risk_rules WHERE key=${v.key} FOR UPDATE`;
        const row = await tx.riskRule.findUnique({ where: { key: v.key } });
        if (!row) throw new NotFoundException();
        if (row.revision !== v.expectedRevision)
          throw new ConflictException(
            'This rule changed. Reload before saving.',
          );
        await tx.riskRule.update({
          where: { key: v.key },
          data: {
            enabled: v.enabled,
            severity: v.severity,
            action: v.action,
            params: v.params,
            revision: { increment: 1 },
            updatedAt: new Date(),
            updatedById: who.user.id,
          },
        });
        return { id: v.idempotencyKey, message: 'Rule saved.' };
      },
      async (tx) => tx.riskRule.findUnique({ where: { key: v.key } }),
    );
  }

  async flags(actorId: string, input: unknown) {
    const v = riskFlagListInputSchema.parse(input);
    const cursor = decodeCursor(v.cursor);
    return this.read(actorId, async (tx) => {
      const rows = await tx.riskFlag.findMany({
        where: {
          status: v.status,
          ...(buyerMatch(v.q) ? { user: buyerMatch(v.q) } : {}),
          ...(v.severity ? { severity: v.severity } : {}),
          ...(v.rule ? { ruleKey: v.rule } : {}),
          ...(v.userId ? { userId: v.userId } : {}),
          ...(cursor
            ? {
                OR: [
                  { createdAt: { lt: new Date(cursor.t) } },
                  { createdAt: new Date(cursor.t), id: { lt: cursor.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: v.limit + 1,
        include: {
          user: { select: userSelect },
          resolvedBy: { select: { name: true } },
        },
      });
      const page = rows.slice(0, v.limit);
      const items = await this.flagViews(tx, page);
      const last = page.at(-1);
      return riskFlagPageSchema.parse({
        items,
        nextCursor:
          rows.length > v.limit && last
            ? encodeCursor({ t: last.createdAt.toISOString(), id: last.id })
            : null,
      });
    });
  }

  private async flagViews(
    tx: Tx,
    rows: Prisma.RiskFlagGetPayload<{
      include: {
        user: { select: typeof userSelect };
        resolvedBy: { select: { name: true } };
      };
    }>[],
  ) {
    const relatedIds = [...new Set(rows.flatMap((r) => r.relatedUserIds))];
    const related = relatedIds.length
      ? await tx.user.findMany({
          where: { id: { in: relatedIds } },
          select: userSelect,
        })
      : [];
    return rows.map((r) => ({
      id: r.id,
      buyer: {
        ...person(r.user),
        status: r.user.status,
        updatedAt: r.user.updatedAt.toISOString(),
      },
      ruleKey: ruleKey(r.ruleKey),
      severity: r.severity,
      status: r.status,
      autoAction: r.autoAction,
      related: r.relatedUserIds.flatMap((id) => {
        const u = related.find((x) => x.id === id);
        return u ? [person(u)] : [];
      }),
      evidence: evidenceOf(r.evidenceCiphertext),
      withdrawalId: r.withdrawalId,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy?.name ?? null,
      note: r.resolutionNote,
    }));
  }

  private async accountRows(tx: Tx, userIds: string[]) {
    if (!userIds.length) return [];
    const [users, states, strikes, flags] = await Promise.all([
      tx.user.findMany({ where: { id: { in: userIds } }, select: userSelect }),
      tx.riskAccountState.findMany({
        where: { userId: { in: userIds } },
        include: { watchedBy: { select: { name: true } } },
      }),
      tx.strike.groupBy({
        by: ['userId'],
        where: { userId: { in: userIds }, revokedAt: null },
        _count: { _all: true },
      }),
      tx.riskFlag.groupBy({
        by: ['userId'],
        where: { userId: { in: userIds } },
        _max: { createdAt: true },
      }),
    ]);
    const open = await tx.riskFlag.groupBy({
      by: ['userId'],
      where: { userId: { in: userIds }, status: 'open' },
      _count: { _all: true },
    });
    return userIds.flatMap((id) => {
      const u = users.find((x) => x.id === id);
      if (!u) return [];
      const s = states.find((x) => x.userId === id);
      return [
        {
          buyer: {
            ...person(u),
            status: u.status,
            updatedAt: u.updatedAt.toISOString(),
          },
          watchedAt: s?.watchedAt?.toISOString() ?? null,
          watchedBy: s?.watchedBy?.name ?? null,
          watchNote: s?.watchNote ?? null,
          withdrawalsHeldAt: s?.withdrawalsHeldAt?.toISOString() ?? null,
          withdrawalsHeldReason: s?.withdrawalsHeldReason ?? null,
          suspendedByRule: s?.suspendedByRule
            ? ruleKey(s.suspendedByRule)
            : null,
          activeStrikes: strikes.find((x) => x.userId === id)?._count._all ?? 0,
          openFlags: open.find((x) => x.userId === id)?._count._all ?? 0,
          lastFlagAt:
            flags.find((x) => x.userId === id)?._max.createdAt?.toISOString() ??
            null,
        },
      ];
    });
  }

  async accounts(actorId: string, input: unknown) {
    const v = riskAccountListInputSchema.parse(input);
    const cursor = decodeCursor(v.cursor);
    return this.read(actorId, async (tx) => {
      const after = (field: string) =>
        cursor
          ? {
              OR: [
                { [field]: { lt: new Date(cursor.t) } },
                {
                  [field]: new Date(cursor.t),
                  [v.view === 'suspended' ? 'id' : 'userId']: {
                    lt: cursor.id,
                  },
                },
              ],
            }
          : {};
      let ids: { id: string; t: Date }[];
      if (v.view === 'suspended') {
        const rows = await tx.user.findMany({
          where: {
            role: 'buyer',
            status: 'suspended',
            archivedAt: null,
            ...(buyerMatch(v.q) ? { AND: [buyerMatch(v.q) ?? {}] } : {}),
            ...after('updatedAt'),
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
          take: v.limit + 1,
          select: { id: true, updatedAt: true },
        });
        ids = rows.map((r) => ({ id: r.id, t: r.updatedAt }));
      } else {
        const field = v.view === 'watched' ? 'watchedAt' : 'withdrawalsHeldAt';
        const rows = await tx.riskAccountState.findMany({
          where: {
            [field]: { not: null },
            ...(buyerMatch(v.q) ? { user: buyerMatch(v.q) } : {}),
            ...after(field),
          },
          orderBy: [{ [field]: 'desc' }, { userId: 'desc' }],
          take: v.limit + 1,
          select: { userId: true, watchedAt: true, withdrawalsHeldAt: true },
        });
        ids = rows.flatMap((r) => {
          const t = v.view === 'watched' ? r.watchedAt : r.withdrawalsHeldAt;
          return t ? [{ id: r.userId, t }] : [];
        });
      }
      const page = ids.slice(0, v.limit);
      const last = page.at(-1);
      return riskAccountPageSchema.parse({
        items: await this.accountRows(
          tx,
          page.map((r) => r.id),
        ),
        nextCursor:
          ids.length > v.limit && last
            ? encodeCursor({ t: last.t.toISOString(), id: last.id })
            : null,
      });
    });
  }

  async strikes(actorId: string, input: unknown) {
    const v = riskStrikeListInputSchema.parse(input);
    const cursor = decodeCursor(v.cursor);
    return this.read(actorId, async (tx) => {
      const rows = await tx.strike.findMany({
        where: {
          ...(buyerMatch(v.q) ? { user: buyerMatch(v.q) } : {}),
          ...(cursor
            ? {
                OR: [
                  { createdAt: { lt: new Date(cursor.t) } },
                  { createdAt: new Date(cursor.t), id: { lt: cursor.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: v.limit + 1,
        include: {
          user: { select: userSelect },
          issuedBy: { select: { name: true } },
        },
      });
      const page = rows.slice(0, v.limit);
      const last = page.at(-1);
      return riskStrikePageSchema.parse({
        items: page.map((s) => ({
          id: s.id,
          buyer: person(s.user),
          reason: strikeReason(s.reason),
          issuedBy: s.issuedBy?.name ?? null,
          createdAt: s.createdAt.toISOString(),
          revokedAt: s.revokedAt?.toISOString() ?? null,
        })),
        nextCursor:
          rows.length > v.limit && last
            ? encodeCursor({ t: last.createdAt.toISOString(), id: last.id })
            : null,
      });
    });
  }

  async account(actorId: string, userId: string) {
    return this.read(actorId, async (tx) => {
      const [row] = await this.accountRows(tx, [userId]);
      if (!row) throw new NotFoundException();
      // Linked accounts: other buyers who signed in on the same device.
      const linked = await tx.$queryRaw<{ user_id: string }[]>`
        SELECT DISTINCT other.user_id FROM auth_sessions mine
        JOIN auth_sessions other ON other.device_hash = mine.device_hash
          AND other.user_id <> mine.user_id
        JOIN users u ON u.id = other.user_id AND u.role = 'buyer'
        WHERE mine.user_id = ${userId}::uuid
        LIMIT 20`;
      const linkedUsers = linked.length
        ? await tx.user.findMany({
            where: { id: { in: linked.map((l) => l.user_id) } },
            select: userSelect,
          })
        : [];
      const flags = await tx.riskFlag.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
        include: {
          user: { select: userSelect },
          resolvedBy: { select: { name: true } },
        },
      });
      const strikes = await tx.strike.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
        include: {
          user: { select: userSelect },
          issuedBy: { select: { name: true } },
        },
      });
      return riskAccountSchema.parse({
        ...row,
        linked: linkedUsers.map((u) => ({ ...person(u), status: u.status })),
        flags: await this.flagViews(tx, flags),
        strikes: strikes.map((s) => ({
          id: s.id,
          buyer: person(s.user),
          reason: strikeReason(s.reason),
          issuedBy: s.issuedBy?.name ?? null,
          createdAt: s.createdAt.toISOString(),
          revokedAt: s.revokedAt?.toISOString() ?? null,
        })),
      });
    });
  }

  async counts(actorId: string) {
    return this.read(actorId, async (tx) => {
      const [openFlags, openHigh, watched, held, suspended] = await Promise.all(
        [
          tx.riskFlag.count({ where: { status: 'open' } }),
          tx.riskFlag.count({ where: { status: 'open', severity: 'high' } }),
          tx.riskAccountState.count({ where: { watchedAt: { not: null } } }),
          tx.riskAccountState.count({
            where: { withdrawalsHeldAt: { not: null } },
          }),
          tx.user.count({
            where: { role: 'buyer', status: 'suspended', archivedAt: null },
          }),
        ],
      );
      return riskCountsSchema.parse({
        openFlags,
        openHigh,
        watched,
        suspended,
        held,
      });
    });
  }

  async resolveFlag(who: AuthIdentity, input: unknown) {
    const v = riskFlagResolveSchema.parse(input);
    return this.staff.mutation(
      who,
      { idempotencyKey: v.idempotencyKey, reason: v.note, id: v.id },
      'risk.manage',
      'risk_flag_' + v.decision,
      async (tx) => {
        const done = await tx.riskFlag.updateMany({
          where: { id: v.id, status: 'open' },
          data: {
            status: v.decision,
            resolvedAt: new Date(),
            resolvedById: who.user.id,
            resolutionNote: v.note,
          },
        });
        if (!done.count) {
          if (!(await tx.riskFlag.findUnique({ where: { id: v.id } })))
            throw new NotFoundException();
          throw new ConflictException('This flag was already reviewed.');
        }
        return {
          id: v.id,
          message:
            v.decision === 'dismissed' ? 'Flag dismissed.' : 'Flag closed.',
        };
      },
      async (tx, id) =>
        tx.riskFlag.findUnique({
          where: { id },
          select: { id: true, status: true, ruleKey: true, userId: true },
        }),
    );
  }

  async accountAction(who: AuthIdentity, input: unknown) {
    const v = riskAccountActionSchema.parse(input);
    return this.staff.mutation(
      who,
      { idempotencyKey: v.idempotencyKey, reason: v.note, id: v.userId },
      'risk.manage',
      'risk_account_' + v.operation,
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { id: v.userId },
          select: { role: true },
        });
        if (!user || user.role !== 'buyer') throw new NotFoundException();
        await tx.$queryRaw`SELECT id FROM users WHERE id=${v.userId}::uuid FOR UPDATE`;
        // Under the row lock: a stale pop-up or a second tab can't repeat a
        // change and reset its time, reason or audit trail (2026-12-03).
        const state = await tx.riskAccountState.findUnique({
          where: { userId: v.userId },
          select: { watchedAt: true, withdrawalsHeldAt: true },
        });
        const held = !!state?.withdrawalsHeldAt,
          watched = !!state?.watchedAt;
        const noop =
          v.operation === 'hold_withdrawals' && held
            ? 'Withdrawals are already on hold for this account.'
            : v.operation === 'release_hold' && !held
              ? 'Withdrawals aren’t on hold for this account.'
              : v.operation === 'watch' && watched
                ? 'This account is already watched.'
                : v.operation === 'unwatch' && !watched
                  ? 'This account isn’t watched.'
                  : undefined;
        if (noop) throw blocked(noop);
        const now = new Date();
        if (v.operation === 'hold_withdrawals')
          await holdAccountWithdrawals(tx, v.userId, v.note, null);
        else
          await tx.riskAccountState.upsert({
            where: { userId: v.userId },
            create: {
              userId: v.userId,
              ...(v.operation === 'watch'
                ? {
                    watchedAt: now,
                    watchedById: who.user.id,
                    watchNote: v.note,
                  }
                : {}),
            },
            update: {
              updatedAt: now,
              ...(v.operation === 'watch'
                ? {
                    watchedAt: now,
                    watchedById: who.user.id,
                    watchNote: v.note,
                  }
                : v.operation === 'unwatch'
                  ? { watchedAt: null, watchedById: null, watchNote: null }
                  : {
                      withdrawalsHeldAt: null,
                      withdrawalsHeldReason: null,
                      withdrawalsHeldFlagId: null,
                    }),
            },
          });
        return {
          id: v.userId,
          message:
            v.operation === 'watch'
              ? 'Account added to Watched.'
              : v.operation === 'unwatch'
                ? 'Account removed from Watched.'
                : v.operation === 'hold_withdrawals'
                  ? 'Withdrawals are on hold for this account.'
                  : 'Withdrawal hold released. Withdrawals already waiting still need finance review.',
        };
      },
      async (tx, id) =>
        tx.riskAccountState.findUnique({ where: { userId: id } }),
    );
  }
}
