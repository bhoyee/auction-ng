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
