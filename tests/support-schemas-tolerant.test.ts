import { describe, expect, it } from 'vitest';
import {
  supportCardsSchema,
  supportHomeSchema,
  supportMessageSchema,
} from '../packages/shared/src/support-schemas';
import { helpArticleSummarySchema } from '../packages/shared/src/help-articles';

// Installed mobile apps parse support responses with these schemas, so a
// newer server must never break them (support part 3b): unknown fields are
// dropped, unknown cards and buttons are skipped, known ones still parse.
const message = {
  id: '6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b',
  author: 'assistant',
  authorName: 'GiddyDeal assistant',
  text: 'We received ₦100,000.',
  internal: false,
  createdAt: '2026-12-06T07:02:00.000Z',
  attachments: [],
  sequence: 3,
};

describe('support response schemas tolerate a newer server', () => {
  it('drops unknown message fields, card types and buttons', () => {
    const parsed = supportMessageSchema.parse({
      ...message,
      mood: 'friendly',
      cards: [
        { type: 'wallet', ref: 'me' },
        { type: 'voice_note', ref: 'abc' },
      ],
      actions: [
        { id: 'handoff', label: 'Talk to a person' },
        { id: 'BAD ID', label: 'Broken' },
        { id: 'video', label: 'Video call', style: 'primary' },
      ],
    });
    expect(parsed).not.toHaveProperty('mood');
    expect(parsed.cards).toEqual([{ type: 'wallet', ref: 'me' }]);
    expect(parsed.actions).toEqual([
      { id: 'handoff', label: 'Talk to a person' },
      { id: 'video', label: 'Video call' },
    ]);
  });

  it('fills defaults for fields an older server leaves out', () => {
    const parsed = supportMessageSchema.parse(message);
    expect(parsed.cards).toEqual([]);
    expect(parsed.actions).toEqual([]);
    expect(parsed.deleted).toBe(false);
  });

  it('skips card details of unknown types', () => {
    const parsed = supportCardsSchema.parse({
      items: [{ type: 'hologram', ref: 'x', available: true }],
    });
    expect(parsed.items).toEqual([]);
  });

  it('still rejects a broken known field', () => {
    expect(() =>
      supportMessageSchema.parse({ ...message, sequence: -1 }),
    ).toThrow();
  });

  it('parses the Help home with extra fields', () => {
    const parsed = supportHomeSchema.parse({
      conversations: [
        {
          id: '6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b',
          ticketNo: 'T-4421',
          subject: 'Top-up not showing',
          state: 'pending',
          agentName: 'Tunde',
          preview: 'Yes, your bid is safe',
          previewFrom: 'staff',
          unread: 1,
          updatedAt: '2026-12-06T07:25:00.000Z',
          pinned: true,
        },
      ],
      replyMinutes: 3,
      closedNote: null,
      banner: 'new',
    });
    expect(parsed).not.toHaveProperty('banner');
    expect(parsed.conversations[0]).not.toHaveProperty('pinned');
    expect(parsed.conversations[0]?.unread).toBe(1);
  });

  it('keeps an article body only when sent', () => {
    const summary = {
      slug: 'bid-holds',
      title: 'How holds work',
      summary: 'We hold the total when you bid.',
      topic: 'bidding',
    };
    const parsed = helpArticleSummarySchema.safeParse({
      ...summary,
      extra: 1,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty('extra');
    expect(parsed.data).not.toHaveProperty('body');
  });
});
