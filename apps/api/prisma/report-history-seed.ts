// Sales report history matching the owner's mockup (admin-reports-sales.png):
// the last 12 whole months total ₦783.5M of GMV from 51,781 lots sold, plus a
// smaller year before for the comparison. Real closed lots and settlements in
// their own namespace, so the Overview and every report read the same rows.
// The closing worker only settles its own namespace, so it never sees them,
// and no invoices or ledger entries are created. Synthetic data for test and
// local demo databases only.
import { randomUUID } from 'node:crypto';
import { shiftDay, watDay } from '@auction-ng/shared';
import type { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';

export const REPORT_HISTORY_NAMESPACE = 'report-history';

/** ₦100k units per month, Dec … Nov in the mockup (₦36.0M … ₦98.6M). */
const MONTH_UNITS = [
  360, 400, 420, 490, 540, 610, 660, 740, 800, 889, 940, 986,
];
/** The year before: ₦414.6M in all, drawn dashed on the chart. */
const PREVIOUS_MONTH_UNITS = [
  220, 240, 260, 280, 310, 330, 350, 370, 390, 430, 460, 506,
];
export const REPORT_CATEGORIES = [
  { name: 'Phones', units: 1948, sold: 10754, sellThrough: 91, recovery: 44 },
  {
    name: 'Electronics',
    units: 1504,
    sold: 8874,
    sellThrough: 88,
    recovery: 42,
  },
  {
    name: 'Home appliances',
    units: 1149,
    sold: 6809,
    sellThrough: 87,
    recovery: 40,
  },
  { name: 'Kitchen', units: 881, sold: 8098, sellThrough: 85, recovery: 39 },
  { name: 'Computers', units: 792, sold: 3257, sellThrough: 89, recovery: 45 },
  { name: 'Fashion', units: 598, sold: 7596, sellThrough: 81, recovery: 36 },
  { name: 'Furniture', units: 493, sold: 1770, sellThrough: 79, recovery: 38 },
  { name: 'Other', units: 470, sold: 4623, sellThrough: 80, recovery: 37 },
] as const;
export const REPORT_LOCATIONS = [
  {
    name: 'Ikeja hub',
    code: 'RPT-IKJ',
    units: 4858,
    sold: 32104,
    closed: 36482,
  },
  {
    name: 'Lekki hub',
    code: 'RPT-LKK',
    units: 2977,
    sold: 19677,
    closed: 23659,
  },
] as const;
/** Lots closed in the 12 months: 51,781 sold ÷ 86.1% sell-through. */
const CLOSED_TOTAL = 60141;
const RECOVERY_TOTAL = 41.8;
const PREVIOUS = { sold: 28608, sellThrough: 84, recovery: 39.5 };
/** Average bids per lot by weekday × 3-hour block (mockup heatmap). */
export const REPORT_HEAT = [
  [3.1, 2.2, 3.4, 4.6, 5.2, 5.8, 7.4, 6.9],
  [3.0, 2.1, 3.3, 4.5, 5.0, 5.7, 7.2, 6.8],
  [3.2, 2.3, 3.5, 4.7, 5.3, 5.9, 7.6, 7.1],
  [2.9, 2.0, 3.2, 4.4, 4.9, 5.4, 6.9, 6.2],
  [3.4, 2.4, 3.5, 4.8, 5.4, 6.1, 7.9, 7.8],
  [4.1, 2.6, 3.3, 5.6, 6.8, 7.4, 8.9, 9.4],
  [4.0, 2.5, 3.1, 5.2, 6.6, 7.2, 9.1, 9.2],
];
/** Share of lots ending in each block: evenings are busiest. */
const BLOCK_WEIGHTS = [2, 1, 3, 8, 10, 12, 16, 14];
const RUN_HOURS = [12, 24, 24, 24, 36, 48, 72];

/** Split an integer total in proportion to weights (largest remainder). */
export function apportion(total: number, weights: readonly number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, f: r - Math.floor(r) }))
    .sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--)
    out[order[k]?.i ?? 0] = (out[order[k]?.i ?? 0] ?? 0) + 1;
  return out;
}
/** An integer table whose rows and columns add up exactly to the targets. */
export function matrixRound(rows: readonly number[], cols: readonly number[]) {
  const total = rows.reduce((a, b) => a + b, 0);
  const raw = rows.map((r) => cols.map((c) => (r * c) / total));
  const out = raw.map((row) => row.map(Math.floor));
  const rowNeed = rows.map(
    (r, i) => r - (out[i] ?? []).reduce((a, b) => a + b, 0),
  );
  const colNeed = cols.map(
    (c, j) => c - out.reduce((a, row) => a + (row[j] ?? 0), 0),
  );
  const cells = raw
    .flatMap((row, i) => row.map((v, j) => ({ i, j, f: v - Math.floor(v) })))
    .sort((a, b) => b.f - a.f);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { i, j } of cells)
      if ((rowNeed[i] ?? 0) > 0 && (colNeed[j] ?? 0) > 0) {
        const row = out[i];
        if (!row) continue;
        row[j] = (row[j] ?? 0) + 1;
        rowNeed[i] = (rowNeed[i] ?? 0) - 1;
        colNeed[j] = (colNeed[j] ?? 0) - 1;
        changed = true;
      }
  }
  return out;
}
/** Split each value in two so the first parts add up to `firstTotal`. */
function splitTwo(values: number[], firstTotal: number) {
  const total = values.reduce((a, b) => a + b, 0);
  const share = total ? firstTotal / total : 0;
  const first = values.map((v) => Math.floor(v * share));
  let left = firstTotal - first.reduce((a, b) => a + b, 0);
  const order = values
    .map((v, i) => ({ i, f: v * share - Math.floor(v * share) }))
    .sort((a, b) => b.f - a.f);
  while (left > 0)
    for (const { i } of order) {
      if (left <= 0) break;
      if ((first[i] ?? 0) < (values[i] ?? 0)) {
        first[i] = (first[i] ?? 0) + 1;
        left--;
      }
    }
  return first.map((f, i) => [f, (values[i] ?? 0) - f] as const);
}
/** Closed lots per category: sell-through rounds to the mockup, total exact. */
function closedPerCategory(
  sold: readonly number[],
  sellThrough: readonly number[],
  total: number,
) {
  let low = -0.0049;
  let high = 0.0049;
  const at = (d: number) =>
    sold.map((s, i) => Math.round(s / ((sellThrough[i] ?? 100) / 100 + d)));
  for (let k = 0; k < 60; k++) {
    const mid = (low + high) / 2;
    const sum = at(mid).reduce((a, b) => a + b, 0);
    if (sum > total) low = mid;
    else high = mid;
  }
  const out = at(high);
  const diff = total - out.reduce((a, b) => a + b, 0);
  out[0] = (out[0] ?? 0) + diff;
  return out;
}

export type HistoryLot = {
  category: number;
  location: number;
  endAt: Date;
  runHours: number;
  hammerKobo: number | null;
  retailKobo: number;
  bids: number;
};
type YearPlan = {
  months: string[];
  units: number[];
  categoryUnits: number[];
  sold: number[];
  closed: number[];
  recovery: number[];
  locations: { units: number; sold: number; closed: number }[];
  /** Full bid history, only the winner's bid, or none. */
  bids: boolean | 'winner';
};
const daysIn = (month: string) =>
  new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
  ).getUTCDate();
/** Lagos wall-clock time to a UTC instant. */
const lagos = (day: string, minutes: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + (minutes - 60) * 60_000);

function planYear(p: YearPlan): HistoryLot[] {
  const lots: HistoryLot[] = [];
  const grid = matrixRound(p.units, p.categoryUnits);
  const soldGrid = p.categoryUnits.map((_, c) =>
    apportion(
      p.sold[c] ?? 0,
      grid.map((row) => row[c] ?? 0),
    ),
  );
  const unsoldGrid = p.categoryUnits.map((_, c) =>
    apportion(
      (p.closed[c] ?? 0) - (p.sold[c] ?? 0),
      grid.map((row) => row[c] ?? 0),
    ),
  );
  const cells: { m: number; c: number }[] = [];
  p.months.forEach((_, m) =>
    p.categoryUnits.forEach((__, c) => cells.push({ m, c })),
  );
  const [l0, l1] = p.locations;
  if (!l0 || !l1) throw new Error('Two locations expected.');
  const unitSplit = splitTwo(
    cells.map(({ m, c }) => grid[m]?.[c] ?? 0),
    l0.units,
  );
  const soldSplit = splitTwo(
    cells.map(({ m, c }) => soldGrid[c]?.[m] ?? 0),
    l0.sold,
  );
  const unsoldSplit = splitTwo(
    cells.map(({ m, c }) => unsoldGrid[c]?.[m] ?? 0),
    l0.closed - l0.sold,
  );
  const blockTotal = BLOCK_WEIGHTS.reduce((a, b) => a + b, 0);
  let serial = 0;
  cells.forEach(({ m, c }, k) => {
    const month = p.months[m] ?? '';
    const days = daysIn(month);
    const rec = (p.recovery[c] ?? 40) / 100;
    for (const l of [0, 1] as const) {
      const units = unitSplit[k]?.[l] ?? 0;
      const sold = soldSplit[k]?.[l] ?? 0;
      const unsold = unsoldSplit[k]?.[l] ?? 0;
      if (units > 0 !== sold > 0)
        throw new Error(
          'A month, category and location needs both GMV and lots.',
        );
      const naira = units * 100_000;
      const base = sold ? Math.floor(naira / sold) : 0;
      const hammers = Array.from({ length: sold }, (_, i) => {
        const swing = Math.floor(
          base * 0.45 * (((Math.floor(i / 2) * 7) % 10) / 10),
        );
        return i % 2 === 0 ? swing : -swing;
      });
      if (sold % 2 === 1) hammers[sold - 1] = 0;
      let rest = naira - base * sold;
      for (let i = 0; i < sold; i++) {
        const extra = rest > 0 ? 1 : 0;
        rest -= extra;
        hammers[i] = base + (hammers[i] ?? 0) + extra;
      }
      for (let i = 0; i < sold + unsold; i++) {
        serial++;
        const day = `${month}-${String(1 + ((i * 7919 + c * 31 + l * 17) % days)).padStart(2, '0')}`;
        let pick = (serial * 0.6180339887) % 1;
        let block = 0;
        for (; block < 7; block++) {
          pick -= (BLOCK_WEIGHTS[block] ?? 0) / blockTotal;
          if (pick < 0) break;
        }
        const minute = block * 180 + ((serial * 37) % 180);
        const endAt = lagos(day, minute);
        const isSold = i < sold;
        const hammer = isSold ? (hammers[i] ?? base) * 100 : null;
        const weekday = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
        const heat = REPORT_HEAT[weekday]?.[block] ?? 0;
        lots.push({
          category: c,
          location: l,
          endAt,
          runHours: RUN_HOURS[serial % RUN_HOURS.length] ?? 24,
          hammerKobo: hammer,
          retailKobo: Math.round((isSold ? (hammer ?? 0) : base * 100) / rec),
          // Unsold lots had no bids; sold lots carry the cell's average.
          bids: !isSold
            ? 0
            : p.bids === 'winner'
              ? 1
              : p.bids
                ? Math.floor(
                    heat * (CLOSED_TOTAL / 51781) +
                      ((serial * 0.7548776662) % 1),
                  )
                : 0,
        });
      }
    }
  });
  return lots;
}

/** Month starts (YYYY-MM) of the 12 whole months before `now`'s month. */
export function lastTwelveMonths(now = new Date()) {
  const first = watDay(now).slice(0, 7) + '-01';
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.parse(first + 'T00:00:00Z'));
    d.setUTCMonth(d.getUTCMonth() - 12 + i);
    return d.toISOString().slice(0, 7);
  });
}

export function planReportHistory(now = new Date(), bids = true) {
  const months = lastTwelveMonths(now);
  const previousMonths = months.map(
    (m) => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`,
  );
  const cats = REPORT_CATEGORIES;
  const sold = cats.map((c) => c.sold);
  const units = cats.map((c) => c.units);
  const closed = closedPerCategory(
    sold,
    cats.map((c) => c.sellThrough),
    CLOSED_TOTAL,
  );
  // Category recoveries keep the mockup's order; scaled so the total is 41.8%.
  const retailWeight = cats.reduce((a, c) => a + c.units / c.recovery, 0);
  const scale =
    (RECOVERY_TOTAL * retailWeight) / units.reduce((a, b) => a + b, 0);
  const current = planYear({
    months,
    units: MONTH_UNITS,
    categoryUnits: units,
    sold,
    closed,
    recovery: cats.map((c) => c.recovery * scale),
    locations: [...REPORT_LOCATIONS],
    bids,
  });
  const prevUnits = apportion(
    PREVIOUS_MONTH_UNITS.reduce((a, b) => a + b, 0),
    units,
  );
  const prevSold = apportion(PREVIOUS.sold, sold);
  const prevClosed = prevSold.map((s) =>
    Math.round(s / (PREVIOUS.sellThrough / 100)),
  );
  const prevClosedTotal = prevClosed.reduce((a, b) => a + b, 0);
  const prevLocUnits = apportion(
    prevUnits.reduce((a, b) => a + b, 0),
    REPORT_LOCATIONS.map((l) => l.units),
  );
  const prevLocSold = apportion(
    PREVIOUS.sold,
    REPORT_LOCATIONS.map((l) => l.sold),
  );
  const prevLocUnsold = apportion(
    prevClosedTotal - PREVIOUS.sold,
    REPORT_LOCATIONS.map((l) => l.closed - l.sold),
  );
  const previous = planYear({
    months: previousMonths,
    units: PREVIOUS_MONTH_UNITS,
    categoryUnits: prevUnits,
    sold: prevSold,
    closed: prevClosed,
    recovery: cats.map(
      (c) => c.recovery * scale * (PREVIOUS.recovery / RECOVERY_TOTAL),
    ),
    locations: REPORT_LOCATIONS.map((_, i) => ({
      units: prevLocUnits[i] ?? 0,
      sold: prevLocSold[i] ?? 0,
      closed: (prevLocSold[i] ?? 0) + (prevLocUnsold[i] ?? 0),
    })),
    // The year before carries only each winner's bid, so the Buyers report
    // can tell returning bidders from new ones without doubling the seed.
    bids: bids ? 'winner' : false,
  });
  return [...current, ...previous];
}

/**
 * Inserts the planned history. Returns how many lots were added. Safe to call
 * once per database; a second call does nothing.
 */
export async function seedReportHistory(
  ledger: LedgerService,
  options: { now?: Date; bids?: boolean } = {},
) {
  const db = ledger.db;
  const existing = await db.lotSettlement.count({
    where: { namespace: REPORT_HISTORY_NAMESPACE },
  });
  if (existing) return 0;
  const plan = planReportHistory(options.now, options.bids ?? true);
  const categoryIds: string[] = [];
  for (const [i, c] of REPORT_CATEGORIES.entries()) {
    const found = await db.category.findFirst({
      where: { parentId: null, name: { equals: c.name, mode: 'insensitive' } },
      select: { id: true },
    });
    categoryIds.push(
      found?.id ??
        (
          await db.category.create({
            data: {
              name: c.name,
              slug: 'report-' + c.name.toLowerCase().replace(/[^a-z]+/g, '-'),
              sortOrder: 100 + i,
            },
          })
        ).id,
    );
  }
  const locationIds: string[] = [];
  for (const l of REPORT_LOCATIONS) {
    const found = await db.location.findFirst({
      where: { name: { equals: l.name, mode: 'insensitive' } },
      select: { id: true },
    });
    locationIds.push(
      found?.id ??
        (
          await db.location.create({
            data: {
              name: l.name,
              code: l.code,
              address: l.name + ', Lagos',
              hours: {},
              capacityPerSlot: 20,
            },
          })
        ).id,
    );
  }
  // Buyers join over the two years, so the Buyers report has new and
  // returning bidders, cohorts and a few heavy buyers (2026-12-10).
  const buyers: { id: string; wallet: string; session: string }[] = [];
  for (let i = 0; i < HISTORY_BUYERS; i++) {
    const email = `report-history-${randomUUID()}@example.test`;
    const user = await db.user.create({
      data: {
        name: historyBuyerName(i),
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    });
    const wallet = (await ledger.openWallet(user.id)).id;
    const session = await db.authSession.create({
      data: {
        userId: user.id,
        client: 'web',
        familyId: randomUUID(),
        deviceHash: hashPii('report-history:' + randomUUID(), 'auth-device'),
        accessHash: hashPii(randomUUID(), 'auth-token'),
        refreshHash: hashPii(randomUUID(), 'refresh'),
        // A session that ended long ago: bids need one, nobody can use it.
        createdAt: new Date(0),
        accessExpiresAt: new Date(3_600_000),
        expiresAt: new Date(3_600_000),
        revokedAt: new Date(60_000),
      },
    });
    buyers.push({ id: user.id, wallet, session: session.id });
  }
  const crowd = historyCrowd(
    plan.reduce((m, p) => Math.min(m, monthIndex(p.endAt)), Infinity),
  );
  await db.bidEngineRuntime.upsert({
    where: { namespace: REPORT_HISTORY_NAMESPACE },
    create: {
      namespace: REPORT_HISTORY_NAMESPACE,
      redisRunId: 'synthetic-only',
    },
    update: {},
  });
  const fee = await db.auctionFeePolicy.findFirstOrThrow({
    select: { version: true },
  });
  const condition =
    (await db.lot.findFirst({ select: { condition: true } }))?.condition ??
    'new';
  const CHUNK = 5000;
  for (let start = 0; start < plan.length; start += CHUNK) {
    const part = plan.slice(start, start + CHUNK);
    const ids = part.map(() => randomUUID());
    // The winner (and every bidder) of each lot, from the buyers active in
    // its month.
    const picks = part.map((p, i) => crowd.pick(p.endAt, start + i, 0));
    await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`
        INSERT INTO lots (id, title, description, condition, retail_price_kobo,
          start_price_kobo, category_id, location_id, start_at, end_at,
          original_run_time_ms, status, archived_at, created_at, updated_at)
        SELECT id, 'Report history lot', 'Synthetic closed lot for the Sales report history.',
          ${condition}, retail, 50000, category, location,
          end_at - make_interval(hours => run), end_at, run::bigint * 3600000,
          'closed', end_at, end_at - make_interval(hours => run), end_at
        FROM unnest(${ids}::uuid[], ${part.map((p) => p.retailKobo)}::bigint[],
          ${part.map((p) => categoryIds[p.category] ?? '')}::uuid[],
          ${part.map((p) => locationIds[p.location] ?? '')}::uuid[],
          ${part.map((p) => p.endAt)}::timestamptz[],
          ${part.map((p) => p.runHours)}::int[])
          AS t(id, retail, category, location, end_at, run)`;
        await tx.$executeRaw`
        INSERT INTO lot_settlements (lot_id, namespace, winner_id, group_id, hammer_kobo,
          fee_version, stream_id, barrier_id, end_at, closed_at, snapshot, status)
        SELECT id, ${REPORT_HISTORY_NAMESPACE},
          CASE WHEN hammer IS NULL THEN NULL ELSE winner END,
          CASE WHEN hammer IS NULL THEN NULL ELSE gen_random_uuid() END, hammer,
          ${fee.version}, 'history-' || n, 'history-' || n, end_at, end_at,
          '{}'::jsonb, CASE WHEN hammer IS NULL THEN 'unsold' ELSE 'frozen' END
        FROM unnest(${ids}::uuid[], ${part.map((p) => p.hammerKobo)}::bigint[],
          ${part.map((p) => p.endAt)}::timestamptz[],
          ${part.map((_, i) => start + i)}::int[],
          ${part.map((_, i) => buyers[picks[i] ?? 0]?.id ?? '')}::uuid[])
          AS t(id, hammer, end_at, n, winner)`;
        // Closed history is never searchable; drop the jobs the insert queued.
        await tx.$executeRaw`DELETE FROM search_index_jobs WHERE lot_id = ANY(${ids}::uuid[])`;
        const rows = {
          lot: [] as string[],
          at: [] as Date[],
          hammer: [] as number[],
          k: [] as number[],
          who: [] as number[],
        };
        part.forEach((p, i) => {
          for (let k = 1; k <= p.bids; k++) {
            rows.lot.push(ids[i] ?? '');
            rows.at.push(p.endAt);
            rows.hammer.push(p.hammerKobo ?? 0);
            rows.k.push(k);
            // The last bid is the winner's.
            rows.who.push(
              1 +
                (k === p.bids
                  ? (picks[i] ?? 0)
                  : crowd.pick(p.endAt, start + i, k)),
            );
          }
        });
        if (!rows.lot.length) return;
        const intentIds = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO bid_funding_intents (id, user_id, session_id, wallet_id, lot_id,
          group_id, request_key, request_hash, binding, namespace, max_kobo,
          bid_mode, total_kobo, reserved_kobo, fee_version, expires_at, status, created_at)
        SELECT gen_random_uuid(), (${buyers.map((b) => b.id)}::uuid[])[who],
          (${buyers.map((b) => b.session)}::uuid[])[who],
          (${buyers.map((b) => b.wallet)}::uuid[])[who], lot, gen_random_uuid(), gen_random_uuid(),
          repeat('0', 64), repeat('0', 64), ${REPORT_HISTORY_NAMESPACE},
          hammer, 'direct', hammer, 0, ${fee.version},
          end_at, 'released', end_at - make_interval(mins => k)
        FROM unnest(${rows.lot}::uuid[], ${rows.at}::timestamptz[],
          ${rows.hammer}::bigint[], ${rows.k}::int[], ${rows.who}::int[])
          AS t(lot, end_at, hammer, k, who)
        RETURNING id::text AS id`;
        await tx.$executeRaw`
        INSERT INTO bid_acceptances (id, namespace, stream_id, fingerprint, result, created_at)
        SELECT i.id, ${REPORT_HISTORY_NAMESPACE},
          -- Redis-style stream ids: milliseconds, then a sequence number.
          (extract(epoch FROM i.created_at) * 1000)::bigint::text || '-' ||
            (${start}::bigint * 100 + row_number() OVER (ORDER BY i.id))::text,
          repeat('0', 64), '{}'::jsonb, i.created_at
        FROM bid_funding_intents i WHERE i.id = ANY(${intentIds.map((r) => r.id)}::uuid[])`;
      },
      { timeout: 120_000 },
    );
  }
  return plan.length;
}

const HISTORY_BUYERS = 1200;
/**
 * Who is bidding each month: buyers join over the two years, many try once
 * and leave, most stay a few months, some stay for good; a few buy a lot.
 * Repeatable, so the same seed always gives the same report.
 */
function historyCrowd(firstMonth: number) {
  const buyers = Array.from({ length: HISTORY_BUYERS }, (_, i) => {
    const join = Math.floor(24 * unit(i * 3 + 1) ** 1.4);
    const r = unit(i * 3 + 2);
    const stay = r < 0.3 ? 1 : r < 0.85 ? 2 + Math.floor(unit(i * 7) * 9) : 99;
    return { join, leave: join + stay, weight: unit(i * 3 + 3) ** -1.3 };
  });
  const months = new Map<number, { who: number[]; sums: number[] }>();
  const at = (month: number) => {
    const found = months.get(month);
    if (found) return found;
    const who: number[] = [];
    const sums: number[] = [];
    let total = 0;
    buyers.forEach((b, i) => {
      if (b.join > month || b.leave <= month) return;
      total += b.weight;
      who.push(i);
      sums.push(total);
    });
    if (!who.length) {
      who.push(0);
      sums.push(1);
    }
    const made = { who, sums };
    months.set(month, made);
    return made;
  };
  return {
    /** A buyer (0-based) for bid `k` of lot `n`, weighted by how keen they are. */
    pick(endAt: Date, n: number, k: number) {
      const { who, sums } = at(monthIndex(endAt) - firstMonth);
      const target = unit(n * 31 + k) * (sums[sums.length - 1] ?? 1);
      let lo = 0;
      let hi = sums.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((sums[mid] ?? 0) < target) lo = mid + 1;
        else hi = mid;
      }
      return who[lo] ?? 0;
    },
  };
}
const monthIndex = (at: Date) => at.getUTCFullYear() * 12 + at.getUTCMonth();
/** A repeatable number in [0, 1) for each lot, so reruns match. */
const unit = (i: number) => {
  let x = (i + 1) * 2654435761;
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 2246822507) >>> 0;
  return ((x ^ (x >>> 13)) >>> 0) / 4294967296;
};
const firstNames = [
  'Adaeze',
  'Babatunde',
  'Chinedu',
  'Damilola',
  'Emeka',
  'Folake',
  'Gbenga',
  'Halima',
  'Ifeoma',
  'Jide',
  'Kemi',
  'Lanre',
  'Musa',
  'Ngozi',
  'Obinna',
  'Funmi',
  'Seun',
  'Tobi',
  'Uche',
  'Yetunde',
];
const surnames = [
  'Adeyemi',
  'Okafor',
  'Bello',
  'Eze',
  'Ogunleye',
  'Nwosu',
  'Abubakar',
  'Okeke',
  'Balogun',
  'Ibrahim',
  'Olawale',
  'Chukwu',
  'Danjuma',
  'Afolabi',
  'Umeh',
];
const historyBuyerName = (i: number) =>
  `${firstNames[i % firstNames.length]} ${surnames[Math.floor(i / firstNames.length) % surnames.length]}`;

/** Last day of the month before `now`'s, in Lagos. */
export const reportHistoryEnd = (now = new Date()) =>
  shiftDay(watDay(now).slice(0, 7) + '-01', -1);
