import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  overviewResponseSchema,
  reportDrillSchema,
  reportResponseSchema,
  reportsOverviewSchema,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { encryptPii, hashPii } from '../src/security/pii';
import {
  REPORT_CATEGORIES,
  seedReportHistory,
} from '../prisma/report-history-seed';

// Insights › Reports part 1 (2026-12-10): the Sales report reads the same
// aggregates as the Overview, shows the owner's mockup numbers for the seeded
// history, and only opens for staff allowed to see it.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
let admin: Who, manager: Who, finance: Who, support: Who, intake: Who;

beforeAll(async () => {
  const url = process.env.REPORTS_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated reports database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  admin = await person('admin');
  manager = await person('manager');
  finance = await person('finance');
  support = await person('support');
  intake = await person('intake');
  await seedReportHistory(ledger, { bids: true });
  await new OverviewMaintenance(ledger).refresh(true);
}, 600_000);
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

async function person(role: string): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: `Test ${role}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
    },
  });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      staffAuthenticated: true,
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 3600000),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  return { token, device, userId: user.id };
}
const get = (who: Who, path: string) =>
  fetch(base + path, {
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
    },
  });

describe('Sales report', () => {
  it('shows the mockup numbers for the last 12 months, vs the year before', async () => {
    const started = Date.now();
    const res = await get(
      admin,
      '/admin/reports/sales?period=last12m&compare=prev_year',
    );
    expect(res.status).toBe(200);
    // Budget: under 1.5 s for 12 months of data, read from aggregates.
    expect(Date.now() - started).toBeLessThan(1500);
    const r = reportResponseSchema.parse(await res.json());
    expect(r.status).toBe('ready');
    const k = Object.fromEntries(r.kpis.map((x) => [x.metric, x]));
    expect(k.gmv?.value).toBe(78_350_000_000);
    expect(k.lotsSold?.value).toBe(51781);
    expect(k.lotsSold?.note).toBe('86.1% sell-through');
    expect(k.averageHammer?.value).toBe(1_513_100);
    expect(k.recoveryRate?.value).toBe(41.8);
    expect(k.gmv?.previous).toBe(41_460_000_000);
    expect(r.description).toMatch(
      / · by month · all locations · vs the year before · a sale counts on the day its lot closed \(WAT\)$/,
    );
    expect(r.chart.points.map((p) => (p.values.gmv ?? 0) / 1e8)).toEqual([
      36, 40, 42, 49, 54, 61, 66, 74, 80, 88.9, 94, 98.6,
    ]);
    expect(r.chart.points.every((p) => p.previous !== null)).toBe(true);
    const categories = r.tables.find((t) => t.id === 'categories');
    expect(categories?.rows.map((row) => row.cells.name)).toEqual(
      REPORT_CATEGORIES.map((c) => c.name),
    );
    // Rows add up exactly to the totals row.
    const sum = (key: string) =>
      categories?.rows.reduce((a, row) => a + Number(row.cells[key] ?? 0), 0);
    expect(sum('gmv')).toBe(categories?.totals?.gmv);
    expect(sum('sold')).toBe(categories?.totals?.sold);
    expect(categories?.rows[0]?.cells).toMatchObject({
      gmv: 19_480_000_000,
      sold: 10754,
      averageHammer: 1_811_400,
    });
    expect(Math.round(Number(categories?.rows[0]?.cells.sellThrough))).toBe(91);
    const locations = r.tables.find((t) => t.id === 'locations');
    expect(
      locations?.rows.map((row) => [
        row.cells.name,
        row.cells.gmv,
        row.cells.sold,
      ]),
    ).toEqual([
      ['Ikeja hub', 48_580_000_000, 32104],
      ['Lekki hub', 29_770_000_000, 19677],
    ]);
    // Weekend evenings get the most bids, as in the mockup.
    const sat = r.heatmap?.cells[5] ?? [];
    expect(Math.max(...sat.map((v) => v ?? 0))).toBeGreaterThan(8);
    expect(r.heatmap?.takeaway).toMatch(/gets the most bids/);
  });

  it('a number on the report equals the same number on the Overview', async () => {
    const r = reportResponseSchema.parse(
      await (
        await get(admin, '/admin/reports/sales?period=last12m&compare=none')
      ).json(),
    );
    const o = overviewResponseSchema.parse(
      await (
        await get(
          admin,
          `/staff/analytics/overview/kpis?from=${r.range.from}&to=${r.range.to}&compare=none`,
        )
      ).json(),
    );
    const kpi = (id: string) => o.data?.kpis.find((x) => x.id === id)?.value;
    expect(kpi('gmv')).toBe(r.kpis.find((x) => x.metric === 'gmv')?.value);
    expect(kpi('lotsSold')).toBe(
      r.kpis.find((x) => x.metric === 'lotsSold')?.value,
    );
    // And it ties back to the settled lots themselves.
    const [direct] = await ledger.db.$queryRaw<{ value: bigint }[]>`
      SELECT sum(hammer_kobo)::bigint AS value FROM lot_settlements
      WHERE winner_id IS NOT NULL
        AND (end_at AT TIME ZONE 'Africa/Lagos')::date BETWEEN ${r.range.from}::date AND ${r.range.to}::date`;
    expect(BigInt(r.kpis[0]?.value ?? -1)).toBe(direct?.value);
  });

  it('a seeded month: category and location filters still add up', async () => {
    const full = reportResponseSchema.parse(
      await (
        await get(admin, '/admin/reports/sales?period=last12m&compare=none')
      ).json(),
    );
    const phones = full.filters.categories.find((c) => c.name === 'Phones');
    const ikeja = full.filters.locations.find((l) => l.name === 'Ikeja hub');
    const month = `period=custom&from=${full.range.to.slice(0, 7)}-01&to=${full.range.to}&compare=prev_period`;
    const one = reportResponseSchema.parse(
      await (
        await get(admin, `/admin/reports/sales?${month}&category=${phones?.id}`)
      ).json(),
    );
    const all = reportResponseSchema.parse(
      await (await get(admin, `/admin/reports/sales?${month}`)).json(),
    );
    const row = all.tables[0]?.rows.find((x) => x.id === phones?.id);
    expect(one.kpis[0]?.value).toBe(row?.cells.gmv);
    expect(one.description).toContain('Phones');
    const here = reportResponseSchema.parse(
      await (
        await get(admin, `/admin/reports/sales?${month}&location=${ikeja?.id}`)
      ).json(),
    );
    const there = all.tables[1]?.rows.find((x) => x.id === ikeja?.id);
    expect(here.kpis[0]?.value).toBe(there?.cells.gmv);
    expect(all.chart.points).toHaveLength(Number(full.range.to.slice(8)));
  });

  it('drills into a category: its trend and highest hammers', async () => {
    const full = reportResponseSchema.parse(
      await (
        await get(
          admin,
          '/admin/reports/sales?period=quarter&compare=prev_period',
        )
      ).json(),
    );
    const phones = full.filters.categories.find((c) => c.name === 'Phones');
    const res = await get(
      admin,
      `/admin/reports/sales/category/${phones?.id}?period=last12m`,
    );
    expect(res.status).toBe(200);
    const d = reportDrillSchema.parse(await res.json());
    expect(d.name).toBe('Phones');
    expect(d.chart.points.reduce((a, p) => a + (p.values.gmv ?? 0), 0)).toBe(
      19_480_000_000,
    );
    expect(d.topLots).toHaveLength(10);
    const hammers = d.topLots.map((l) => l.hammerKobo);
    expect([...hammers].sort((a, b) => b - a)).toEqual(hammers);
    expect(full.chart.points.every((p) => p.previous !== null)).toBe(true);
  });

  it('rejects unknown settings and bad dates with a clear message', async () => {
    expect(
      (await get(admin, '/admin/reports/sales?period=forever')).status,
    ).toBe(400);
    expect(
      (await get(admin, '/admin/reports/sales?period=custom')).status,
    ).toBe(400);
    expect((await get(admin, '/admin/reports/sales?debug=1')).status).toBe(400);
    expect(
      (await get(admin, `/admin/reports/sales?category=${randomUUID()}`))
        .status,
    ).toBe(404);
  });
});

describe('report permissions', () => {
  it('admin, manager and finance open Sales; support and intake cannot', async () => {
    expect((await get(manager, '/admin/reports/sales')).status).toBe(200);
    expect((await get(finance, '/admin/reports/sales')).status).toBe(200);
    expect((await get(support, '/admin/reports/sales')).status).toBe(403);
    expect((await get(intake, '/admin/reports/sales')).status).toBe(403);
    expect((await get(intake, '/admin/reports')).status).toBe(403);
    expect((await fetch(base + '/admin/reports/sales')).status).toBe(401);
  });
  it('the Reports page lists only the reports each person may open', async () => {
    const a = reportsOverviewSchema.parse(
      await (await get(admin, '/admin/reports')).json(),
    );
    expect(a.cards.map((c) => c.report)).toEqual([
      'sales',
      'auctions',
      'inventory',
      'buyers',
      'finance',
      'operations',
      'support',
    ]);
    expect(a.canManage).toBe(true);
    const sales = a.cards[0];
    expect(sales?.value).toBe(78_350_000_000);
    expect(sales?.spark).toHaveLength(12);
    const m = reportsOverviewSchema.parse(
      await (await get(manager, '/admin/reports')).json(),
    );
    expect(m.cards.map((c) => c.report)).not.toContain('finance');
    expect(m.canManage).toBe(false);
    const f = reportsOverviewSchema.parse(
      await (await get(finance, '/admin/reports')).json(),
    );
    expect(f.cards.map((c) => c.report)).toContain('finance');
    expect(f.cards.map((c) => c.report)).not.toContain('support');
  });
  it('reading a report never moves money', async () => {
    const before = await ledger.db.ledgerEntry.count();
    await get(admin, '/admin/reports/sales?period=this_year');
    expect(await ledger.db.ledgerEntry.count()).toBe(before);
  });
});
