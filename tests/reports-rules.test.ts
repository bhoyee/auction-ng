import { describe, expect, it } from 'vitest';
import {
  allowedGroups,
  averageKobo,
  bucketOf,
  canOpenReport,
  compactNaira,
  describeRange,
  describeReport,
  heatCell,
  ratioPercent,
  reportBuckets,
  reportChange,
  reportComparisonRange,
  reportPath,
  reportQuerySchema,
  resolveReportRange,
  shiftYear,
  staffPermissionsFor,
  changeIsGood,
  reportFilters,
  wholeMonths,
} from '../packages/shared/src/index';
import {
  apportion,
  matrixRound,
  planReportHistory,
  REPORT_CATEGORIES,
  REPORT_LOCATIONS,
} from '../apps/api/prisma/report-history-seed';
import { heatmap, salesFigures } from '../apps/api/src/reports/report-service';

// Insights › Reports (2026-12-10): periods, comparisons and WAT days.
const at = (iso: string) => new Date(iso);
const q = (input: Record<string, unknown>) => reportQuerySchema.parse(input);

describe('report periods', () => {
  it('last 12 months are the twelve whole months before this one', () => {
    const r = resolveReportRange(
      q({ period: 'last12m' }),
      at('2026-12-10T09:00:00Z'),
    );
    expect(r).toMatchObject({
      from: '2025-12-01',
      to: '2026-11-30',
      group: 'month',
    });
    expect(r.previous).toEqual({ from: '2024-12-01', to: '2025-11-30' });
    expect(describeRange(r.from, r.to)).toBe('Dec 2025 – Nov 2026');
  });
  it('the period before a whole-month range is the same number of months', () => {
    expect(
      reportComparisonRange('2026-10-01', '2026-12-31', 'prev_period'),
    ).toEqual({
      from: '2026-07-01',
      to: '2026-09-30',
    });
  });
  it('the period before a day range has the same number of days', () => {
    const r = resolveReportRange(
      q({ period: '30d', compare: 'prev_period' }),
      at('2026-12-10T09:00:00Z'),
    );
    expect(r).toMatchObject({
      from: '2026-11-11',
      to: '2026-12-10',
      group: 'day',
    });
    expect(r.previous).toEqual({ from: '2026-10-12', to: '2026-11-10' });
  });
  it('quarter runs from the start of this quarter to today, by week', () => {
    const r = resolveReportRange(
      q({ period: 'quarter' }),
      at('2026-12-10T09:00:00Z'),
    );
    expect(r).toMatchObject({
      from: '2026-10-01',
      to: '2026-12-10',
      group: 'week',
    });
  });
  it('this year compared with the year before', () => {
    const r = resolveReportRange(
      q({ period: 'this_year' }),
      at('2026-03-02T09:00:00Z'),
    );
    expect(r.previous).toEqual({ from: '2025-01-01', to: '2025-03-02' });
  });
  it('custom ranges keep their dates and pick a sensible grouping', () => {
    const r = resolveReportRange(
      q({
        period: 'custom',
        from: '2026-01-05',
        to: '2026-02-03',
        compare: 'none',
      }),
    );
    expect(r).toMatchObject({
      from: '2026-01-05',
      to: '2026-02-03',
      group: 'day',
      previous: null,
    });
  });
  it('rejects a custom range without dates or the wrong way round', () => {
    expect(() => q({ period: 'custom' })).toThrow();
    expect(() =>
      q({ period: 'custom', from: '2026-02-01', to: '2026-01-01' }),
    ).toThrow();
    expect(() => q({ period: '30d', extra: 1 })).toThrow();
  });
  it('29 February becomes 28 February in a year without one, and back', () => {
    expect(shiftYear('2028-02-29')).toBe('2027-02-28');
    expect(shiftYear('2025-02-28', 3)).toBe('2028-02-28');
    expect(
      reportComparisonRange('2028-02-01', '2028-02-29', 'prev_year'),
    ).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
  });
  it('a leap-year February compared with the month before', () => {
    expect(
      reportComparisonRange('2028-02-01', '2028-02-29', 'prev_period'),
    ).toEqual({
      from: '2028-01-01',
      to: '2028-01-31',
    });
  });
  it('only offers groupings with 2 to 400 points, and ignores a bad choice', () => {
    expect(allowedGroups(30)).toEqual(['day', 'week']);
    expect(allowedGroups(365)).toEqual(['week', 'month']);
    expect(allowedGroups(1500)).toEqual(['month']);
    const r = resolveReportRange(
      q({ period: 'last12m', group: 'day' }),
      at('2026-12-10T09:00:00Z'),
    );
    expect(r.group).toBe('month');
  });
});

describe('WAT days and buckets', () => {
  it('11:30pm UTC on 31 Dec is already 1 Jan in Lagos', () => {
    const r = resolveReportRange(
      q({ period: '30d' }),
      at('2026-12-31T23:30:00Z'),
    );
    expect(r.to).toBe('2027-01-01');
  });
  it('weeks start on Monday and months on the 1st', () => {
    expect(bucketOf('2026-12-13', 'week')).toBe('2026-12-07');
    expect(bucketOf('2026-12-07', 'week')).toBe('2026-12-07');
    expect(bucketOf('2026-12-13', 'month')).toBe('2026-12-01');
    expect(reportBuckets('2026-11-28', '2026-12-08', 'week')).toEqual([
      '2026-11-23',
      '2026-11-30',
      '2026-12-07',
    ]);
  });
  it('heatmap blocks follow the Lagos clock', () => {
    // 23:30 UTC Sunday = 00:30 Monday in Lagos: Monday, 12–3am.
    expect(heatCell(at('2026-12-06T23:30:00Z'))).toEqual({
      weekday: 0,
      block: 0,
    });
    // 20:59 UTC Saturday = 21:59 Saturday: the 9–12am block.
    expect(heatCell(at('2026-12-05T20:59:00Z'))).toEqual({
      weekday: 5,
      block: 7,
    });
    expect(heatCell(at('2026-12-05T08:00:00Z'))).toEqual({
      weekday: 5,
      block: 3,
    });
  });
});

describe('report figures', () => {
  it('sales KPIs follow the metrics.ts definitions', () => {
    const f = salesFigures({
      closed: 60141n,
      sold: 51781n,
      gmv: 78_350_000_000n,
      retail: 187_440_191_388n,
      bids: 300_000n,
    });
    expect(f.gmv).toBe(78_350_000_000);
    expect(f.sellThrough).toBe(86.1);
    expect(f.averageHammer).toBe(1_513_100);
    expect(f.recovery).toBe(41.8);
    expect(f.bidsPerLot).toBe(5);
  });
  it('averages round half up to the kobo and empty periods have none', () => {
    expect(averageKobo(5, 2)).toBe(3);
    expect(averageKobo(0, 0)).toBeNull();
    expect(ratioPercent(1, 0)).toBeNull();
  });
  it('changes: percent for money and counts, points for rates', () => {
    expect(reportChange('money', 189, 100)).toEqual({ value: 89, unit: '%' });
    expect(reportChange('percent', 41.8, 39.5)).toEqual({
      value: 2.3,
      unit: 'pts',
    });
    expect(reportChange('money', 5, 0)).toBeNull();
    expect(reportChange('count', 5, null)).toBeNull();
    expect(changeIsGood('down', 5)).toBe(false);
    expect(changeIsGood('up', 5)).toBe(true);
  });
  it('compact naira', () => {
    expect(compactNaira(78_350_000_000)).toBe('₦783.5M');
    expect(compactNaira(121_000_000_000)).toBe('₦1.21bn');
    expect(compactNaira(2_360_000)).toBe('₦23.6k');
  });
  it('heatmap: average bids per lot per cell, best cell and weakest block', () => {
    const h = heatmap([
      { weekday: 5, block: 7, closed: 10n, bids: 94n },
      { weekday: 0, block: 1, closed: 10n, bids: 22n },
      { weekday: 0, block: 6, closed: 4n, bids: 30n },
    ]);
    expect(h.cells[5]?.[7]).toBe(9.4);
    expect(h.cells[0]?.[6]).toBe(7.5);
    expect(h.cells[3]?.[3]).toBeNull();
    expect(h.takeaway).toBe(
      'Saturday 9pm–midnight gets the most bids (9.4 a lot). 3–6am is the weakest time for a lot to end.',
    );
  });
  it('the header sentence says what the report shows', () => {
    expect(
      describeReport(
        {
          from: '2025-12-01',
          to: '2026-11-30',
          group: 'month',
          previous: { from: '2024-12-01', to: '2025-11-30' },
        },
        'prev_year',
        { location: null, category: null },
        'a sale counts on the day its lot closed (WAT)',
      ),
    ).toBe(
      'Dec 2025 – Nov 2026 · by month · all locations · vs the year before · a sale counts on the day its lot closed (WAT)',
    );
    expect(
      reportPath('sales', { period: 'quarter', compare: 'prev_period' }),
    ).toBe('/reports/sales?period=quarter&compare=prev_period');
  });
});

describe('report permissions', () => {
  it('managers see all but Finance; finance sees all; support needs lead', () => {
    const manager = staffPermissionsFor('manager');
    expect(canOpenReport('sales', manager)).toBe(true);
    expect(canOpenReport('support', manager)).toBe(true);
    expect(canOpenReport('finance', manager)).toBe(false);
    const finance = staffPermissionsFor('finance');
    expect(canOpenReport('finance', finance)).toBe(true);
    expect(canOpenReport('sales', finance)).toBe(true);
    const support = staffPermissionsFor('support');
    expect(canOpenReport('sales', support)).toBe(false);
    expect(canOpenReport('support', support)).toBe(false);
    expect(
      canOpenReport(
        'support',
        staffPermissionsFor('support', ['support.lead']),
      ),
    ).toBe(true);
    expect(
      staffPermissionsFor('intake').some((p) => p.startsWith('reports.')),
    ).toBe(false);
    expect(manager).not.toContain('reports.manage');
    expect(staffPermissionsFor('admin')).toContain('reports.manage');
  });
});

describe('mockup history seed', () => {
  it('apportion and matrixRound keep totals exact', () => {
    expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
    const m = matrixRound([360, 400, 420], [500, 380, 300]);
    expect(m.map((r) => r.reduce((a, b) => a + b, 0))).toEqual([360, 400, 420]);
    expect(
      [0, 1, 2].map((j) => m.reduce((a, r) => a + (r[j] ?? 0), 0)),
    ).toEqual([500, 380, 300]);
  });
  it('matches the mockup: ₦783.5M by month, 51,781 sold, exact category totals', () => {
    const lots = planReportHistory(at('2026-12-10T09:00:00Z'), false);
    const current = lots.filter((l) => l.endAt >= at('2025-11-30T23:00:00Z'));
    const sold = current.filter((l) => l.hammerKobo !== null);
    const gmv = sold.reduce((a, l) => a + (l.hammerKobo ?? 0), 0);
    expect(gmv).toBe(78_350_000_000);
    expect(sold.length).toBe(51781);
    expect(current.length).toBe(60141);
    expect(averageKobo(gmv, sold.length)).toBe(1_513_103);
    expect(describeRange('2026-09-01', '2026-09-30')).toBe('Sep 2026');
    expect(describeRange('2026-09-07', '2026-12-10')).toBe(
      '7 Sep – 10 Dec 2026',
    );
    // Dec 36 … Nov 98.6 (₦M), month by month in Lagos time.
    const byMonth = new Map<string, number>();
    for (const l of sold) {
      const m = new Date(l.endAt.getTime() + 3_600_000)
        .toISOString()
        .slice(0, 7);
      byMonth.set(m, (byMonth.get(m) ?? 0) + (l.hammerKobo ?? 0));
    }
    expect([...byMonth.entries()].sort().map(([, v]) => v / 1e8)).toEqual([
      36, 40, 42, 49, 54, 61, 66, 74, 80, 88.9, 94, 98.6,
    ]);
    REPORT_CATEGORIES.forEach((c, i) => {
      const mine = sold.filter((l) => l.category === i);
      expect(mine.length).toBe(c.sold);
      expect(mine.reduce((a, l) => a + (l.hammerKobo ?? 0), 0)).toBe(
        c.units * 1e7,
      );
      const closed = current.filter((l) => l.category === i).length;
      expect(Math.round((c.sold / closed) * 100)).toBe(c.sellThrough);
    });
    REPORT_LOCATIONS.forEach((loc, i) => {
      const mine = sold.filter((l) => l.location === i);
      expect(mine.length).toBe(loc.sold);
      expect(mine.reduce((a, l) => a + (l.hammerKobo ?? 0), 0)).toBe(
        loc.units * 1e7,
      );
    });
    const retail = sold.reduce((a, l) => a + l.retailKobo, 0);
    expect(ratioPercent(gmv, retail)).toBe(41.8);
    expect(sold.every((l) => (l.hammerKobo ?? 0) > 0)).toBe(true);
  });
});

// Reports part 2 (2026-12-10).
describe('report settings per report', () => {
  it('Finance works in whole months, capped at today', () => {
    const r = resolveReportRange(
      reportQuerySchema.parse({ period: '30d', compare: 'prev_year' }),
      new Date('2026-12-10T09:00:00Z'),
    );
    const m = wholeMonths(r, '2026-12-10');
    expect(m).toMatchObject({
      from: '2026-11-01',
      to: '2026-12-10',
      previous: { from: '2025-11-01', to: '2025-12-31' },
      group: 'month',
      groups: ['month'],
    });
    expect(wholeMonths({ ...r, previous: null }, '2026-12-10').previous).toBe(
      null,
    );
  });
  it('each report uses only its own filters, and says so in the header', () => {
    expect(reportFilters.finance).toEqual({
      location: false,
      category: false,
      groups: false,
    });
    expect(reportFilters.operations.location).toBe(true);
    expect(reportFilters.support.category).toBe(false);
    const range = {
      from: '2026-11-01',
      to: '2026-11-30',
      group: 'day' as const,
      previous: null,
    };
    expect(describeReport(range, 'none', { category: null }, 'rule')).toBe(
      'Nov 2026 · by day · rule',
    );
    expect(
      describeReport(range, 'none', { location: null, category: null }, 'rule'),
    ).toContain('all locations');
  });
});
