import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  buyerInitials,
  buyerListPageSchema,
  buyerListQuerySchema,
  buyerOverviewSchema,
  buyerPreferencesSchema,
  buyerSegmentLabels,
  buyerSpentBands,
  buyerVerificationLabels,
  formatBuyerNumber,
  maskBuyerPhone,
  normalizeNigerianPhone,
  parseBuyerNumber,
  type BuyerListFilters,
  type BuyerRow,
  type BuyerSegment,
  type BuyerStatus,
  type BuyerTab,
  type BuyerVerification,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import { csvCell } from '../security/csv';

// Buyers list (owner decisions 2026-12-01): server-side tabs, search,
// filters, sort and paging over buyer_stats, fast at 500,000 buyers.

type Tx = Prisma.TransactionClient;
type Db = LedgerService['db'];
const sql = Prisma.sql;
const join = Prisma.join;
export const BUYER_EXPORT_MAX_ROWS = 50_000;

type Row = {
  id: string;
  buyer_number: bigint | null;
  name: string;
  phone_ciphertext: Uint8Array | null;
  email_ciphertext: Uint8Array | null;
  bvn_hash: string | null;
  phone_verified_at: Date | null;
  email_verified_at: Date | null;
  email_status: string;
  status: string;
  created_at: Date;
  lots_won: number;
  total_spent_kobo: bigint;
  active_strikes: number;
  open_flags: number;
  wallet_frozen: boolean;
  last_active_at: Date;
  last_bid_at: Date | null;
  segment: string;
  hub: string | null;
  sort_value: Date | bigint | number;
};

const cursorSchema = z.object({ v: z.string().max(40), id: z.uuid() }).strict();
function readCursor(value?: string) {
  if (!value) return null;
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString()),
    );
  } catch {
    throw new BadRequestException('Reload the list and try again.');
  }
}
function writeCursor(value: Date | bigint | number, id: string) {
  const v = value instanceof Date ? value.toISOString() : String(value);
  return Buffer.from(JSON.stringify({ v, id })).toString('base64url');
}

/** First day of this month in Lagos (UTC+1), as a UTC instant. */
function lagosMonthStart(now: Date) {
  const lagos = new Date(now.getTime() + 3_600_000);
  return new Date(
    Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), 1) - 3_600_000,
  );
}

const sortSql = {
  spent: { key: sql`s.total_spent_kobo`, kind: 'bigint' },
  won: { key: sql`s.lots_won`, kind: 'int' },
  active: { key: sql`s.last_active_at`, kind: 'time' },
  joined: { key: sql`u.created_at`, kind: 'time' },
} as const;

function tabSql(tab: BuyerTab, now: Date): Prisma.Sql {
  const days30 = new Date(now.getTime() - 30 * 86_400_000);
  switch (tab) {
    case 'active':
      return sql`s.last_bid_at >= ${days30}`;
    case 'resellers':
      return sql`s.segment = 'reseller'`;
    case 'new':
      return sql`u.created_at >= ${lagosMonthStart(now)}`;
    case 'not_verified':
      return sql`u.bvn_hash IS NULL`;
    case 'flagged':
      return sql`s.open_flags > 0 AND u.status <> 'suspended'`;
    case 'suspended':
      return sql`u.status = 'suspended'`;
    default:
      return sql`true`;
  }
}

/** Search: full phone, full email, buyer ID or part of a name. */
export function buyerSearchSql(q: string): Prisma.Sql {
  const text = q.trim();
  if (text.includes('@'))
    return sql`u.email_hash = ${hashPii(text.toLowerCase(), 'email')}`;
  if (z.uuid().safeParse(text).success) return sql`u.id = ${text}::uuid`;
  if (/^[+\d][\d\s-]{6,}$/.test(text)) {
    try {
      return sql`u.phone_hash = ${hashPii(normalizeNigerianPhone(text), 'phone')}`;
    } catch {
      // Not a phone number; maybe a buyer ID.
    }
  }
  const number = parseBuyerNumber(text);
  if (number !== undefined && /^\s*(b-?)?\d+\s*$/i.test(text))
    return sql`u.buyer_number = ${number}`;
  const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  return sql`u.name ILIKE ${like}`;
}

function filterSql(f: BuyerListFilters): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (f.q) parts.push(buyerSearchSql(f.q));
  if (f.locationId)
    parts.push(sql`s.usual_location_id = ${f.locationId}::uuid`);
  if (f.spent) {
    const [min, max] = buyerSpentBands[f.spent];
    parts.push(
      sql`s.total_spent_kobo BETWEEN ${BigInt(min)} AND ${BigInt(max)}`,
    );
  }
  if (f.strikes !== undefined)
    parts.push(
      f.strikes >= 3
        ? sql`s.active_strikes >= 3`
        : sql`s.active_strikes = ${f.strikes}`,
    );
  return parts.length ? sql`AND ${join(parts, ' AND ')}` : Prisma.empty;
}
const BASE = sql`FROM users u JOIN buyer_stats s ON s.user_id = u.id
  WHERE u.role = 'buyer' AND u.archived_at IS NULL`;

function verification(r: Row): BuyerVerification {
  if (r.bvn_hash) return 'bvn';
  if (r.phone_verified_at) return 'phone';
  if (r.email_verified_at) return 'email';
  return 'unverified';
}
function status(r: Row): BuyerStatus {
  if (r.status === 'suspended') return 'suspended';
  return r.open_flags > 0 ? 'flagged' : 'active';
}
function decrypt(value: Uint8Array | null, purpose: string) {
  if (!value) return null;
  try {
    return decryptPii(Buffer.from(value), purpose);
  } catch {
    return null;
  }
}

export class BuyersAdminService {
  private countsCache:
    { at: number; counts: Record<BuyerTab, number> } | undefined;
  private overviewCache:
    { at: number; value: z.infer<typeof buyerOverviewSchema> } | undefined;
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async access(tx: Tx, who: AuthIdentity, permission = 'buyers.read') {
    return requireStaffPermission(
      tx,
      who.user.id,
      permission as Parameters<typeof requireStaffPermission>[2],
    );
  }

  private async rows(tx: Tx, f: BuyerListFilters, limit: number) {
    const now = this.now();
    const sort = sortSql[f.sort];
    const after = readCursor(f.cursor);
    let afterSql: Prisma.Sql = sql`true`;
    if (after) {
      const value =
        sort.kind === 'time'
          ? sql`${new Date(after.v)}::timestamptz`
          : sort.kind === 'bigint'
            ? sql`${BigInt(after.v)}::bigint`
            : sql`${Number(after.v)}::int`;
      afterSql = sql`(${sort.key}, u.id) < (${value}, ${after.id}::uuid)`;
    }
    const rows = await tx.$queryRaw<Row[]>`
      SELECT u.id::text, u.buyer_number, u.name, u.phone_ciphertext, u.email_ciphertext,
        u.bvn_hash, u.phone_verified_at, u.email_verified_at, u.email_status,
        u.status, u.created_at, s.lots_won, s.total_spent_kobo,
        s.active_strikes::int AS active_strikes, s.open_flags, s.last_active_at,
        s.last_bid_at, s.segment, loc.name AS hub, ${sort.key} AS sort_value,
        EXISTS (SELECT 1 FROM wallets w JOIN wallet_freezes f
          ON f.wallet_id = w.id AND f.unfrozen_at IS NULL
          WHERE w.user_id = u.id) AS wallet_frozen
      FROM users u JOIN buyer_stats s ON s.user_id = u.id
      LEFT JOIN locations loc ON loc.id = s.usual_location_id
      WHERE u.role = 'buyer' AND u.archived_at IS NULL
        AND ${tabSql(f.tab, now)} ${filterSql(f)} AND ${afterSql}
      ORDER BY ${sort.key} DESC, u.id DESC
      LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      page,
      nextCursor:
        rows.length > limit && last
          ? writeCursor(last.sort_value, last.id)
          : null,
    };
  }

  /** Available wallet balances for one page of buyers, in one query. */
  private async wallets(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await tx.$queryRaw<{ user_id: string; available: bigint }[]>`
      SELECT w.user_id::text,
        COALESCE(SUM(CASE WHEN e.side = 'credit' THEN e.amount_kobo ELSE -e.amount_kobo END), 0)::bigint AS available
      FROM wallets w
      JOIN ledger_accounts a ON a.wallet_id = w.id AND a.kind = 'available'
      LEFT JOIN ledger_entries e ON e.account_id = a.id
      WHERE w.user_id IN (${join(ids.map((id) => sql`${id}::uuid`))})
      GROUP BY w.user_id`;
    return new Map(rows.map((r) => [r.user_id, Number(r.available)]));
  }

  private toRow(r: Row, wallet: number | undefined): BuyerRow {
    return {
      id: r.id,
      buyerNumber: formatBuyerNumber(r.buyer_number),
      name: r.name,
      initials: buyerInitials(r.name),
      phone: maskBuyerPhone(decrypt(r.phone_ciphertext, 'phone')),
      hub: r.hub,
      segment: r.segment as BuyerSegment,
      verified: verification(r),
      walletKobo: wallet ?? null,
      lotsWon: r.lots_won,
      totalSpentKobo: Number(r.total_spent_kobo),
      activeStrikes: r.active_strikes,
      lastActiveAt: r.last_active_at.toISOString(),
      joinedAt: r.created_at.toISOString(),
      status: status(r),
      walletFrozen: r.wallet_frozen,
      emailReachable: r.email_status === 'ok',
    };
  }

  private async counts(tx: Tx, f: BuyerListFilters) {
    const filtered = !!(
      f.q ||
      f.locationId ||
      f.spent ||
      f.strikes !== undefined
    );
    const cached = this.countsCache;
    if (!filtered && cached && Date.now() - cached.at < 60_000)
      return cached.counts;
    const now = this.now();
    const [c] = await tx.$queryRaw<Record<BuyerTab, bigint>[]>`
      SELECT count(*) AS "all",
        count(*) FILTER (WHERE ${tabSql('active', now)}) AS active,
        count(*) FILTER (WHERE ${tabSql('resellers', now)}) AS resellers,
        count(*) FILTER (WHERE ${tabSql('new', now)}) AS "new",
        count(*) FILTER (WHERE ${tabSql('not_verified', now)}) AS not_verified,
        count(*) FILTER (WHERE ${tabSql('flagged', now)}) AS flagged,
        count(*) FILTER (WHERE ${tabSql('suspended', now)}) AS suspended
      ${BASE} ${filterSql(f)}`;
    const counts = {
      all: Number(c?.all ?? 0),
      active: Number(c?.active ?? 0),
      resellers: Number(c?.resellers ?? 0),
      new: Number(c?.new ?? 0),
      not_verified: Number(c?.not_verified ?? 0),
      flagged: Number(c?.flagged ?? 0),
      suspended: Number(c?.suspended ?? 0),
    };
    if (!filtered) this.countsCache = { at: Date.now(), counts };
    return counts;
  }

  async list(who: AuthIdentity, input: unknown) {
    const parsed = buyerListQuerySchema.safeParse(input ?? {});
    if (!parsed.success)
      throw new BadRequestException('Check the filters and try again.');
    const f = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const { page, nextCursor } = await this.rows(tx, f, f.limit);
      const wallets = await this.wallets(
        tx,
        page.map((r) => r.id),
      );
      const counts = await this.counts(tx, f);
      const waiting = await tx.buyerStatsDirty.findFirst({
        select: { userId: true },
      });
      return buyerListPageSchema.parse({
        items: page.map((r) => this.toRow(r, wallets.get(r.id))),
        counts,
        nextCursor,
        statsReady: !waiting,
      });
    });
  }

  async overview(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const cached = this.overviewCache;
      if (cached && Date.now() - cached.at < 60_000) return cached.value;
      const now = this.now();
      const days30 = new Date(now.getTime() - 30 * 86_400_000);
      const settings = await tx.buyerSettings.findUnique({ where: { id: 1 } });
      const [c] = await tx.$queryRaw<
        {
          registered: bigint;
          new_month: bigint;
          bidders: bigint;
          resellers: bigint;
          winners: bigint;
          returning: bigint;
          suspended: bigint;
        }[]
      >`
        SELECT count(*) AS registered,
          count(*) FILTER (WHERE u.created_at >= ${lagosMonthStart(now)}) AS new_month,
          count(*) FILTER (WHERE s.last_bid_at >= ${days30}) AS bidders,
          count(*) FILTER (WHERE s.segment = 'reseller') AS resellers,
          count(*) FILTER (WHERE s.last_win_at >= ${days30}) AS winners,
          count(*) FILTER (WHERE s.last_win_at >= ${days30} AND s.first_win_at < ${days30}) AS returning,
          count(*) FILTER (WHERE u.status = 'suspended') AS suspended
        ${BASE}`;
      const winners = Number(c?.winners ?? 0);
      const value = buyerOverviewSchema.parse({
        registered: Number(c?.registered ?? 0),
        newThisMonth: Number(c?.new_month ?? 0),
        activeBidders30d: Number(c?.bidders ?? 0),
        resellers: Number(c?.resellers ?? 0),
        resellerWins: settings?.resellerWins ?? 10,
        repeatPercent: winners
          ? Math.round((Number(c?.returning ?? 0) * 100) / winners)
          : null,
        suspended: Number(c?.suspended ?? 0),
      });
      this.overviewCache = { at: Date.now(), value };
      return value;
    });
  }

  async exportCsv(who: AuthIdentity, input: unknown) {
    const parsed = buyerListQuerySchema.safeParse(input ?? {});
    if (!parsed.success)
      throw new BadRequestException('Check the filters and try again.');
    const f = { ...parsed.data, cursor: undefined };
    return this.db.$transaction(
      async (tx) => {
        await this.access(tx, who, 'buyers.export');
        const access = await this.access(tx, who);
        const contact = access.permissions.includes('buyers.contact');
        const { page, nextCursor } = await this.rows(
          tx,
          f,
          BUYER_EXPORT_MAX_ROWS,
        );
        if (nextCursor)
          throw new BadRequestException(
            `Narrow the filters to ${BUYER_EXPORT_MAX_ROWS.toLocaleString('en-NG')} buyers or fewer to export.`,
          );
        const cell = csvCell;
        const naira = (v: number) => (v / 100).toFixed(2);
        const head = [
          'Buyer ID',
          'Name',
          ...(contact ? ['Phone', 'Email'] : ['Phone (masked)']),
          'Usual hub',
          'Segment',
          'Verified',
          'Lots won',
          'Total spent (NGN)',
          'Active strikes',
          'Last active (UTC)',
          'Joined (UTC)',
          'Status',
        ];
        const lines = page.map((r) => {
          const row = this.toRow(r, undefined);
          const phone = decrypt(r.phone_ciphertext, 'phone');
          return [
            row.buyerNumber,
            row.name,
            ...(contact
              ? [phone ?? '', decrypt(r.email_ciphertext, 'email') ?? '']
              : [row.phone ?? '']),
            row.hub ?? '',
            buyerSegmentLabels[row.segment],
            buyerVerificationLabels[row.verified],
            String(row.lotsWon),
            naira(row.totalSpentKobo),
            String(row.activeStrikes),
            row.lastActiveAt ?? '',
            row.joinedAt,
            row.status,
          ]
            .map(cell)
            .join(',');
        });
        await tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: 'buyers.exported',
            entityType: 'buyer',
            entityId: who.user.id,
            afterCiphertext: encryptPii(
              JSON.stringify({
                rows: lines.length,
                withContact: contact,
                filters: { ...f, q: f.q ? '(search)' : undefined },
              }),
              'audit',
            ),
          },
        });
        return {
          filename: 'buyers.csv',
          csv: `${String.fromCharCode(0xfeff)}${head.join(',')}\n${lines.join('\n')}\n`,
          rows: lines.length,
        };
      },
      { timeout: 60_000 },
    );
  }

  async preferences(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      const stored = (access.user.staffPreferences ?? {}) as Record<
        string,
        unknown
      >;
      const parsed = buyerPreferencesSchema.safeParse(stored.buyers);
      return parsed.success ? parsed.data : { hidden: [] };
    });
  }
  async savePreferences(who: AuthIdentity, input: unknown) {
    const parsed = buyerPreferencesSchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestException('Choose columns from the list.');
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who);
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${who.user.id}::uuid FOR UPDATE`;
      const fresh = await tx.user.findUniqueOrThrow({
        where: { id: access.user.id },
        select: { staffPreferences: true },
      });
      const current = (fresh.staffPreferences ?? {}) as Record<string, unknown>;
      await tx.user.update({
        where: { id: who.user.id },
        data: {
          staffPreferences: {
            ...current,
            buyers: parsed.data,
          } as Prisma.InputJsonValue,
        },
      });
      return parsed.data;
    });
  }
}
