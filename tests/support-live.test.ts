import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SUPPORT_TYPING_IDLE_MS,
  SUPPORT_TYPING_THROTTLE_MS,
  mergeMessages,
  newestSequence,
  supportBridgeSchema,
  supportMessagesInputSchema,
  supportPresenceWatchSchema,
  supportSeenInputSchema,
  supportTypingBridgeSchema,
  supportTypingInputSchema,
  typingNotifier,
  SUPPORT_EDIT_WINDOW_MS,
  detectSupportLinks,
  fillSavedReply,
  splitSupportText,
  suggestSavedReplies,
  supportCardsInputSchema,
  supportEditableUntil,
  supportMessageEditSchema,
  supportMessageInputSchema as messageInput,
  unfilledPlaceholders,
} from '../packages/shared/src/index';

// Support part 2a (2026-12-06): typing pings, catch-up merging and the
// live event shapes.

function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    clock: {
      now: () => now,
      setTimeout: (run: () => void, ms: number) => {
        const id = next++;
        timers.set(id, { at: now + ms, run });
        return id;
      },
      clearTimeout: (id: unknown) => {
        timers.delete(id as number);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers])
        if (t.at <= now) {
          timers.delete(id);
          t.run();
        }
    },
  };
}

describe('typingNotifier', () => {
  it('sends one ping per throttle window while typing', () => {
    const sent: boolean[] = [];
    const time = fakeClock();
    const typing = typingNotifier((on) => sent.push(on), time.clock);
    typing.input('H');
    typing.input('He');
    time.advance(500);
    typing.input('Hel');
    expect(sent).toEqual([true]);
    time.advance(SUPPORT_TYPING_THROTTLE_MS);
    typing.input('Hell');
    expect(sent).toEqual([true, true]);
  });

  it('stops by itself after the idle time', () => {
    const sent: boolean[] = [];
    const time = fakeClock();
    const typing = typingNotifier((on) => sent.push(on), time.clock);
    typing.input('Hello');
    time.advance(SUPPORT_TYPING_IDLE_MS - 1);
    expect(sent).toEqual([true]);
    time.advance(1);
    expect(sent).toEqual([true, false]);
    // Nothing more once stopped.
    time.advance(SUPPORT_TYPING_IDLE_MS * 2);
    expect(sent).toEqual([true, false]);
  });

  it('keeps going while keys keep coming', () => {
    const sent: boolean[] = [];
    const time = fakeClock();
    const typing = typingNotifier((on) => sent.push(on), time.clock);
    for (let i = 0; i < 6; i++) {
      typing.input('x'.repeat(i + 1));
      time.advance(1500);
    }
    expect(sent.includes(false)).toBe(false);
  });

  it('stops when the box empties or the message is sent', () => {
    const sent: boolean[] = [];
    const time = fakeClock();
    const typing = typingNotifier((on) => sent.push(on), time.clock);
    typing.input('Hi');
    typing.input('');
    expect(sent).toEqual([true, false]);
    typing.input('Hi again');
    typing.stop();
    typing.stop();
    expect(sent).toEqual([true, false, true, false]);
    // Whitespace alone isn't typing.
    typing.input('   ');
    expect(sent).toEqual([true, false, true, false]);
  });
});

describe('catch-up merging', () => {
  const m = (sequence: number, id = `m${sequence}`) => ({ id, sequence });
  it('adds newer messages once, in order', () => {
    expect(
      mergeMessages([m(1), m(2), m(3)], [m(3), m(5), m(4)]).map(
        (x) => x.sequence,
      ),
    ).toEqual([1, 2, 3, 4, 5]);
  });
  it('replaces an existing message with the fresh copy', () => {
    const merged = mergeMessages(
      [{ ...m(1), text: 'old' }],
      [{ ...m(1), text: 'new' }],
    );
    expect(merged).toEqual([{ id: 'm1', sequence: 1, text: 'new' }]);
  });
  it('finds the newest sequence', () => {
    expect(newestSequence([])).toBeNull();
    expect(newestSequence([m(4), m(9), m(2)])).toBe(9);
  });
});

describe('live event shapes', () => {
  const id = randomUUID();
  it('accepts a typing ping and nothing extra', () => {
    expect(
      supportTypingInputSchema.parse({ conversationId: id, typing: true }),
    ).toEqual({ conversationId: id, typing: true, note: false });
    expect(
      supportTypingInputSchema.safeParse({
        conversationId: id,
        typing: true,
        text: 'draft text must never travel',
      }).success,
    ).toBe(false);
    expect(
      supportTypingInputSchema.safeParse({ conversationId: 'x', typing: true })
        .success,
    ).toBe(false);
  });
  it('carries no message text across the bridge', () => {
    const base = {
      conversationId: id,
      buyerId: randomUUID(),
      by: 'staff',
      userId: randomUUID(),
      name: 'Kelechi',
      typing: true,
      note: false,
      socketId: 'abc',
    };
    expect(supportTypingBridgeSchema.safeParse(base).success).toBe(true);
    expect(
      supportTypingBridgeSchema.safeParse({ ...base, text: 'secret' }).success,
    ).toBe(false);
    expect(
      supportBridgeSchema.parse({
        conversationId: id,
        buyerId: randomUUID(),
        staffOnly: false,
      }).type,
    ).toBe('ticket');
  });
  it('limits seen, watch and catch-up inputs', () => {
    expect(supportSeenInputSchema.safeParse({ sequence: -1 }).success).toBe(
      false,
    );
    expect(supportSeenInputSchema.safeParse({ sequence: 3 }).success).toBe(
      true,
    );
    expect(
      supportPresenceWatchSchema.safeParse({
        buyerIds: Array.from({ length: 61 }, () => randomUUID()),
      }).success,
    ).toBe(false);
    expect(supportMessagesInputSchema.parse({ after: '12' }).after).toBe(12);
    expect(
      supportMessagesInputSchema.safeParse({ after: 3, cursor: 'a.b' }).success,
    ).toBe(false);
  });
});

// ── Part 2b (2026-12-06): links, cards, saved replies, files ─────────────
describe('links and cards', () => {
  it('finds our lot, invoice and wallet links, once each', () => {
    const invoice = randomUUID();
    const text = [
      'See https://giddydeal.ng/lots/iphone-15-256gb-black-lot-2xxgqgjx.',
      `Your invoice: https://www.giddydeal.ng/invoices/${invoice}`,
      'Top up at /wallet, then check /lots/iphone-15-lot-2XXGQGJX again',
      'Also http://localhost:3300/lots/DEMO-0001',
    ].join('\n');
    expect(detectSupportLinks(text)).toEqual([
      { type: 'lot', ref: 'LOT-2XXGQGJX' },
      { type: 'invoice', ref: invoice },
      { type: 'wallet', ref: 'me' },
      { type: 'lot', ref: 'DEMO-0001' },
    ]);
  });
  it('never makes cards for other websites or odd addresses', () => {
    expect(
      detectSupportLinks(
        'https://giddydeal.ng.evil.com/lots/x-lot-2xxgqgjx https://jumia.com.ng/lots/a-lot-abcd1234 javascript:alert(1) /invoices/not-a-uuid /lotsfoo ftp://giddydeal.ng/wallet',
      ),
    ).toEqual([]);
  });
  it('splits text into plain parts and safe links with the site name', () => {
    const parts = splitSupportText(
      'Compare at https://www.jumia.com.ng/p/1, ok?',
    );
    expect(parts).toEqual([
      { type: 'text', text: 'Compare at ' },
      {
        type: 'link',
        text: 'https://www.jumia.com.ng/p/1',
        href: 'https://www.jumia.com.ng/p/1',
        site: 'jumia.com.ng',
        card: null,
      },
      { type: 'text', text: ', ok?' },
    ]);
    expect(
      splitSupportText('javascript:alert(1) data:text/html,x').every(
        (p) => p.type === 'text',
      ),
    ).toBe(true);
  });
  it('keeps at most five cards', () => {
    const many = Array.from(
      { length: 8 },
      (_, i) => `/lots/x-lot-abcd00${i}0`,
    ).join(' ');
    expect(detectSupportLinks(many)).toHaveLength(5);
  });
  it('accepts card lists only in the agreed shape', () => {
    expect(
      supportCardsInputSchema.parse({ refs: 'lot:LOT-2XXGQGJX,wallet:me' })
        .refs,
    ).toEqual([
      { type: 'lot', ref: 'LOT-2XXGQGJX' },
      { type: 'wallet', ref: 'me' },
    ]);
    for (const refs of [
      '',
      'wallet:someone',
      'invoice:12',
      'user:' + randomUUID(),
      Array.from({ length: 6 }, () => 'wallet:me').join(','),
    ])
      expect(supportCardsInputSchema.safeParse({ refs }).success, refs).toBe(
        false,
      );
  });
});

describe('saved replies', () => {
  it('fills what the ticket knows and leaves the rest visible', () => {
    const body =
      'Hi {first_name}, ticket {ticket}: your slot is {pickup_slot}. {unknown}';
    const filled = fillSavedReply(body, {
      first_name: 'Adaeze',
      ticket: 'T-1042',
      pickup_slot: '  ',
    });
    expect(filled).toBe(
      'Hi Adaeze, ticket T-1042: your slot is {pickup_slot}. {unknown}',
    );
    expect(unfilledPlaceholders(filled)).toEqual(['pickup_slot']);
    expect(unfilledPlaceholders('{invoice} and {invoice}')).toEqual([
      'invoice',
    ]);
  });
  it('suggests by category first, then shared words, never unrelated ones', () => {
    const r = (id: string, title: string, categoryKey: string | null) => ({
      id,
      title,
      body: '',
      categoryKey,
    });
    const replies = [
      r('a', 'Opening hours', null),
      r('b', 'Pickup slot confirmed', 'pickup'),
      r('c', 'Refund timeline', 'refund'),
      r('d', 'Refund for a pickup problem', null),
    ];
    expect(
      suggestSavedReplies(replies, {
        category: 'refund',
        lastBuyerText: 'When will my refund arrive?',
      }).map((x) => x.id),
    ).toEqual(['c', 'd']);
    expect(
      suggestSavedReplies(replies, {
        category: null,
        lastBuyerText: 'Hello',
      }),
    ).toEqual([]);
  });
});

describe('message files and edits', () => {
  it('allows three files and 5 MB per message, PDFs by name', () => {
    const base = { text: '', idempotencyKey: randomUUID() };
    const pdf = {
      mime: 'application/pdf',
      name: 'receipt.pdf',
      data: 'JVBERi0x',
    };
    expect(messageInput.safeParse({ ...base, files: [pdf] }).success).toBe(
      true,
    );
    expect(
      messageInput.safeParse({
        ...base,
        files: [pdf, pdf],
        images: [
          { mime: 'image/jpeg', data: 'AAAA' },
          { mime: 'image/jpeg', data: 'AAAA' },
        ],
      }).success,
    ).toBe(false);
    expect(
      messageInput.safeParse({
        ...base,
        files: [{ ...pdf, name: '../../etc/passwd' }],
      }).success,
    ).toBe(false);
    expect(
      messageInput.safeParse({
        ...base,
        files: [{ ...pdf, mime: 'application/x-msdownload' }],
      }).success,
    ).toBe(false);
  });
  it('edits carry text or a delete, nothing else', () => {
    expect(supportMessageEditSchema.safeParse({ text: 'Fixed' }).success).toBe(
      true,
    );
    expect(supportMessageEditSchema.safeParse({ delete: true }).success).toBe(
      true,
    );
    expect(
      supportMessageEditSchema.safeParse({ text: 'x', delete: true }).success,
    ).toBe(false);
    expect(supportMessageEditSchema.safeParse({ text: '  ' }).success).toBe(
      false,
    );
  });
  it('gives five minutes to change a message', () => {
    const at = new Date('2026-12-06T10:00:00.000Z');
    expect(supportEditableUntil(at).getTime() - at.getTime()).toBe(
      SUPPORT_EDIT_WINDOW_MS,
    );
    expect(SUPPORT_EDIT_WINDOW_MS).toBe(300_000);
  });
});
