import { describe, expect, it } from 'vitest';
import {
  scrubSupportEventData,
  supportRetentionDays,
  supportRetentionEnabled,
} from '../apps/api/src/support/support-retention';

// Support part 4: what survives in ticket history after a chat is cleared.
describe('clearing ticket history', () => {
  it('keeps codes, numbers, dates and ids; drops anything written', () => {
    expect(
      scrubSupportEventData({
        to: 'solved',
        from: 'open',
        flow: 'topup',
        outcome: 'handoff',
        woke: true,
        minutes: 12,
        until: '2026-12-07T08:00:00.000Z',
        assigneeId: '6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b',
        note: 'Buyer was rude, phone 08031234567',
        reason: 'Customer asked twice',
        tags: ['missed-webhook'],
        'Free Text Key': 'x',
        nested: { text: 'secret' },
      }),
    ).toEqual({
      to: 'solved',
      from: 'open',
      flow: 'topup',
      outcome: 'handoff',
      woke: true,
      minutes: 12,
      until: '2026-12-07T08:00:00.000Z',
      assigneeId: '6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b',
    });
    expect(scrubSupportEventData(null)).toEqual({});
    expect(scrubSupportEventData(['a'])).toEqual({});
  });
  it('keeps chats at least a year, 2 years by default, and can pause', () => {
    expect(supportRetentionDays(undefined)).toBe(730);
    expect(supportRetentionDays('1095')).toBe(1095);
    expect(supportRetentionDays('30')).toBe(730);
    expect(supportRetentionDays('abc')).toBe(730);
    expect(supportRetentionEnabled(undefined)).toBe(true);
    expect(supportRetentionEnabled('false')).toBe(false);
    expect(supportRetentionEnabled(' FALSE ')).toBe(false);
    expect(supportRetentionEnabled('true')).toBe(true);
  });
});
