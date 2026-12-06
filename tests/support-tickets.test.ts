import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SLA_TARGETS,
  DEFAULT_SUPPORT_HOURS,
  addSupportMinutes,
  canMoveTicket,
  firstReplyDue,
  formatSupportMinutes,
  formatTicketNo,
  isWithinSupportHours,
  legacySupportStatus,
  nextSupportOpening,
  parseTicketNo,
  pickSupportAgent,
  supportBulkActionSchema,
  supportMinutesBetween,
  supportSettingsSchema,
  supportSlaView,
  supportTicketActionSchema,
  supportTicketStates,
} from '../packages/shared/src/support-tickets';

// Lagos is UTC+1: 08:00 WAT = 07:00Z, 20:00 WAT = 19:00Z.
const at = (iso: string) => new Date(iso);
const hours = DEFAULT_SUPPORT_HOURS;

describe('support hours (8am to 8pm Lagos, every day)', () => {
  it.each([
    ['2026-12-07T06:59:59Z', false],
    ['2026-12-07T07:00:00Z', true],
    ['2026-12-07T18:59:59Z', true],
    ['2026-12-07T19:00:00Z', false],
    ['2026-12-06T23:30:00Z', false],
  ])('%s open: %s', (iso, open) => {
    expect(isWithinSupportHours(at(iso), hours)).toBe(open);
  });

  it('counts only support time towards an SLA', () => {
    // 7:58pm WAT + 5 support minutes = 8:03am next day.
    expect(addSupportMinutes(at('2026-12-07T18:58:00Z'), 5, hours)).toEqual(
      at('2026-12-08T07:03:00Z'),
    );
    // 9pm WAT, 5 minutes: 8:05am.
    expect(addSupportMinutes(at('2026-12-07T20:00:00Z'), 5, hours)).toEqual(
      at('2026-12-08T07:05:00Z'),
    );
    // 2 hours from 7pm WAT: 1 hour today, 1 hour tomorrow from 8am.
    expect(addSupportMinutes(at('2026-12-07T18:00:00Z'), 120, hours)).toEqual(
      at('2026-12-08T08:00:00Z'),
    );
    // Inside hours it is plain clock time.
    expect(addSupportMinutes(at('2026-12-07T10:00:00Z'), 240, hours)).toEqual(
      at('2026-12-07T14:00:00Z'),
    );
    // Exactly at closing still counts as today.
    expect(addSupportMinutes(at('2026-12-07T18:55:00Z'), 5, hours)).toEqual(
      at('2026-12-07T19:00:00Z'),
    );
  });

  it('skips closed weekdays', () => {
    const weekdays = { ...hours, openDays: [1, 2, 3, 4, 5] };
    // Friday 2026-12-11 7:59pm WAT + 2 min → Monday 8:01am.
    expect(addSupportMinutes(at('2026-12-11T18:59:00Z'), 2, weekdays)).toEqual(
      at('2026-12-14T07:01:00Z'),
    );
    expect(nextSupportOpening(at('2026-12-12T10:00:00Z'), weekdays)).toEqual(
      at('2026-12-14T07:00:00Z'),
    );
  });

  it('measures support minutes between two times', () => {
    expect(
      supportMinutesBetween(
        at('2026-12-07T18:30:00Z'),
        at('2026-12-08T07:30:00Z'),
        hours,
      ),
    ).toBe(60);
    expect(
      supportMinutesBetween(
        at('2026-12-08T07:30:00Z'),
        at('2026-12-07T18:30:00Z'),
        hours,
      ),
    ).toBe(0);
  });

  it('uses 5 minutes for chats and 2 hours for email and tickets', () => {
    const from = at('2026-12-07T09:00:00Z');
    expect(
      firstReplyDue('live_chat', from, hours, DEFAULT_SLA_TARGETS),
    ).toEqual(at('2026-12-07T09:05:00Z'));
    expect(firstReplyDue('email', from, hours, DEFAULT_SLA_TARGETS)).toEqual(
      at('2026-12-07T11:00:00Z'),
    );
    expect(firstReplyDue('ticket', from, hours, DEFAULT_SLA_TARGETS)).toEqual(
      at('2026-12-07T11:00:00Z'),
    );
  });

  it('refuses impossible hours and negative minutes', () => {
    expect(() =>
      addSupportMinutes(at('2026-12-07T09:00:00Z'), 5, {
        ...hours,
        opensMinute: 1200,
        closesMinute: 480,
      }),
    ).toThrow(RangeError);
    expect(() =>
      addSupportMinutes(at('2026-12-07T09:00:00Z'), -1, hours),
    ).toThrow(RangeError);
    expect(
      supportSettingsSchema.safeParse({
        opensMinute: 600,
        closesMinute: 600,
        openDays: [1],
        chatFirstReplyMinutes: 5,
        ticketFirstReplyMinutes: 120,
        nextReplyMinutes: 240,
        defaultChatLimit: 4,
        autoCloseHours: 72,
        awayAfterMinutes: 10,
      }).success,
    ).toBe(false);
  });
});

describe('SLA labels', () => {
  const now = at('2026-12-07T09:00:00Z');
  it('reads left, soon, past and paused', () => {
    expect(
      supportSlaView({
        state: 'open',
        channel: 'email',
        dueAt: at('2026-12-07T09:38:00Z'),
        now,
      }),
    ).toEqual({ tone: 'ok', minutes: 38 });
    expect(
      supportSlaView({
        state: 'open',
        channel: 'email',
        dueAt: at('2026-12-07T09:20:00Z'),
        now,
      }).tone,
    ).toBe('soon');
    expect(
      supportSlaView({
        state: 'open',
        channel: 'email',
        dueAt: at('2026-12-07T08:20:00Z'),
        now,
      }),
    ).toEqual({ tone: 'breached', minutes: 40 });
    expect(
      supportSlaView({
        state: 'waiting_buyer',
        channel: 'ticket',
        dueAt: at('2026-12-07T08:20:00Z'),
        now,
      }).tone,
    ).toBe('paused');
    expect(
      supportSlaView({ state: 'solved', channel: 'ticket', dueAt: null, now })
        .tone,
    ).toBe('none');
  });
  it.each([
    [0, '0m'],
    [38, '38m'],
    [110, '1h 50m'],
    [120, '2h'],
    [1440, '1d'],
    [3000, '2d 2h'],
    [45211, '31d 9h 31m'],
  ])('%d minutes → %s', (m, label) => {
    expect(formatSupportMinutes(m)).toBe(label);
  });
});

describe('round-robin routing', () => {
  const base = { presence: 'online' as const, chatLimit: 4, load: 0 };
  it('gives the chat to whoever was assigned longest ago, never first', () => {
    const pick = pickSupportAgent([
      { ...base, userId: 'b', lastAssignedAt: at('2026-12-07T09:00:00Z') },
      { ...base, userId: 'a', lastAssignedAt: at('2026-12-07T08:00:00Z') },
      { ...base, userId: 'c', lastAssignedAt: null },
    ]);
    expect(pick?.userId).toBe('c');
  });
  it('skips agents who are away, offline or full', () => {
    expect(
      pickSupportAgent([
        { ...base, userId: 'a', presence: 'away', lastAssignedAt: null },
        { ...base, userId: 'b', presence: 'offline', lastAssignedAt: null },
        { ...base, userId: 'c', load: 4, lastAssignedAt: null },
      ]),
    ).toBeUndefined();
    expect(
      pickSupportAgent([
        { ...base, userId: 'c', load: 4, lastAssignedAt: null },
        {
          ...base,
          userId: 'd',
          load: 3,
          lastAssignedAt: at('2026-12-07T09:00:00Z'),
        },
      ])?.userId,
    ).toBe('d');
  });
});

describe('ticket states', () => {
  it('keeps the older buyer-app words in step', () => {
    for (const state of supportTicketStates) {
      const legacy = legacySupportStatus(state);
      expect(['open', 'in_progress', 'resolved']).toContain(legacy.status);
    }
    expect(legacySupportStatus('waiting')).toEqual({
      status: 'open',
      mode: 'human',
    });
    expect(legacySupportStatus('waiting_buyer').status).toBe('in_progress');
    expect(legacySupportStatus('closed').status).toBe('resolved');
  });
  it('allows only sensible hand moves; closed is final', () => {
    expect(canMoveTicket('open', 'waiting_buyer')).toBe(true);
    expect(canMoveTicket('solved', 'open')).toBe(true);
    expect(canMoveTicket('closed', 'open')).toBe(false);
    expect(canMoveTicket('waiting', 'waiting_buyer')).toBe(false);
  });
  it('formats and reads ticket numbers', () => {
    expect(formatTicketNo(7)).toBe('T-0007');
    expect(formatTicketNo(4421)).toBe('T-4421');
    expect(parseTicketNo('t-4421')).toBe(4421);
    expect(parseTicketNo('4421')).toBe(4421);
    expect(parseTicketNo('PAY-1')).toBeUndefined();
  });
  it('validates actions strictly', () => {
    const key = '00000000-0000-4000-8000-000000000000';
    expect(
      supportTicketActionSchema.safeParse({
        action: 'tags',
        tags: ['Missed-Webhook'],
        expectedVersion: 1,
        idempotencyKey: key,
      }).data,
    ).toMatchObject({ tags: ['missed-webhook'] });
    expect(
      supportTicketActionSchema.safeParse({
        action: 'state',
        state: 'closed',
        expectedVersion: 1,
        idempotencyKey: key,
      }).success,
    ).toBe(false);
    expect(
      supportBulkActionSchema.safeParse({
        ids: [key],
        action: 'priority',
        idempotencyKey: key,
      }).success,
    ).toBe(false);
  });
});
