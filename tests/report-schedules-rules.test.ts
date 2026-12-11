import { describe, expect, it } from 'vitest';
import {
  nextRunAt,
  scheduleInputSchema,
  scheduleLabel,
  schedulePeriod,
  scheduleReportQuery,
} from '../packages/shared/src/index';

const daily = {
  frequency: 'daily',
  sendHour: 7,
  weekday: null,
  monthDay: null,
} as const;
const weekly = {
  frequency: 'weekly',
  sendHour: 7,
  weekday: 1,
  monthDay: null,
} as const;
const monthly = {
  frequency: 'monthly',
  sendHour: 7,
  weekday: null,
  monthDay: 1,
} as const;

describe('scheduled report timing (Lagos, UTC+1)', () => {
  it('finds the next send after now, in Lagos time', () => {
    // 06:59 Lagos on Fri 11 Dec 2026 → 07:00 Lagos the same day (06:00 UTC).
    expect(
      nextRunAt(daily, new Date('2026-12-11T05:59:00Z')).toISOString(),
    ).toBe('2026-12-11T06:00:00.000Z');
    // Exactly at the send time → tomorrow.
    expect(
      nextRunAt(daily, new Date('2026-12-11T06:00:00Z')).toISOString(),
    ).toBe('2026-12-12T06:00:00.000Z');
    // 23:30 UTC on 11 Dec is already 12 Dec in Lagos.
    expect(
      nextRunAt(
        { ...daily, sendHour: 0 },
        new Date('2026-12-11T23:30:00Z'),
      ).toISOString(),
    ).toBe('2026-12-12T23:00:00.000Z');
    // Fri 11 Dec → Monday 14 Dec.
    expect(
      nextRunAt(weekly, new Date('2026-12-11T10:00:00Z')).toISOString(),
    ).toBe('2026-12-14T06:00:00.000Z');
    // 11 Dec → 1 Jan, across the year end.
    expect(
      nextRunAt(monthly, new Date('2026-12-11T10:00:00Z')).toISOString(),
    ).toBe('2027-01-01T06:00:00.000Z');
    // The 28th exists in February.
    expect(
      nextRunAt(
        { ...monthly, monthDay: 28 },
        new Date('2027-02-01T10:00:00Z'),
      ).toISOString(),
    ).toBe('2027-02-28T06:00:00.000Z');
  });

  it('covers yesterday, last week or last month', () => {
    const at = new Date('2026-12-14T06:00:00Z'); // Monday 14 Dec, 07:00 Lagos
    expect(schedulePeriod('daily', at)).toEqual({
      from: '2026-12-13',
      to: '2026-12-13',
    });
    expect(schedulePeriod('weekly', at)).toEqual({
      from: '2026-12-07',
      to: '2026-12-13',
    });
    expect(schedulePeriod('monthly', at)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    // January sends cover December of the year before.
    expect(schedulePeriod('monthly', new Date('2027-01-01T06:00:00Z'))).toEqual(
      {
        from: '2026-12-01',
        to: '2026-12-31',
      },
    );
    // A Sunday send covers the week before, not the week still running.
    expect(schedulePeriod('weekly', new Date('2026-12-13T06:00:00Z'))).toEqual({
      from: '2026-11-30',
      to: '2026-12-06',
    });
    // Late after downtime (Wed): still the latest whole week, once.
    expect(schedulePeriod('weekly', new Date('2026-12-16T12:00:00Z'))).toEqual({
      from: '2026-12-07',
      to: '2026-12-13',
    });
    // 00:30 Lagos on 14 Dec is 23:30 UTC on 13 Dec.
    expect(schedulePeriod('daily', new Date('2026-12-13T23:30:00Z'))).toEqual({
      from: '2026-12-13',
      to: '2026-12-13',
    });
  });

  it('turns a period into report settings', () => {
    expect(
      scheduleReportQuery(
        'monthly',
        { location: 'all', category: 'all', compare: 'prev_year' },
        { from: '2026-11-01', to: '2026-11-30' },
      ),
    ).toEqual({
      period: 'custom',
      from: '2026-11-01',
      to: '2026-11-30',
      group: 'week',
      compare: 'prev_year',
      location: 'all',
      category: 'all',
    });
  });

  it('labels schedules in plain words', () => {
    expect(scheduleLabel(daily)).toBe('Daily at 7:00 am');
    expect(scheduleLabel({ ...weekly, sendHour: 18 })).toBe(
      'Weekly on Monday at 6:00 pm',
    );
    expect(scheduleLabel({ ...monthly, monthDay: 22 })).toBe(
      'Monthly on the 22nd at 7:00 am',
    );
    expect(scheduleLabel({ ...monthly, monthDay: 11 })).toBe(
      'Monthly on the 11th at 7:00 am',
    );
    expect(scheduleLabel({ ...daily, sendHour: 0 })).toBe('Daily at 12:00 am');
  });

  it('checks the input', () => {
    const base = {
      report: 'sales',
      formats: ['pdf'],
      frequency: 'weekly',
      sendHour: 7,
      admins: ['00000000-0000-4000-8000-000000000001'],
    };
    expect(scheduleInputSchema.safeParse(base).success).toBe(false); // no weekday
    expect(
      scheduleInputSchema.parse({ ...base, weekday: 1, monthDay: 5 }),
    ).toMatchObject({
      weekday: 1,
      monthDay: null,
    });
    expect(
      scheduleInputSchema.safeParse({
        ...base,
        weekday: 1,
        formats: ['pdf', 'pdf'],
      }).success,
    ).toBe(false);
    expect(
      scheduleInputSchema.safeParse({
        ...base,
        weekday: 1,
        emails: ['not-an-email'],
      }).success,
    ).toBe(false);
    expect(
      scheduleInputSchema.safeParse({ ...base, weekday: 1, extra: true })
        .success,
    ).toBe(false);
    expect(
      scheduleInputSchema.safeParse({
        ...base,
        weekday: 1,
        admins: [],
        emails: [],
      }).success,
    ).toBe(false);
  });
});
