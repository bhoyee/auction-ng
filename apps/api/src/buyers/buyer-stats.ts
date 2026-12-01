import type { LedgerService } from '../ledger/ledger-service';

// Buyers list figures (2026-12-01). Triggers mark a buyer "dirty" when their
// invoices, pickups, bids, strikes or flags change; this recomputes them in
// batches. Sign-ins are picked up from sessions, and once a Lagos day every
// buyer is recomputed so time-based figures (segments, wins in the last 30
// days) roll forward.

type Db = LedgerService['db'];
const BATCH = 2000;

/** Lagos calendar date (UTC+1, no daylight saving). */
function lagosDate(now: Date) {
  return new Date(now.getTime() + 3_600_000).toISOString().slice(0, 10);
}

export class BuyerStatsService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** One worker run: mark changed buyers, then recompute within the budget. */
  async run(budgetMs = 40_000) {
    const started = Date.now();
    await this.markDaily();
    await this.markActive();
    let refreshed = 0;
    for (;;) {
      const done = await this.refreshBatch(BATCH);
      refreshed += done;
      if (done < BATCH || Date.now() - started > budgetMs) break;
    }
    const left = await this.db.buyerStatsDirty.count();
    return { refreshed, waiting: left };
  }

  /** Once per Lagos day, every buyer is queued for a full recompute. */
  private async markDaily() {
    const today = lagosDate(this.now());
    const claimed = await this.db.$executeRaw`
      UPDATE buyer_settings SET full_refresh_on = ${today}::date
      WHERE id = 1 AND (full_refresh_on IS NULL OR full_refresh_on < ${today}::date)`;
    if (claimed)
      await this.db.$executeRaw`
        INSERT INTO buyer_stats_dirty (user_id)
        SELECT id FROM users WHERE role = 'buyer'
        ON CONFLICT (user_id) DO NOTHING`;
  }

  /** Buyers seen since the last scan, so "Last active" stays current. */
  private async markActive() {
    const until = this.now();
    await this.db.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ since: Date }[]>`
        SELECT sessions_scanned_to AS since FROM buyer_settings WHERE id = 1 FOR UPDATE`;
      if (!row) return;
      // A small overlap, so a session touched as the last scan ran is not missed.
      const since = new Date(row.since.getTime() - 10_000);
      await tx.$executeRaw`
        INSERT INTO buyer_stats_dirty (user_id)
        SELECT DISTINCT s.user_id FROM auth_sessions s
        JOIN users u ON u.id = s.user_id AND u.role = 'buyer'
        WHERE s.buyer_last_active_at > ${since}
        ON CONFLICT (user_id) DO NOTHING`;
      await tx.$executeRaw`
        UPDATE buyer_settings SET sessions_scanned_to = ${until} WHERE id = 1`;
    });
  }

  /** Recomputes up to `limit` queued buyers. Returns how many were taken. */
  async refreshBatch(limit = BATCH) {
    const now = this.now();
    return this.db.$transaction(
      async (tx) => {
        const taken = await tx.$queryRaw<{ user_id: string }[]>`
          DELETE FROM buyer_stats_dirty WHERE user_id IN (
            SELECT user_id FROM buyer_stats_dirty
            ORDER BY marked_at, user_id LIMIT ${limit}
            FOR UPDATE SKIP LOCKED)
          RETURNING user_id::text`;
        if (!taken.length) return 0;
        const ids = taken.map((t) => t.user_id);
        await tx.$executeRaw`
          WITH ids AS (SELECT unnest(${ids}::uuid[]) AS user_id),
          settings AS (SELECT reseller_wins FROM buyer_settings WHERE id = 1),
          inv AS (
            SELECT i.user_id,
              count(*) AS won,
              COALESCE(sum(i.total_kobo - i.refunded_kobo), 0) AS spent,
              COALESCE(sum(i.hammer_total_kobo), 0) AS hammer,
              count(*) FILTER (WHERE i.created_at >= ${now}::timestamptz - interval '30 days') AS wins_30d,
              min(i.created_at) AS first_win, max(i.created_at) AS last_win
            FROM invoices i JOIN ids USING (user_id)
            WHERE i.status IN ('paid', 'refunded')
            GROUP BY i.user_id),
          bid AS (
            SELECT b.user_id, count(DISTINCT b.lot_id) AS bid_on, max(b.created_at) AS last_bid
            FROM bids b JOIN ids USING (user_id) GROUP BY b.user_id),
          pick AS (
            SELECT f.user_id,
              count(*) FILTER (WHERE f.collected_at IS NOT NULL
                OR COALESCE(i.paid_at, i.created_at) < ${now}::timestamptz - interval '5 days') AS due,
              count(*) FILTER (WHERE f.collected_at IS NOT NULL
                AND f.collected_at <= COALESCE(i.paid_at, i.created_at) + interval '5 days') AS on_time,
              mode() WITHIN GROUP (ORDER BY f.location_id) AS usual
            FROM fulfilments f JOIN ids ON ids.user_id = f.user_id
            JOIN invoices i ON i.id = f.invoice_id
            WHERE f.type = 'pickup' AND f.status <> 'cancelled'
              AND i.status IN ('paid', 'refunded')
            GROUP BY f.user_id),
          st AS (
            SELECT s.user_id, count(*) AS active FROM strikes s JOIN ids USING (user_id)
            WHERE s.revoked_at IS NULL GROUP BY s.user_id),
          fl AS (
            SELECT r.user_id, count(*) AS open FROM risk_flags r JOIN ids USING (user_id)
            WHERE r.status = 'open' GROUP BY r.user_id),
          seen AS (
            SELECT a.user_id, max(a.buyer_last_active_at) AS at FROM auth_sessions a
            JOIN ids USING (user_id) GROUP BY a.user_id)
          INSERT INTO buyer_stats (user_id, lots_won, lots_bid_on, total_spent_kobo,
            hammer_total_kobo, wins_30d, first_win_at, last_win_at, pickups_due,
            pickups_on_time, active_strikes, open_flags, last_bid_at, last_active_at,
            usual_location_id, segment, updated_at)
          SELECT u.id,
            COALESCE(inv.won, 0), COALESCE(bid.bid_on, 0),
            GREATEST(COALESCE(inv.spent, 0), 0), COALESCE(inv.hammer, 0),
            COALESCE(inv.wins_30d, 0), inv.first_win, inv.last_win,
            COALESCE(pick.due, 0), COALESCE(pick.on_time, 0),
            LEAST(COALESCE(st.active, 0), 32767), COALESCE(fl.open, 0),
            bid.last_bid,
            GREATEST(u.created_at, COALESCE(seen.at, u.created_at), COALESCE(bid.last_bid, u.created_at)),
            pick.usual,
            CASE
              WHEN COALESCE(inv.wins_30d, 0) >= (SELECT reseller_wins FROM settings) THEN 'reseller'
              WHEN u.created_at > ${now}::timestamptz - interval '30 days' THEN 'new'
              ELSE 'regular'
            END,
            ${now}
          FROM ids JOIN users u ON u.id = ids.user_id AND u.role = 'buyer'
          LEFT JOIN inv ON inv.user_id = u.id
          LEFT JOIN bid ON bid.user_id = u.id
          LEFT JOIN pick ON pick.user_id = u.id
          LEFT JOIN st ON st.user_id = u.id
          LEFT JOIN fl ON fl.user_id = u.id
          LEFT JOIN seen ON seen.user_id = u.id
          ON CONFLICT (user_id) DO UPDATE SET
            lots_won = EXCLUDED.lots_won, lots_bid_on = EXCLUDED.lots_bid_on,
            total_spent_kobo = EXCLUDED.total_spent_kobo,
            hammer_total_kobo = EXCLUDED.hammer_total_kobo,
            wins_30d = EXCLUDED.wins_30d, first_win_at = EXCLUDED.first_win_at,
            last_win_at = EXCLUDED.last_win_at, pickups_due = EXCLUDED.pickups_due,
            pickups_on_time = EXCLUDED.pickups_on_time,
            active_strikes = EXCLUDED.active_strikes, open_flags = EXCLUDED.open_flags,
            last_bid_at = EXCLUDED.last_bid_at,
            last_active_at = EXCLUDED.last_active_at,
            usual_location_id = EXCLUDED.usual_location_id,
            segment = EXCLUDED.segment, updated_at = EXCLUDED.updated_at`;
        return taken.length;
      },
      { timeout: 60_000 },
    );
  }
}
