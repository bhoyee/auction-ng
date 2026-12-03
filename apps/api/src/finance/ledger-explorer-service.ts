import { BadRequestException } from '@nestjs/common';
import {
  fromLedgerKobo,
  formatBuyerNumber,
  lagosDayRange,
  ledgerAccountLabel,
  ledgerLabel,
  ledgerPageSchema,
  ledgerQuerySchema,
  parseBuyerNumber,
  type LedgerPage,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import { Prisma } from '../generated/prisma/client';
import { LotSetupBase, parseInput, type Tx } from '../lot-setup/lot-setup-base';
import { topupKey } from '../reconciliation/collect';

// Ledger explorer (Finance part 4b, 2026-12-03). Read-only: newest ledger
// transactions first with their double-entry lines, a fixed number of
// queries per page, and buyer names only (no contact details).

const sql = Prisma.sql;
const join = Prisma.join;
const n = (v: bigint) => (v < 0n ? -fromLedgerKobo(-v) : fromLedgerKobo(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = {
  id: string;
  created_at: Date;
  reference: string;
  type: string;
  operation: string | null;
  amount_kobo: bigint | null;
  available_delta_kobo: bigint | null;
  held_delta_kobo: bigint | null;
  wallet_id: string | null;
};

const cursorOf = (r: Row) =>
  Buffer.from(`${r.created_at.toISOString()}|${r.id}`).toString('base64url');
function readCursor(cursor: string) {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()) || !id || !UUID.test(id))
    return null;
  return { at: when, id };
}

export class LedgerExplorerService extends LotSetupBase {
  /** A buyer number or ID → their wallet, if they have one. */
  private async buyerWallet(tx: Tx, value: string) {
    const number = parseBuyerNumber(value);
    const rows = number
      ? await tx.$queryRaw<{ wallet: string; name: string; num: bigint }[]>`
          SELECT w.id AS wallet, u.name, u.buyer_number AS num
          FROM users u JOIN wallets w ON w.user_id = u.id
          WHERE u.buyer_number = ${number}`
      : UUID.test(value)
        ? await tx.$queryRaw<
            { wallet: string; name: string; num: bigint | null }[]
          >`
          SELECT w.id AS wallet, u.name, u.buyer_number AS num
          FROM users u JOIN wallets w ON w.user_id = u.id
          WHERE u.id = ${value}::uuid OR w.id = ${value}::uuid
          LIMIT 1`
        : [];
    const [hit] = rows;
    return hit
      ? {
          wallet: hit.wallet,
          label: `${hit.name}${hit.num !== null ? ` (${formatBuyerNumber(hit.num)})` : ''}`,
        }
      : null;
  }

  /**
   * The ledger references a typed reference stands for: itself, and for a
   * Paystack, Buy Now or withdrawal reference the keys our ledger used.
   */
  private async references(tx: Tx, value: string) {
    const refs = new Set([value]);
    if (!value.includes(':')) refs.add(topupKey(value));
    if (value.startsWith('wd_')) {
      const [w] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM withdrawals WHERE reference = ${value}`;
      if (w)
        for (const step of [
          'hold',
          'release',
          'pay',
          'fee',
          'reverse',
          'reject',
          'cancel',
        ])
          refs.add(`withdraw:${step}:${w.id}`);
    }
    if (value.startsWith('auction-buy-')) {
      const [p] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM purchases WHERE provider_ref = ${value}`;
      if (p) {
        refs.add(`purchase:credit:${p.id}`);
        refs.add(`purchase:debit:${p.id}`);
      }
    }
    return [...refs];
  }

  async list(who: AuthIdentity, input: unknown): Promise<LedgerPage> {
    const v = parseInput(ledgerQuerySchema, input);
    const cursor = v.cursor ? readCursor(v.cursor) : null;
    if (v.cursor && !cursor)
      throw new BadRequestException(
        'This page link is out of date. Start from the first page.',
      );
    return this.db.$transaction(
      async (tx) => {
        await this.staff.actor(tx, who, 'finance.read');
        const { permissions } = await staffAccess(tx, who.user.id);
        const [snapshot] = await tx.$queryRaw<{ metricsAt: Date | null }[]>`
          SELECT metrics_at AS "metricsAt" FROM analytics_snapshots WHERE id = 1`;
        const [float] = snapshot?.metricsAt
          ? await tx.$queryRaw<{ available: bigint; held: bigint }[]>`
              SELECT available, held FROM finance_wallet_float WHERE id = 1`
          : [];
        const base = {
          float: {
            availableKobo: n(float?.available ?? 0n),
            heldKobo: n(float?.held ?? 0n),
            updatedAt: snapshot?.metricsAt?.toISOString() ?? null,
          },
          canOpenBuyers: (permissions as string[]).includes('buyers.read'),
        };

        const where: Prisma.Sql[] = [];
        let buyerLabel: string | null = null;
        if (v.buyer) {
          const found = await this.buyerWallet(tx, v.buyer);
          if (!found)
            return ledgerPageSchema.parse({
              ...base,
              items: [],
              nextCursor: null,
              matched: { buyer: null, reference: null },
            });
          buyerLabel = found.label;
          where.push(sql`t.wallet_id = ${found.wallet}::uuid`);
        }
        if (v.reference) {
          const refs = await this.references(tx, v.reference);
          where.push(sql`t.reference IN (${join(refs)})`);
        }
        if (v.operation) where.push(sql`t.operation = ${v.operation}`);
        if (v.from)
          where.push(sql`t.created_at >= ${lagosDayRange(v.from).from}`);
        if (v.to) where.push(sql`t.created_at < ${lagosDayRange(v.to).to}`);
        if (cursor)
          where.push(
            sql`(t.created_at, t.id) < (${cursor.at}, ${cursor.id}::uuid)`,
          );
        const rows = await tx.$queryRaw<Row[]>`
          SELECT t.id, t.created_at, t.reference, t.type, t.operation,
            t.amount_kobo, t.available_delta_kobo, t.held_delta_kobo, t.wallet_id
          FROM ledger_transactions t
          ${where.length ? sql`WHERE ${join(where, ' AND ')}` : Prisma.empty}
          ORDER BY t.created_at DESC, t.id DESC
          LIMIT ${v.limit + 1}`;
        const page = rows.slice(0, v.limit);
        const ids = page.map((r) => r.id);
        const wallets = [
          ...new Set(page.map((r) => r.wallet_id).filter((w) => w !== null)),
        ];
        const [entries, owners] = await Promise.all([
          ids.length
            ? tx.$queryRaw<
                {
                  transaction_id: string;
                  side: string;
                  amount_kobo: bigint;
                  kind: string;
                  code: string;
                }[]
              >`
                SELECT e.transaction_id, e.side, e.amount_kobo, a.kind, a.code
                FROM ledger_entries e
                JOIN ledger_accounts a ON a.id = e.account_id
                WHERE e.transaction_id IN (${join(ids.map((id) => sql`${id}::uuid`))})
                ORDER BY e.side DESC, e.id`
            : [],
          wallets.length
            ? tx.$queryRaw<
                {
                  wallet: string;
                  id: string;
                  name: string;
                  num: bigint | null;
                }[]
              >`
                SELECT w.id AS wallet, u.id, u.name, u.buyer_number AS num
                FROM wallets w JOIN users u ON u.id = w.user_id
                WHERE w.id IN (${join(wallets.map((id) => sql`${id}::uuid`))})`
            : [],
        ]);
        const lines = new Map<string, typeof entries>();
        for (const e of entries)
          lines.set(e.transaction_id, [
            ...(lines.get(e.transaction_id) ?? []),
            e,
          ]);
        const owner = new Map(owners.map((o) => [o.wallet, o]));
        const last = page.at(-1);
        return ledgerPageSchema.parse({
          ...base,
          items: page.map((r) => {
            const o = r.wallet_id ? owner.get(r.wallet_id) : undefined;
            return {
              id: r.id,
              at: r.created_at.toISOString(),
              label: ledgerLabel(r),
              operation: r.operation,
              reference: r.reference,
              amountKobo: r.amount_kobo === null ? null : n(r.amount_kobo),
              availableDeltaKobo:
                r.available_delta_kobo === null
                  ? null
                  : n(r.available_delta_kobo),
              heldDeltaKobo:
                r.held_delta_kobo === null ? null : n(r.held_delta_kobo),
              buyer: o
                ? { id: o.id, name: o.name, number: formatBuyerNumber(o.num) }
                : null,
              lines: (lines.get(r.id) ?? []).slice(0, 20).map((e) => ({
                account: ledgerAccountLabel(e),
                side: e.side === 'credit' ? 'credit' : 'debit',
                amountKobo: n(e.amount_kobo),
              })),
            };
          }),
          nextCursor: rows.length > v.limit && last ? cursorOf(last) : null,
          matched: { buyer: buyerLabel, reference: v.reference ?? null },
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
