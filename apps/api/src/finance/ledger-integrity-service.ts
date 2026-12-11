import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  formatBuyerNumber,
  formatNaira,
  fromLedgerKobo,
  ledgerCheckTitles,
  ledgerIntegritySchema,
  ledgerNumber,
  walletNumber,
  type LedgerCheck,
  type LedgerIntegrity,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import { LotSetupBase, type Tx } from '../lot-setup/lot-setup-base';

// Ledger integrity (Finance › Wallets and ledger, 2026-12-03). Every hour
// the worker asks for six read-only checks; admins can run them now. A
// failure turns "Ledger balanced" red and tells admins and finance in the
// staff bell and by email, at most once a Lagos day. Nothing here writes to
// the ledger; it only reads and records the result.

const n = (v: bigint) => (v < 0n ? -fromLedgerKobo(-v) : fromLedgerKobo(v));
const lagosDay = (d: Date) =>
  new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);
const lagosMidnight = (d: Date) =>
  new Date(Date.parse(lagosDay(d) + 'T00:00:00.000Z') - 3_600_000);
const plural = (count: number, one: string, many = one + 's') =>
  `${count.toLocaleString('en-NG')} ${count === 1 ? one : many}`;
const shortDay = (day: string) =>
  new Date(day + 'T12:00:00.000Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Africa/Lagos',
  });

export class LedgerIntegrityService extends LotSetupBase {
  private running: Promise<LedgerIntegrity> | null = null;

  /** Refresh the float snapshot the Wallets and ledger cards read. */
  async refreshFloat() {
    await this.db.$executeRaw`
      INSERT INTO ledger_float (id, available_kobo, held_kobo, wallets_total, wallets_with_money, refreshed_at)
      SELECT 1, coalesce(sum(available_kobo), 0), coalesce(sum(held_kobo), 0),
        count(*), count(*) FILTER (WHERE available_kobo + held_kobo > 0), now()
      FROM wallet_balances
      ON CONFLICT (id) DO UPDATE SET available_kobo = EXCLUDED.available_kobo,
        held_kobo = EXCLUDED.held_kobo, wallets_total = EXCLUDED.wallets_total,
        wallets_with_money = EXCLUDED.wallets_with_money, refreshed_at = EXCLUDED.refreshed_at`;
    return { ok: true };
  }

  /** "Run now" (admins only). */
  async runNow(who: AuthIdentity) {
    await this.db.$transaction(async (tx) => {
      const { permissions } = await staffAccess(tx, who.user.id);
      if (!permissions.includes('ledger.check'))
        throw new ForbiddenException(
          'Your account does not have permission to run the ledger checks.',
        );
      await this.staff.actor(tx, who, 'finance.read');
    });
    return this.run('manual', who.user.id);
  }

  /** One run at a time per API process; a second caller gets the same run. */
  run(trigger: 'schedule' | 'manual', requestedBy: string | null = null) {
    this.running ??= this.check(trigger, requestedBy).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async check(
    trigger: 'schedule' | 'manual',
    requestedBy: string | null,
  ): Promise<LedgerIntegrity> {
    const startedAt = new Date();
    const checks = await this.db.$transaction(
      async (tx) => {
        // One run at a time across API processes and worker retries.
        const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtext('ledger-integrity')) AS ok`;
        if (!lock?.ok)
          throw new ConflictException(
            'The ledger checks are already running. Try again in a minute.',
          );
        return [
          ...(await this.balances(tx)),
          await this.journals(tx),
          await this.winsInvoiced(tx),
          await this.duplicates(tx, startedAt),
          await this.paystack(tx),
        ];
      },
      { isolationLevel: 'RepeatableRead', timeout: 600_000, maxWait: 10_000 },
    );
    const ok = checks.every((c) => c.ok);
    const result = ledgerIntegritySchema.parse({
      ok,
      at: new Date().toISOString(),
      checks,
    });
    await this.db.$transaction(async (tx) => {
      const [run] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO ledger_integrity_runs (ok, checks, trigger, requested_by_id, started_at, finished_at)
        VALUES (${ok}, ${JSON.stringify(checks)}::jsonb, ${trigger}, ${requestedBy}::uuid, ${startedAt}, ${new Date(result.at)})
        RETURNING id`;
      if (!ok && run) {
        const sourceKey = `ledger.integrity:${lagosDay(startedAt)}`;
        await tx.staffActivityEvent.createMany({
          data: [{ sourceKey, kind: 'ledger.integrity', entityId: run.id }],
          skipDuplicates: true,
        });
      }
    });
    return result;
  }

  private check1(
    key: LedgerCheck['key'],
    ok: boolean,
    detail: string,
    failed: string[] = [],
    href: string | null = null,
  ): LedgerCheck {
    return {
      key,
      ok,
      title: ledgerCheckTitles[key],
      detail,
      href,
      failed: failed.slice(0, 20),
    };
  }

  /** Checks 1 and 2: cached balances = entries = active holds; none below zero. */
  private async balances(tx: Tx): Promise<LedgerCheck[]> {
    const rows = await tx.$queryRaw<
      {
        wallet_id: string;
        num: number | null;
        mismatch: boolean;
        negative: boolean;
      }[]
    >`
      WITH sums AS (
        SELECT a.wallet_id,
          coalesce(sum(CASE WHEN a.kind = 'available' THEN CASE WHEN e.side = 'credit' THEN e.amount_kobo ELSE -e.amount_kobo END END), 0) AS available,
          coalesce(sum(CASE WHEN a.kind = 'held' THEN CASE WHEN e.side = 'credit' THEN e.amount_kobo ELSE -e.amount_kobo END END), 0) AS held
        FROM ledger_accounts a JOIN ledger_entries e ON e.account_id = a.id
        WHERE a.wallet_id IS NOT NULL GROUP BY a.wallet_id),
      holds AS (
        SELECT wallet_id, sum(amount_kobo) AS held FROM wallet_holds
        WHERE status = 'active' GROUP BY wallet_id)
      SELECT w.id AS wallet_id, u.buyer_number AS num,
        (coalesce(b.available_kobo, 0) <> coalesce(s.available, 0)
          OR coalesce(b.held_kobo, 0) <> coalesce(s.held, 0)
          OR coalesce(s.held, 0) <> coalesce(h.held, 0)) AS mismatch,
        (coalesce(s.available, 0) < 0 OR coalesce(s.held, 0) < 0
          OR coalesce(b.available_kobo, 0) < 0 OR coalesce(b.held_kobo, 0) < 0) AS negative
      FROM wallets w
      LEFT JOIN users u ON u.id = w.user_id
      LEFT JOIN wallet_balances b ON b.wallet_id = w.id
      LEFT JOIN sums s ON s.wallet_id = w.id
      LEFT JOIN holds h ON h.wallet_id = w.id
      WHERE coalesce(b.available_kobo, 0) <> coalesce(s.available, 0)
        OR coalesce(b.held_kobo, 0) <> coalesce(s.held, 0)
        OR coalesce(s.held, 0) <> coalesce(h.held, 0)
        OR coalesce(s.available, 0) < 0 OR coalesce(s.held, 0) < 0
        OR coalesce(b.available_kobo, 0) < 0 OR coalesce(b.held_kobo, 0) < 0
      ORDER BY w.id LIMIT 1000`;
    const [count] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM wallets`;
    const total = Number(count?.c ?? 0n);
    // Staff read the wallet number (W-10021); the ID only when there's none.
    const name = (r: (typeof rows)[number]) =>
      walletNumber(formatBuyerNumber(r.num) || null) ?? r.wallet_id;
    const mismatched = rows.filter((r) => r.mismatch).map(name);
    const negative = rows.filter((r) => r.negative).map(name);
    return [
      this.check1(
        'balances',
        !mismatched.length,
        mismatched.length
          ? `${plural(mismatched.length, 'wallet')} of ${plural(total, 'wallet')} don’t match their entries`
          : `${plural(total, 'wallet')} checked`,
        mismatched,
      ),
      this.check1(
        'non_negative',
        !negative.length,
        negative.length
          ? `${plural(negative.length, 'wallet')} below zero`
          : 'available and held both ≥ ₦0',
        negative,
      ),
    ];
  }

  /** Check 3: every journal's debits equal its credits (two lines or more). */
  private async journals(tx: Tx): Promise<LedgerCheck> {
    const bad = await tx.$queryRaw<{ seq: bigint | null; id: string }[]>`
      SELECT j.seq, t.id FROM ledger_transactions t
      LEFT JOIN (SELECT transaction_id, count(*) AS lines,
          sum(CASE WHEN side = 'debit' THEN amount_kobo ELSE -amount_kobo END) AS net
        FROM ledger_entries GROUP BY transaction_id) e ON e.transaction_id = t.id
      LEFT JOIN ledger_journals j ON j.transaction_id = t.id
      -- A journal with no read row was posted by code that skipped the
      -- journal record (e.g. an old API still running after a deploy).
      WHERE e.transaction_id IS NULL OR e.lines < 2 OR e.net <> 0
        OR j.transaction_id IS NULL
      ORDER BY t.created_at DESC LIMIT 100`;
    const [count] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM ledger_transactions`;
    return this.check1(
      'journals',
      !bad.length,
      bad.length
        ? `${plural(bad.length, 'entry', 'entries')} don’t balance or have no entry number`
        : `${plural(Number(count?.c ?? 0n), 'entry', 'entries')} checked`,
      bad.map((b) => (b.seq === null ? b.id : ledgerNumber(b.seq))),
    );
  }

  /** Check 4: every auction win charged from held money has an invoice line. */
  private async winsInvoiced(tx: Tx): Promise<LedgerCheck> {
    const missing = await tx.$queryRaw<{ seq: bigint }[]>`
      SELECT j.seq FROM ledger_journals j
      JOIN ledger_transactions t ON t.id = j.transaction_id
      WHERE j.kind = 'win' AND j.made_by = 'lot_close' AND t.operation = 'capture'
        AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.lot_id = j.subject_id)
      ORDER BY j.seq DESC LIMIT 100`;
    const since = new Date(Date.now() - 86_400_000);
    const [recent] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM ledger_journals
      WHERE kind = 'win' AND made_by = 'lot_close' AND created_at >= ${since}`;
    return this.check1(
      'wins_invoiced',
      !missing.length,
      missing.length
        ? `${plural(missing.length, 'win')} without an invoice`
        : `${plural(Number(recent?.c ?? 0n), 'capture')} in the last 24 hours`,
      missing.map((m) => ledgerNumber(m.seq)),
    );
  }

  /** Check 5: request keys are unique (database rule), and retries today. */
  private async duplicates(tx: Tx, now: Date): Promise<LedgerCheck> {
    const [rule] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM pg_indexes
      WHERE tablename = 'ledger_transactions'
        AND indexdef ILIKE '%UNIQUE%(idempotency_key)%'`;
    const [today] = await tx.$queryRaw<{ c: bigint }[]>`
      SELECT count(*)::bigint AS c FROM ledger_replays WHERE at >= ${lagosMidnight(now)}`;
    const protectedKeys = Number(rule?.c ?? 0n) > 0;
    const ignored = Number(today?.c ?? 0n);
    return this.check1(
      'duplicates',
      protectedKeys,
      protectedKeys
        ? `${plural(ignored, 'duplicate')} safely ignored today`
        : 'The unique rule on request keys is missing. Tell the technical team now.',
    );
  }

  /** Check 6: Paystack matches the ledger up to the last closed day. */
  private async paystack(tx: Tx): Promise<LedgerCheck> {
    const [closed] = await tx.$queryRaw<{ day: Date | null }[]>`
      SELECT max(day) AS day FROM reconciliation_days WHERE status = 'closed'`;
    if (!closed?.day)
      return this.check1(
        'paystack',
        true,
        'No reconciliation day closed yet',
        [],
        '/?section=finance&tab=reconciliation',
      );
    const last = closed.day.toISOString().slice(0, 10);
    const open = await tx.$queryRaw<
      { day: Date; open_exceptions: number; open_kobo: bigint }[]
    >`SELECT day, open_exceptions, open_kobo FROM reconciliation_days
      WHERE day <= ${closed.day} AND open_exceptions > 0 ORDER BY day LIMIT 20`;
    const days = open.map((d) => d.day.toISOString().slice(0, 10));
    const kobo = open.reduce((a, d) => a + d.open_kobo, 0n);
    return this.check1(
      'paystack',
      !open.length,
      open.length
        ? `${plural(open.length, 'day')} up to ${shortDay(last)} still ${open.length === 1 ? 'has' : 'have'} ${formatNaira(n(kobo))} to explain`
        : `Matched up to ${shortDay(last)}; see Reconciliation`,
      days,
      `/?section=finance&tab=reconciliation&day=${days[0] ?? last}`,
    );
  }
}
