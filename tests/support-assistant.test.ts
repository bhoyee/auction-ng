import { describe, expect, it } from 'vitest';
import {
  assistantGreeting,
  mergeAssistantCopy,
  runAssistant,
  supportAssistantFlowKeys,
  type AssistantContext,
  type AssistantLookups,
  type AssistantState,
} from '../packages/shared/src/support-assistant';
import {
  supportCardForPath,
  detectSupportLinks,
} from '../packages/shared/src/support-composer';
import {
  helpArticleCreateSchema,
  helpArticleUpdateSchema,
} from '../packages/shared/src/help-articles';
import {
  supportAssistantUpdateSchema,
  supportClosedNote,
  supportMessageInputSchema,
  supportRatingInputSchema,
} from '../packages/shared/src/index';

const allOn = Object.fromEntries(
  supportAssistantFlowKeys.map((k) => [k, true]),
) as AssistantContext['enabled'];
const ctx = (over: Partial<AssistantContext> = {}): AssistantContext => ({
  copy: mergeAssistantCopy({}),
  enabled: allOn,
  firstName: 'Kelechi',
  closedNote: null,
  ...over,
});
const invoiceId = '2b9f6c1e-6c55-4c43-9a51-6a3b1c1b0a01';
const look = (over: Partial<AssistantLookups> = {}): AssistantLookups => ({
  transfers: async () => [],
  pickups: async () => [],
  invoices: async () => [
    { id: invoiceId, number: 'INV-7Q2M4K', totalKobo: 8_650_000 },
  ],
  articles: async () => [
    { slug: 'how-to-bid', title: 'How do I bid?' },
    { slug: 'soft-close', title: 'Why did the end time move?' },
  ],
  ...over,
});
const tap = (choice: string, state: AssistantState = {}, text = '') =>
  ({ state, input: { choice, text, files: 0, wantsPerson: false } }) as const;
const ids = (actions: { id: string }[]) => actions.map((a) => a.id);

describe('assistant greeting', () => {
  it('greets by first name and offers the topics', () => {
    const g = assistantGreeting(ctx());
    expect(g.text).toContain('Hi Kelechi');
    expect(ids(g.actions)).toEqual([
      'topup',
      'pickup',
      'refund',
      'bidding',
      'account',
      'other',
    ]);
  });
  it('hides a topic that staff turned off', () => {
    const g = assistantGreeting(ctx({ enabled: { ...allOn, pickup: false } }));
    expect(ids(g.actions)).not.toContain('pickup');
  });
  it('uses the words staff changed, and falls back for empty ones', () => {
    const copy = mergeAssistantCopy({
      greeting: { text: 'Welcome {first_name}!', topup: '   ' },
    });
    const g = assistantGreeting(ctx({ copy }));
    expect(g.text).toBe('Welcome Kelechi!');
    expect(g.actions[0]?.label).toBe('Top-up not showing');
  });
});

describe('top-up not showing', () => {
  const at = new Date('2026-12-05T21:42:00Z');
  it('shows a credited transfer with its wallet entry', async () => {
    const t = tap('topup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx(),
      look({
        transfers: async () => [
          {
            ref: 'p-11111111-1111-4111-8111-111111111111',
            amountKobo: 10_000_000,
            at,
            credited: true,
            entry: 'LE-1000123',
          },
        ],
      }),
    );
    expect(out.messages[0]?.text).toContain('₦100,000');
    expect(out.messages[0]?.text).toContain('LE-1000123');
    expect(out.messages[0]?.text).toContain('10:42pm');
    expect(out.messages[0]?.cards).toEqual([
      { type: 'transfer', ref: 'p-11111111-1111-4111-8111-111111111111' },
    ]);
    expect(ids(out.messages[0]?.actions ?? [])).toEqual([
      'helped:yes',
      'helped:no',
    ]);
    expect(out.flags).toBeUndefined();
    expect(out.event).toEqual({ flow: 'topup', outcome: 'started' });
  });
  it('flags a transfer we received but did not credit, then hands over with it', async () => {
    const t = tap('topup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx(),
      look({
        transfers: async () => [
          {
            ref: 'r-22222222-2222-4222-8222-222222222222',
            amountKobo: 5_000_000,
            at,
            credited: false,
            entry: null,
          },
        ],
      }),
    );
    expect(out.messages[0]?.text).toContain('isn’t in your wallet yet');
    expect(out.flags).toEqual({
      category: 'topup',
      priority: 'high',
      tags: ['missed-webhook'],
    });
    expect(out.handoff).toBeUndefined();
    const next = tap('human', out.state);
    const handed = await runAssistant(next.state, next.input, ctx(), look());
    expect(handed.handoff).toEqual({
      category: 'topup',
      priority: 'high',
      tags: ['missed-webhook'],
    });
  });
  it('says so when no transfer arrived, and offers a person', async () => {
    const t = tap('topup');
    const out = await runAssistant(t.state, t.input, ctx(), look());
    expect(out.messages[0]?.text).toContain('can’t see a transfer');
    expect(ids(out.messages[0]?.actions ?? [])).toContain('human');
    expect(out.handoff).toBeUndefined();
  });
  it('picks the latest transfer', async () => {
    const t = tap('topup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx(),
      look({
        transfers: async () => [
          {
            ref: 'p-a',
            amountKobo: 100_00,
            at: new Date('2026-12-04T09:00:00Z'),
            credited: true,
            entry: 'LE-1',
          },
          {
            ref: 'p-b',
            amountKobo: 200_00,
            at: new Date('2026-12-05T09:00:00Z'),
            credited: true,
            entry: 'LE-2',
          },
        ],
      }),
    );
    expect(out.messages[0]?.text).toContain('₦200');
  });
});

describe('outside support hours', () => {
  it('says when a person will reply on hand-over', async () => {
    const t = tap('human');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx({
        closedNote: 'A person will reply from 8am. We’ll also email you.',
      }),
      look(),
    );
    expect(out.handoff).toBeDefined();
    expect(out.messages[0]?.text).toContain('from 8am');
  });
});

describe('pickup', () => {
  it('shows the next slot and hub, never the pass code', async () => {
    const t = tap('pickup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx(),
      look({
        pickups: async () => [
          { invoiceId, hub: 'Ikeja hub', slot: 'Sat 6 Dec, 10:00am' },
        ],
      }),
    );
    expect(out.messages[0]?.text).toContain('Sat 6 Dec, 10:00am at Ikeja hub');
    expect(out.messages[0]?.cards).toEqual([
      { type: 'pickup', ref: invoiceId },
    ]);
  });
  it('asks the buyer to choose a time when none is set', async () => {
    const t = tap('pickup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx(),
      look({
        pickups: async () => [{ invoiceId, hub: 'Ikeja hub', slot: null }],
      }),
    );
    expect(out.messages[0]?.text).toContain('Choose a pickup time');
  });
  it('says when nothing is waiting', async () => {
    const t = tap('pickup');
    const out = await runAssistant(t.state, t.input, ctx(), look());
    expect(out.messages[0]?.text).toContain('nothing waiting');
  });
});

describe('refund or item problem', () => {
  it('walks invoice → reason → photos → hand-over with the details', async () => {
    let t = tap('refund');
    let out = await runAssistant(t.state, t.input, ctx(), look());
    expect(ids(out.messages[0]?.actions ?? [])).toEqual([
      'invoice:' + invoiceId,
    ]);
    expect(out.messages[0]?.actions[0]?.label).toBe('INV-7Q2M4K · ₦86,500');
    t = tap('invoice:' + invoiceId, out.state);
    out = await runAssistant(t.state, t.input, ctx(), look());
    expect(out.messages[0]?.cards).toEqual([
      { type: 'invoice', ref: invoiceId },
    ]);
    expect(ids(out.messages[0]?.actions ?? [])).toEqual([
      'reason:not_as_described',
      'reason:damaged',
      'reason:missing',
      'human',
    ]);
    t = tap('reason:damaged', out.state);
    out = await runAssistant(t.state, t.input, ctx(), look());
    expect(ids(out.messages[0]?.actions ?? [])).toContain('photos:skip');
    const photos = await runAssistant(
      out.state,
      { text: '', files: 2, wantsPerson: false },
      ctx(),
      look(),
    );
    expect(photos.handoff).toEqual({
      category: 'condition',
      tags: ['damaged'],
    });
    expect(photos.messages[0]?.cards).toEqual([
      { type: 'invoice', ref: invoiceId },
    ]);
    expect(photos.event).toEqual({ flow: 'refund', outcome: 'handoff' });
  });
  it('refuses an invoice that is not one of the buyer’s', async () => {
    const t = tap('invoice:99999999-9999-4999-8999-999999999999', {
      flow: 'refund',
      step: 'pick',
    });
    const out = await runAssistant(t.state, t.input, ctx(), look());
    expect(out.messages[0]?.cards).toEqual([]);
    expect(out.state.flow).toBeUndefined();
  });
});

describe('questions in the buyer’s own words', () => {
  it('offers the top three articles and asks if they helped', async () => {
    const out = await runAssistant(
      {},
      { text: 'why did the timer change', files: 0, wantsPerson: false },
      ctx(),
      look(),
    );
    expect(out.messages[0]?.cards).toEqual([
      { type: 'article', ref: 'how-to-bid' },
      { type: 'article', ref: 'soft-close' },
    ]);
    expect(ids(out.messages[1]?.actions ?? [])).toEqual([
      'helped:yes',
      'helped:no',
    ]);
  });
  it('“Yes” solves it; “No” hands over', async () => {
    const yes = tap('helped:yes', {
      flow: 'articles',
      step: 'shown',
      replies: 1,
    });
    const solved = await runAssistant(yes.state, yes.input, ctx(), look());
    expect(solved.solved).toBe(true);
    expect(solved.event).toEqual({ flow: 'articles', outcome: 'solved' });
    const no = tap('helped:no', {
      flow: 'articles',
      step: 'shown',
      replies: 1,
    });
    const handed = await runAssistant(no.state, no.input, ctx(), look());
    expect(handed.handoff).toEqual({});
  });
  it('says so when nothing matches', async () => {
    const out = await runAssistant(
      {},
      { text: 'zzzz', files: 0, wantsPerson: false },
      ctx(),
      look({ articles: async () => [] }),
    );
    expect(out.messages[0]?.text).toContain('couldn’t find');
    expect(ids(out.messages[0]?.actions ?? [])).toContain('human');
  });
  it('hands over when the buyer asks for a person in their own words', async () => {
    const out = await runAssistant(
      {},
      { text: 'I want to talk to a person', files: 0, wantsPerson: true },
      ctx(),
      look(),
    );
    expect(out.handoff).toBeDefined();
  });
  it('hands over account changes', async () => {
    const t = tap('account');
    const out = await runAssistant(t.state, t.input, ctx(), look());
    expect(out.handoff).toEqual({ category: 'account' });
  });
  it('hands over when a flow is turned off', async () => {
    const t = tap('topup');
    const out = await runAssistant(
      t.state,
      t.input,
      ctx({ enabled: { ...allOn, topup: false } }),
      look(),
    );
    expect(out.handoff).toBeDefined();
  });
});

describe('“Talk to a person” after the second reply', () => {
  it('is added to the second assistant reply', async () => {
    const first = await runAssistant({}, tap('other').input, ctx(), look());
    expect(ids(first.messages.at(-1)?.actions ?? [])).not.toContain('human');
    expect(first.state.replies).toBe(1);
    const second = await runAssistant(
      first.state,
      tap('refund').input,
      ctx(),
      look(),
    );
    expect(ids(second.messages.at(-1)?.actions ?? [])).toContain('human');
  });
});

describe('cards and inputs', () => {
  it('turns our help addresses into article cards', () => {
    expect(supportCardForPath('/help/how-to-bid')).toEqual({
      type: 'article',
      ref: 'how-to-bid',
    });
    expect(supportCardForPath('/help/Bad_Slug')).toBeNull();
    expect(
      detectSupportLinks('See https://giddydeal.ng/help/soft-close'),
    ).toEqual([{ type: 'article', ref: 'soft-close' }]);
  });
  it('accepts a quick reply as a message', () => {
    const ok = supportMessageInputSchema.safeParse({
      text: '',
      choice: 'invoice:' + invoiceId,
      idempotencyKey: invoiceId,
    });
    expect(ok.success).toBe(true);
    const bad = supportMessageInputSchema.safeParse({
      text: '',
      choice: 'DROP TABLE',
      idempotencyKey: invoiceId,
    });
    expect(bad.success).toBe(false);
  });
  it('checks ratings', () => {
    expect(
      supportRatingInputSchema.safeParse({
        stars: 5,
        idempotencyKey: invoiceId,
      }).success,
    ).toBe(true);
    expect(
      supportRatingInputSchema.safeParse({
        stars: 6,
        idempotencyKey: invoiceId,
      }).success,
    ).toBe(false);
    expect(
      supportRatingInputSchema.safeParse({
        stars: 4,
        comment: 'x'.repeat(501),
        idempotencyKey: invoiceId,
      }).success,
    ).toBe(false);
  });
  it('checks help articles and assistant changes', () => {
    expect(
      helpArticleCreateSchema.safeParse({
        slug: 'how-to-bid',
        topic: 'bidding',
        title: 'How do I bid?',
        body: [{ kind: 'text', text: 'Tap Place bid.' }],
      }).success,
    ).toBe(true);
    expect(
      helpArticleCreateSchema.safeParse({
        slug: 'How To Bid',
        topic: 'bidding',
        title: 'How do I bid?',
        body: [{ kind: 'text', text: 'Tap Place bid.' }],
      }).success,
    ).toBe(false);
    expect(
      helpArticleUpdateSchema.safeParse({ expectedVersion: 0 }).success,
    ).toBe(false);
    expect(
      supportAssistantUpdateSchema.safeParse({
        copy: { text: 'x'.repeat(401) },
        expectedVersion: 0,
      }).success,
    ).toBe(false);
  });
});

describe('support hours note', () => {
  const hours = {
    opensMinute: 480,
    closesMinute: 1200,
    openDays: [0, 1, 2, 3, 4, 5, 6],
  };
  it('is empty while support is open', () => {
    expect(
      supportClosedNote(new Date('2026-12-05T10:00:00Z'), hours),
    ).toBeNull();
  });
  it('says tomorrow from 8am late in the evening', () => {
    expect(supportClosedNote(new Date('2026-12-05T20:30:00Z'), hours)).toBe(
      'Our team is away now. A person will reply tomorrow from 8am, and we’ll also email you.',
    );
  });
  it('says today from 8am before opening', () => {
    expect(
      supportClosedNote(new Date('2026-12-05T05:00:00Z'), hours),
    ).toContain('today from 8am');
  });
  it('names the day after a closed weekend', () => {
    const weekdays = { ...hours, openDays: [1, 2, 3, 4, 5] };
    // Saturday 5 Dec 2026, 10am Lagos.
    expect(
      supportClosedNote(new Date('2026-12-05T09:00:00Z'), weekdays),
    ).toContain('on Monday from 8am');
  });
});
