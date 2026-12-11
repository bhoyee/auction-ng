import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  LEDGER_COUNT_CAP,
  formatBuyerNumber,
  formatNaira,
  fromLedgerKobo,
  lagosDayRange,
  ledgerAccountLabel,
  ledgerEntrySchema,
  ledgerIntegritySchema,
  ledgerKinds,
  ledgerMakerLabels,
  ledgerMakers,
  ledgerNumber,
  ledgerPageSchema,
  ledgerQuerySchema,
  ledgerSummarySchema,
  maskAccountNumber,
  parseBuyerNumber,
  shiftLagosDay,
  walletEntriesQuerySchema,
  walletNumber,
  walletPageSchema,
  type LedgerEntry,
  type LedgerKind,
  type LedgerLink,
  type LedgerMaker,
  type LedgerPage,
  type LedgerPeriod,
  type LedgerRow,
  type LedgerSummary,
  type WalletPage,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import { Prisma } from '../generated/prisma/client';
import { LotSetupBase, parseInput, type Tx } from '../lot-setup/lot-setup-base';
import { decryptPii } from '../security/pii';
import { details as bankDetails } from '../withdrawals/withdrawal-bank-details';

// Finance › Wallets and ledger and one buyer's wallet (owner mockups,
// 2026-12-03). Read-only: everything here reads ledger_journals (written by
// the ledger service with each journal), wallet_balances and the float
// snapshot, with a fixed number of queries per page. Nothing sums the
// whole ledger at request time.

const sql = Prisma.sql;
const join = Prisma.join;
const n = (v: bigint) => (v < 0n ? -fromLedgerKobo(-v) : fromLedgerKobo(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 50;
const uuids = (ids: Iterable<string>) =>
  join([...new Set(ids)].map((id) => sql`${id}::uuid`));

type Journal = {
  seq: bigint;
  id: string;
  wallet_id: string | null;
  created_at: Date;
  kind: string;
  made_by: string;
  subject_id: string | null;
  amount_kobo: bigint;
  available_after_kobo: bigint | null;
  held_after_kobo: bigint | null;
  reference: string;
  operation: string | null;
  hold_id: string | null;
  idempotency_key: string;
  source_transaction_id: string | null;
};
const journalColumns = sql`j.seq, j.transaction_id AS id, j.wallet_id,
  j.created_at, j.kind, j.made_by, j.subject_id, j.amount_kobo,
  j.available_after_kobo, j.held_after_kobo, t.reference, t.operation,
  t.hold_id, t.idempotency_key, t.source_transaction_id`;

const asKind = (v: string): LedgerKind =>
  ledgerKinds.find((k) => k === v) ?? 'correction';
const asMaker = (v: string): LedgerMaker =>
  ledgerMakers.find((k) => k === v) ?? 'system';
/** "Tunde Adebayo" → "Tunde A." */
const shortName = (name: string) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last.charAt(0)}.` : (first ?? 'Staff');
};

const cursor = {
  write: (seq: bigint) => Buffer.from(String(seq)).toString('base64url'),
  read(value: string) {
    const raw = Buffer.from(value, 'base64url').toString();
    if (!/^\d{1,18}$/.test(raw))
      throw new BadRequestException(
        'This page link is out of date. Start from the newest entries.',
      );
    return BigInt(raw);
  },
};

const lagosToday = () =>
  new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const shortDay = (day: string) =>
  new Date(day + 'T12:00:00.000Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Lagos',
  });
/** The Lagos-day window a period covers, and how to say it. */
function window(period: LedgerPeriod, from?: string, to?: string) {
  const today = lagosToday();
  const range = (a: string, b: string) => ({
    from: lagosDayRange(a).from,
    to: lagosDayRange(b).to,
  });
  switch (period) {
    case 'today':
      return { ...range(today, today), label: 'today' };
    case 'yesterday': {
      const d = shiftLagosDay(today, -1);
      return { ...range(d, d), label: 'yesterday' };
    }
    case '7d':
      return {
        ...range(shiftLagosDay(today, -6), today),
        label: 'in the last 7 days',
      };
    case '30d':
      return {
        ...range(shiftLagosDay(today, -29), today),
        label: 'in the last 30 days',
      };
    case 'custom':
      if (!from || !to) throw new BadRequestException('Choose the dates.');
      return {
        ...range(from, to),
        label:
          from === to
            ? `on ${shortDay(from)}`
            : `from ${shortDay(from)} to ${shortDay(to)}`,
      };
    default:
      return { from: null, to: null, label: 'in total' };
  }
}

export class WalletLedgerService extends LotSetupBase {
  /** finance.read sees everything; wallets.read sees one wallet's page. */
  private async access(tx: Tx, who: AuthIdentity, need: 'finance' | 'wallet') {
    const { permissions } = await staffAccess(tx, who.user.id);
    const finance = permissions.includes('finance.read');
    if (
      need === 'finance'
        ? !finance
        : !finance && !permissions.includes('wallets.read')
    )
      throw new ForbiddenException(
        need === 'finance'
          ? 'Your account does not have permission to view the ledger.'
          : 'Your account does not have permission to view wallets.',
      );
    await this.staff.actor(tx, who, finance ? 'finance.read' : 'wallets.read');
    return {
      finance,
      freeze: permissions.includes('wallets.freeze'),
      checks: permissions.includes('ledger.check'),
      buyers: permissions.includes('buyers.read'),
    };
  }

  async summary(who: AuthIdentity): Promise<LedgerSummary> {
    return this.db.$transaction(async (tx) => {
      const me = await this.access(tx, who, 'finance');
      const [float] = await tx.$queryRaw<
        {
          available_kobo: bigint;
          held_kobo: bigint;
          wallets_total: number;
          wallets_with_money: number;
          refreshed_at: Date;
        }[]
      >`SELECT available_kobo, held_kobo, wallets_total, wallets_with_money, refreshed_at FROM ledger_float WHERE id = 1`;
      // Before the first minute's snapshot, read the cached balances once.
      const live = float
        ? null
        : (
            await tx.$queryRaw<
              {
                available: bigint;
                held: bigint;
                total: bigint;
                funded: bigint;
              }[]
            >`SELECT coalesce(sum(available_kobo), 0)::bigint AS available, coalesce(sum(held_kobo), 0)::bigint AS held, count(*)::bigint AS total, count(*) FILTER (WHERE available_kobo + held_kobo > 0)::bigint AS funded FROM wallet_balances`
          )[0];
      const integrity = await this.latestRun(tx);
      return ledgerSummarySchema.parse({
        float: {
          availableKobo: n(float?.available_kobo ?? live?.available ?? 0n),
          heldKobo: n(float?.held_kobo ?? live?.held ?? 0n),
          updatedAt: (float?.refreshed_at ?? new Date()).toISOString(),
        },
        wallets: {
          withMoney: float?.wallets_with_money ?? Number(live?.funded ?? 0n),
          total: float?.wallets_total ?? Number(live?.total ?? 0n),
        },
        integrity,
        canRunChecks: me.checks,
        canExport: me.finance,
      });
    });
  }

  private async latestRun(tx: Tx) {
    const [run] = await tx.$queryRaw<
      { ok: boolean; checks: unknown; finished_at: Date }[]
    >`SELECT ok, checks, finished_at FROM ledger_integrity_runs ORDER BY finished_at DESC LIMIT 1`;
    if (!run) return null;
    const parsed = ledgerIntegritySchema.safeParse({
      ok: run.ok,
      at: run.finished_at.toISOString(),
      checks: run.checks,
    });
    return parsed.success ? parsed.data : null;
  }

  /** A search term → the filter it stands for. */
  private async search(tx: Tx, raw: string) {
    const q = raw.trim();
    const le = /^le-?(\d{1,18})$/i.exec(q);
    if (le?.[1])
      return {
        where: sql`j.seq = ${BigInt(le[1])}`,
        matched: `Entry ${ledgerNumber(BigInt(le[1]))}`,
      };
    if (UUID.test(q)) {
      const [hit] = await tx.$queryRaw<
        { wallet: string | null; tx: boolean }[]
      >`
        SELECT w.id AS wallet, false AS tx FROM wallets w WHERE w.id = ${q}::uuid OR w.user_id = ${q}::uuid
        UNION ALL SELECT NULL, true FROM ledger_transactions WHERE id = ${q}::uuid
        LIMIT 1`;
      if (hit?.tx)
        return {
          where: sql`j.transaction_id = ${q}::uuid`,
          matched: 'That entry',
        };
      if (hit?.wallet)
        return {
          where: sql`j.wallet_id = ${hit.wallet}::uuid`,
          matched: 'That wallet',
        };
      return { where: sql`false`, matched: 'Nothing has that ID' };
    }
    const number = parseBuyerNumber(q.replace(/^w-?/i, 'B-'));
    if (number && /^[bw]-?\d+$|^\d+$/i.test(q)) {
      const rows = await tx.$queryRaw<{ wallet: string; name: string }[]>`
        SELECT w.id AS wallet, u.name FROM users u JOIN wallets w ON w.user_id = u.id
        WHERE u.buyer_number = ${number}`;
      const hit = rows[0];
      return hit
        ? {
            where: sql`j.wallet_id = ${hit.wallet}::uuid`,
            matched: `${hit.name}'s wallet`,
          }
        : { where: sql`false`, matched: 'No buyer has that number' };
    }
    // References: exact ledger reference, Paystack, withdrawal, Buy Now,
    // invoice or lot number. Each resolves to the records the entries belong
    // to, so nothing scans the ledger.
    const subjects = new Set<string>();
    const holds = new Set<string>();
    const refs = new Set<string>([
      q,
      `paystack:${createHash('sha256').update(q).digest('hex')}`,
    ]);
    const [withdrawal] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM withdrawals WHERE reference = ${q} LIMIT 1`;
    if (withdrawal) subjects.add(withdrawal.id);
    const [purchase] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM purchases WHERE provider_ref = ${q} LIMIT 1`;
    if (purchase) subjects.add(purchase.id);
    const lots = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM lots WHERE lot_number = ${q.toUpperCase()}
      UNION SELECT il.lot_id FROM invoices i JOIN invoice_lines il ON il.invoice_id = i.id
        WHERE i.number = ${q.toUpperCase()}`;
    if (lots.length) {
      for (const l of lots) subjects.add(l.id);
      const intents = await tx.$queryRaw<{ hold_id: string }[]>`
        SELECT hold_id FROM bid_funding_intents
        WHERE lot_id IN (${uuids(lots.map((l) => l.id))}) AND hold_id IS NOT NULL
        LIMIT 2000`;
      for (const i of intents) holds.add(i.hold_id);
      const refunds = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM refund_requests r JOIN invoices i ON i.id = r.invoice_id
        WHERE i.number = ${q.toUpperCase()} LIMIT 200`;
      for (const r of refunds) subjects.add(r.id);
    }
    const parts = [sql`t.reference IN (${join([...refs])})`];
    if (subjects.size) parts.push(sql`j.subject_id IN (${uuids(subjects)})`);
    if (holds.size) parts.push(sql`t.hold_id IN (${uuids(holds)})`);
    // Otherwise a buyer's name (through the users table first).
    if (!subjects.size && !holds.size && q.length >= 2) {
      const wallets = await tx.$queryRaw<{ wallet: string }[]>`
        SELECT w.id AS wallet FROM users u JOIN wallets w ON w.user_id = u.id
        WHERE u.role = 'buyer' AND u.name ILIKE ${'%' + q.replace(/[%_\\]/g, '\\$&') + '%'}
        ORDER BY u.name LIMIT 50`;
      if (wallets.length)
        parts.push(
          sql`j.wallet_id IN (${uuids(wallets.map((w) => w.wallet))})`,
        );
    }
    return {
      where: sql`(${join(parts, ' OR ')})`,
      matched: subjects.size || holds.size ? `Entries for ${q}` : null,
    };
  }

  /** One page of journals, newest first, plus the period's count. */
  private async page(
    tx: Tx,
    filters: Prisma.Sql[],
    input: { cursor?: string; dir: 'older' | 'newer' },
    period: string,
    matched: string | null,
  ): Promise<LedgerPage> {
    const at = input.cursor ? cursor.read(input.cursor) : null;
    const where = [...filters];
    if (at !== null)
      where.push(
        input.dir === 'older' ? sql`j.seq < ${at}` : sql`j.seq > ${at}`,
      );
    const clause = where.length
      ? sql`WHERE ${join(where, ' AND ')}`
      : Prisma.empty;
    const rows = await tx.$queryRaw<Journal[]>`
      SELECT ${journalColumns}
      FROM ledger_journals j JOIN ledger_transactions t ON t.id = j.transaction_id
      ${clause}
      ORDER BY j.seq ${input.dir === 'newer' && at !== null ? sql`ASC` : sql`DESC`}
      LIMIT ${PAGE + 1}`;
    const more = rows.length > PAGE;
    const list = rows.slice(0, PAGE);
    if (input.dir === 'newer' && at !== null) list.reverse();
    const countWhere = filters.length
      ? sql`WHERE ${join(filters, ' AND ')}`
      : Prisma.empty;
    const [count] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM (
        SELECT 1 FROM ledger_journals j JOIN ledger_transactions t ON t.id = j.transaction_id
        ${countWhere} LIMIT ${LEDGER_COUNT_CAP + 1}) s`;
    const total = Number(count?.c ?? 0n);
    const first = list[0];
    const last = list.at(-1);
    const olderExists = input.dir === 'older' || at === null ? more : true;
    const newerExists =
      at === null ? false : input.dir === 'newer' ? more : true;
    return ledgerPageSchema.parse({
      items: await this.rows(tx, list),
      newerCursor: newerExists && first ? cursor.write(first.seq) : null,
      olderCursor: olderExists && last ? cursor.write(last.seq) : null,
      total: {
        count: Math.min(total, LEDGER_COUNT_CAP),
        capped: total > LEDGER_COUNT_CAP,
      },
      period,
      matched,
    });
  }

  async list(who: AuthIdentity, input: unknown): Promise<LedgerPage> {
    const v = parseInput(ledgerQuerySchema, input);
    return this.db.$transaction(
      async (tx) => {
        await this.access(tx, who, 'finance');
        const span = window(v.period, v.from, v.to);
        const filters: Prisma.Sql[] = [];
        if (span.from) filters.push(sql`j.created_at >= ${span.from}`);
        if (span.to) filters.push(sql`j.created_at < ${span.to}`);
        if (v.types?.length) filters.push(sql`j.kind IN (${join(v.types)})`);
        if (v.madeBy) filters.push(sql`j.made_by = ${v.madeBy}`);
        if (v.minKobo !== undefined)
          filters.push(sql`abs(j.amount_kobo) >= ${BigInt(v.minKobo)}`);
        if (v.maxKobo !== undefined)
          filters.push(sql`abs(j.amount_kobo) <= ${BigInt(v.maxKobo)}`);
        let matched: string | null = null;
        if (v.q) {
          const s = await this.search(tx, v.q);
          filters.push(s.where);
          matched = s.matched;
        }
        return this.page(tx, filters, v, span.label, matched);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /**
   * Decorate journals for display with a fixed number of queries, whatever
   * the page size: buyers, bid holds and their lots, invoices, withdrawals,
   * refunds, purchases, top-up references and staff names.
   */
  private async rows(tx: Tx, list: Journal[]): Promise<LedgerRow[]> {
    if (!list.length) return [];
    const wallets = list.flatMap((r) => (r.wallet_id ? [r.wallet_id] : []));
    const holds = list.flatMap((r) => (r.hold_id ? [r.hold_id] : []));
    const subjects = list.flatMap((r) => (r.subject_id ? [r.subject_id] : []));
    const oldest = list.reduce(
      (a, r) => (r.created_at < a ? r.created_at : a),
      list[0]?.created_at ?? new Date(),
    );
    const none = Promise.resolve([] as never[]);
    const [owners, intents, withdrawals, refunds, purchases, payments] =
      await Promise.all([
        wallets.length
          ? tx.$queryRaw<
              { wallet: string; id: string; name: string; num: bigint | null }[]
            >`SELECT w.id AS wallet, u.id, u.name, u.buyer_number AS num
              FROM wallets w JOIN users u ON u.id = w.user_id
              WHERE w.id IN (${uuids(wallets)})`
          : none,
        holds.length
          ? tx.$queryRaw<
              {
                hold_id: string;
                lot_id: string;
                max_kobo: bigint;
                lot_number: string;
                status: string;
              }[]
            >`SELECT i.hold_id, i.lot_id, i.max_kobo, l.lot_number, l.status
              FROM bid_funding_intents i JOIN lots l ON l.id = i.lot_id
              WHERE i.hold_id IN (${uuids(holds)})`
          : none,
        subjects.length
          ? tx.$queryRaw<
              {
                id: string;
                reference: string;
                details_ciphertext: Uint8Array;
              }[]
            >`SELECT w.id, w.reference, b.details_ciphertext FROM withdrawals w
              JOIN withdrawal_banks b ON b.id = w.bank_id
              WHERE w.id IN (${uuids(subjects)})`
          : none,
        subjects.length
          ? tx.$queryRaw<
              {
                id: string;
                invoice_id: string;
                number: string;
                decider: string | null;
              }[]
            >`SELECT r.id, r.invoice_id, i.number, u.name AS decider
              FROM refund_requests r JOIN invoices i ON i.id = r.invoice_id
              LEFT JOIN users u ON u.id = r.decided_by_id
              WHERE r.id IN (${uuids(subjects)})`
          : none,
        subjects.length
          ? tx.$queryRaw<
              { id: string; lot_id: string; lot_number: string }[]
            >`SELECT p.id, p.lot_id, l.lot_number FROM purchases p
              JOIN lots l ON l.id = p.lot_id WHERE p.id IN (${uuids(subjects)})`
          : none,
        list.some((r) => r.reference.startsWith('paystack:')) && wallets.length
          ? tx.$queryRaw<
              {
                id: string;
                provider_ref: string;
                funding_method: string | null;
              }[]
            >`SELECT id, provider_ref, funding_method FROM payments
              WHERE wallet_id IN (${uuids(wallets)})
                AND created_at >= ${new Date(oldest.getTime() - 3 * 86_400_000)}
              ORDER BY created_at DESC LIMIT 5000`
          : none,
      ]);
    // Invoices for the lots that were won (settlements and Buy Now).
    const lotIds = new Set<string>();
    for (const r of list)
      if (r.reference.startsWith('settlement:') && r.subject_id)
        lotIds.add(r.subject_id);
    const invoices = lotIds.size
      ? await tx.$queryRaw<{ lot_id: string; id: string; number: string }[]>`
          SELECT il.lot_id, i.id, i.number FROM invoice_lines il
          JOIN invoices i ON i.id = il.invoice_id WHERE il.lot_id IN (${uuids(lotIds)})`
      : [];
    const owner = new Map(owners.map((o) => [o.wallet, o]));
    const intent = new Map(intents.map((i) => [i.hold_id, i]));
    const withdrawal = new Map(withdrawals.map((w) => [w.id, w]));
    const refund = new Map(refunds.map((r) => [r.id, r]));
    const purchase = new Map(purchases.map((p) => [p.id, p]));
    const invoice = new Map(invoices.map((i) => [i.lot_id, i]));
    const payment = new Map(
      payments.map((p) => [
        `paystack:${createHash('sha256').update(p.provider_ref).digest('hex')}`,
        p,
      ]),
    );
    return list.map((r) => {
      const kind = asKind(r.kind);
      const maker = asMaker(r.made_by);
      const o = r.wallet_id ? owner.get(r.wallet_id) : undefined;
      let text = r.reference;
      let note: string | null = null;
      let link: LedgerLink | null = null;
      let by = ledgerMakerLabels[maker];
      const held = r.hold_id ? intent.get(r.hold_id) : undefined;
      const sub = r.subject_id ?? '';
      if (r.reference.startsWith('paystack:')) {
        const p = payment.get(r.reference);
        if (p) {
          text = p.provider_ref;
          // No funding method means the buyer's dedicated virtual account,
          // which is always a bank transfer.
          note = p.funding_method === 'card' ? 'card' : 'bank transfer';
          link = { kind: 'payment', id: p.id };
        } else text = 'Paystack top-up';
      } else if (withdrawal.has(sub)) {
        const w = withdrawal.get(sub);
        if (w) {
          text = w.reference;
          try {
            note = bankDetails({
              detailsCiphertext: Buffer.from(w.details_ciphertext),
            }).bankName;
          } catch {
            note = null;
          }
          link = { kind: 'withdrawal', id: w.id };
        }
      } else if (refund.has(sub)) {
        const f = refund.get(sub);
        if (f) {
          text = f.number;
          note = 'refund';
          link = { kind: 'invoice', id: f.invoice_id };
          if (f.decider) by = shortName(f.decider);
        }
      } else if (purchase.has(sub)) {
        const p = purchase.get(sub);
        if (p) {
          text = p.lot_number;
          note = r.reference.startsWith('purchase:credit:')
            ? 'Buy Now, paid late'
            : 'Buy Now';
          link = { kind: 'lot', id: p.lot_id };
        }
      } else if (r.reference.startsWith('settlement:') && invoice.has(sub)) {
        const i = invoice.get(sub);
        if (i) {
          text = i.number;
          note =
            r.operation === 'capture' ? 'from held' : 'rest of hold returned';
          link = { kind: 'invoice', id: i.id };
        }
      } else if (held) {
        text = held.lot_number;
        link = { kind: 'lot', id: held.lot_id };
        note =
          kind === 'hold'
            ? `max ${formatNaira(n(held.max_kobo))}`
            : kind === 'release'
              ? ['closed', 'settled', 'unsold', 'cancelled'].includes(
                  held.status,
                )
                ? 'ended, not won'
                : 'outbid'
              : kind === 'win'
                ? 'cancellation fee'
                : null;
      } else if (r.reference.startsWith('storage:')) {
        text = 'Storage fee';
      } else if (r.reference.startsWith('auction-storage-')) {
        text = r.reference.replace(/^auction-storage-/, 'Storage ');
        note = 'paid direct';
      }
      // No record to name it by: keep the reference short (the drawer shows
      // the full request key).
      if (text === r.reference)
        text = r.reference.replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
          (id) => id.slice(0, 8),
        );
      return {
        id: r.id,
        number: ledgerNumber(r.seq),
        at: r.created_at.toISOString(),
        kind,
        madeBy: { kind: maker, label: by },
        wallet:
          r.wallet_id && o
            ? {
                id: r.wallet_id,
                number: walletNumber(formatBuyerNumber(o.num) || null),
                buyer: {
                  id: o.id,
                  name: o.name,
                  number: formatBuyerNumber(o.num),
                },
              }
            : null,
        reference: { text, note, link },
        amountKobo: n(r.amount_kobo),
        availableAfterKobo:
          r.available_after_kobo === null ? null : n(r.available_after_kobo),
        heldAfterKobo: r.held_after_kobo === null ? null : n(r.held_after_kobo),
      };
    });
  }

  /** One entry with both sides of the journal. */
  async entry(who: AuthIdentity, id: string): Promise<LedgerEntry> {
    if (!UUID.test(id))
      throw new NotFoundException('This entry doesn’t exist.');
    return this.db.$transaction(
      async (tx) => {
        const me = await this.access(tx, who, 'wallet');
        const [r] = await tx.$queryRaw<Journal[]>`
          SELECT ${journalColumns}
          FROM ledger_journals j JOIN ledger_transactions t ON t.id = j.transaction_id
          WHERE j.transaction_id = ${id}::uuid`;
        if (!r) throw new NotFoundException('This entry doesn’t exist.');
        // Wallet readers without finance.read see their buyer's entries only.
        if (!me.finance && !r.wallet_id)
          throw new ForbiddenException(
            'Your account does not have permission to view this entry.',
          );
        const [row] = await this.rows(tx, [r]);
        if (!row) throw new NotFoundException('This entry doesn’t exist.');
        const lines = await tx.$queryRaw<
          { side: string; amount_kobo: bigint; kind: string; code: string }[]
        >`SELECT e.side, e.amount_kobo, a.kind, a.code FROM ledger_entries e
          JOIN ledger_accounts a ON a.id = e.account_id
          WHERE e.transaction_id = ${id}::uuid ORDER BY e.side DESC, e.id LIMIT 20`;
        const name = row.wallet?.buyer.name ?? null;
        let debit = 0;
        let credit = 0;
        const shown = lines.map((l) => {
          const amount = n(l.amount_kobo);
          if (l.side === 'debit') debit += amount;
          else credit += amount;
          return {
            account: ledgerAccountLabel(l, name),
            debitKobo: l.side === 'debit' ? amount : 0,
            creditKobo: l.side === 'credit' ? amount : 0,
          };
        });
        // The invoice's split of a win (the ledger books it to one account).
        let split: { label: string; amountKobo: number }[] | null = null;
        if (
          r.operation === 'capture' &&
          r.reference.startsWith('settlement:') &&
          r.subject_id
        ) {
          const [line] = await tx.$queryRaw<
            {
              hammer_kobo: bigint;
              premium_kobo: bigint;
              lot_fee_kobo: bigint;
              vat_kobo: bigint;
            }[]
          >`SELECT hammer_kobo, premium_kobo, lot_fee_kobo, vat_kobo FROM invoice_lines WHERE lot_id = ${r.subject_id}::uuid`;
          if (line)
            split = [
              { label: 'Hammer price', amountKobo: n(line.hammer_kobo) },
              { label: 'Buyer’s premium', amountKobo: n(line.premium_kobo) },
              { label: 'Lot fee', amountKobo: n(line.lot_fee_kobo) },
              { label: 'VAT on fees', amountKobo: n(line.vat_kobo) },
            ];
        }
        let providerRef: string | null = null;
        let from: string | null = null;
        if (row.reference.link?.kind === 'payment') {
          providerRef = row.reference.text;
          from = [name, row.reference.note].filter(Boolean).join(' · ') || null;
        } else if (row.reference.link?.kind === 'withdrawal') {
          providerRef = row.reference.text;
          const [w] = await tx.$queryRaw<{ details_ciphertext: Uint8Array }[]>`
            SELECT b.details_ciphertext FROM withdrawals w JOIN withdrawal_banks b ON b.id = w.bank_id
            WHERE w.id = ${row.reference.link.id}::uuid`;
          if (w)
            try {
              const d = bankDetails({
                detailsCiphertext: Buffer.from(w.details_ciphertext),
              });
              from = `${d.accountName} · ${d.bankName} ••• ${d.accountNumber.slice(-4)}`;
            } catch {
              from = null;
            }
        }
        return ledgerEntrySchema.parse({
          row,
          lines: shown,
          totals: { debitKobo: debit, creditKobo: credit },
          providerRef,
          from,
          requestKey: r.idempotency_key,
          split,
          corrects: null,
          correctedBy: [],
          correction: null,
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** One buyer's wallet: header, cards and money on hold. */
  async wallet(who: AuthIdentity, walletId: string): Promise<WalletPage> {
    if (!UUID.test(walletId))
      throw new NotFoundException('This wallet doesn’t exist.');
    return this.db.$transaction(
      async (tx) => {
        const me = await this.access(tx, who, 'wallet');
        const [w] = await tx.$queryRaw<
          {
            id: string;
            user_id: string;
            name: string;
            num: bigint | null;
            segment: string | null;
            available: bigint | null;
            held: bigint | null;
          }[]
        >`SELECT w.id, u.id AS user_id, u.name, u.buyer_number AS num, s.segment,
            b.available_kobo AS available, b.held_kobo AS held
          FROM wallets w JOIN users u ON u.id = w.user_id
          LEFT JOIN buyer_stats s ON s.user_id = u.id
          LEFT JOIN wallet_balances b ON b.wallet_id = w.id
          WHERE w.id = ${walletId}::uuid OR w.user_id = ${walletId}::uuid
          LIMIT 1`;
        if (!w) throw new NotFoundException('This wallet doesn’t exist.');
        const since = new Date(Date.now() - 30 * 86_400_000);
        const [topped] = await tx.$queryRaw<{ kobo: bigint; count: bigint }[]>`
          SELECT coalesce(sum(amount_kobo), 0)::bigint AS kobo, count(*)::bigint AS count
          FROM ledger_journals WHERE wallet_id = ${w.id}::uuid AND kind = 'topup' AND created_at >= ${since}`;
        const account = await tx.virtualAccount.findFirst({
          where: { userId: w.user_id },
          orderBy: { createdAt: 'desc' },
          select: { bankName: true, accountNumberCiphertext: true },
        });
        let topupAccount: string | null = null;
        if (account)
          try {
            const masked = maskAccountNumber(
              decryptPii(
                Buffer.from(account.accountNumberCiphertext),
                'virtual-account',
              ),
            );
            topupAccount = masked
              ? `${account.bankName} virtual account ${masked.replace('•••', '••• ')}`
              : null;
          } catch {
            topupAccount = null;
          }
        const holdRows = await tx.$queryRaw<
          {
            id: string;
            amount_kobo: bigint;
            lot_id: string | null;
            lot_number: string | null;
            title: string | null;
            end_at: Date | null;
            max_kobo: bigint | null;
            leading: boolean | null;
            withdrawal: boolean;
          }[]
        >`SELECT h.id, h.amount_kobo, l.id AS lot_id, l.lot_number, l.title, l.end_at,
            i.max_kobo,
            (SELECT b.user_id = ${w.user_id}::uuid FROM bids b WHERE b.lot_id = l.id
              ORDER BY b.amount_kobo DESC, b.created_at ASC LIMIT 1) AS leading,
            EXISTS (SELECT 1 FROM withdrawals x WHERE x.hold_id = h.id) AS withdrawal
          FROM wallet_holds h
          LEFT JOIN bid_funding_intents i ON i.hold_id = h.id
          LEFT JOIN lots l ON l.id = i.lot_id
          WHERE h.wallet_id = ${w.id}::uuid AND h.status = 'active'
          ORDER BY l.end_at NULLS LAST, h.created_at LIMIT 100`;
        const holdsHeld = holdRows.reduce((a, h) => a + h.amount_kobo, 0n);
        const [freeze] = await tx.$queryRaw<
          { frozen_at: Date; reason: string; by: string }[]
        >`SELECT f.frozen_at, f.reason, u.name AS by FROM wallet_freezes f
          JOIN users u ON u.id = f.frozen_by
          WHERE f.wallet_id = ${w.id}::uuid AND f.unfrozen_at IS NULL`;
        const integrity = await this.latestRun(tx);
        const failedWallets =
          integrity?.checks.find((c) => c.key === 'balances')?.failed ?? [];
        const bidHolds = holdRows.filter((h) => h.lot_id).length;
        return walletPageSchema.parse({
          id: w.id,
          number: walletNumber(formatBuyerNumber(w.num) || null),
          buyer: {
            id: w.user_id,
            name: w.name,
            number: formatBuyerNumber(w.num),
            segment: w.segment,
          },
          frozen: freeze
            ? {
                since: freeze.frozen_at.toISOString(),
                by: freeze.by,
                reason: freeze.reason,
              }
            : null,
          topupAccount,
          availableKobo: n(w.available ?? 0n),
          heldKobo: n(w.held ?? holdsHeld),
          activeBids: bidHolds,
          toppedUp30d: {
            kobo: n(topped?.kobo ?? 0n),
            count: Number(topped?.count ?? 0n),
          },
          check: integrity
            ? {
                ok: !failedWallets.includes(w.id) && w.held === holdsHeld,
                at: integrity.at,
              }
            : null,
          holds: holdRows.map((h) => ({
            id: h.id,
            kind: h.lot_id ? 'bid' : h.withdrawal ? 'withdrawal' : 'other',
            lot:
              h.lot_id && h.lot_number && h.title
                ? { id: h.lot_id, number: h.lot_number, title: h.title }
                : null,
            maxKobo: h.max_kobo === null ? null : n(h.max_kobo),
            standing: h.lot_id
              ? h.leading === null
                ? 'pending'
                : h.leading
                  ? 'leading'
                  : 'outbid'
              : null,
            endsAt: h.end_at?.toISOString() ?? null,
            amountKobo: n(h.amount_kobo),
          })),
          can: {
            openBuyer: me.buyers,
            export: me.finance,
            freeze: me.freeze && !freeze,
            unfreeze: me.freeze && Boolean(freeze),
            correct: false,
          },
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async walletEntries(
    who: AuthIdentity,
    walletId: string,
    input: unknown,
  ): Promise<LedgerPage> {
    if (!UUID.test(walletId))
      throw new NotFoundException('This wallet doesn’t exist.');
    const v = parseInput(walletEntriesQuerySchema, input);
    return this.db.$transaction(
      async (tx) => {
        await this.access(tx, who, 'wallet');
        const exists = await tx.wallet.findUnique({
          where: { id: walletId },
          select: { id: true },
        });
        if (!exists) throw new NotFoundException('This wallet doesn’t exist.');
        const span = window(v.period, v.from, v.to);
        const filters = [sql`j.wallet_id = ${walletId}::uuid`];
        if (span.from) filters.push(sql`j.created_at >= ${span.from}`);
        if (span.to) filters.push(sql`j.created_at < ${span.to}`);
        if (v.types?.length) filters.push(sql`j.kind IN (${join(v.types)})`);
        return this.page(tx, filters, v, span.label, null);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}
