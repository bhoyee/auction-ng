import type { SupportCardRef } from './support-composer';
import { formatNaira } from './money';

// The guided support assistant (support part 3a, 2026-12-06). It follows
// fixed steps and reads the buyer's own records; it is not a free-talking
// AI. Money figures it shows come only from what the server looked up.
// No zod here: the server and tests use it directly.

export const supportAssistantFlowKeys = [
  'greeting',
  'topup',
  'pickup',
  'refund',
  'bidding',
  'account',
  'articles',
] as const;
export type SupportAssistantFlowKey = (typeof supportAssistantFlowKeys)[number];

export const supportAssistantFlowLabels: Record<
  SupportAssistantFlowKey,
  string
> = {
  greeting: 'Greeting and topics',
  topup: 'Top-up not showing',
  pickup: 'Pickup',
  refund: 'Refund or item problem',
  bidding: 'Bids and winning',
  account: 'Account changes',
  articles: 'Questions in your own words',
};

/** What each flow says. Staff may change any of these in Assistant settings. */
export const supportAssistantDefaults = {
  greeting: {
    text: 'Hi {first_name}, I’m the GiddyDeal assistant. What do you need help with?',
    topup: 'Top-up not showing',
    pickup: 'Pickup',
    refund: 'Refund',
    bidding: 'Bids and winning',
    account: 'My account',
    other: 'Something else',
    human: 'Talk to a person',
    menu: 'Show topics',
  },
  topup: {
    credited:
      'We received {amount} on {time} and it’s in your wallet ({entry}).',
    notCredited:
      'We received {amount} on {time}, but it isn’t in your wallet yet. This needs a person to fix. Shall I connect you?',
    notFound:
      'I can’t see a transfer to your GiddyDeal account in the last 72 hours. Transfers usually arrive within minutes. If you have a receipt, a person can check it for you.',
  },
  pickup: {
    slot: 'Your next pickup is {slot} at {hub}. Bring your pickup pass; you’ll find it under Pickup passes.',
    noSlot:
      'You have an order waiting at {hub}. Choose a pickup time from Pickup passes.',
    none: 'You have nothing waiting for pickup right now.',
  },
  refund: {
    pick: 'Which order is it about?',
    none: 'I can’t find any orders on your account. A person can help you.',
    reason: 'What’s wrong with it?',
    notAsDescribed: 'Not as described',
    damaged: 'Damaged',
    missing: 'Missing item',
    photos:
      'Please send photos of the problem. If you have none, choose Skip photos.',
    skip: 'Skip photos',
    handoff:
      'Thanks. I’ve passed this to our team with your order and what you told me.',
  },
  bidding: {
    intro: 'These answer the questions we get most about bidding:',
  },
  account: {
    handoff:
      'For your security, a person needs to help with account changes. I’m connecting you now.',
  },
  articles: {
    ask: 'Tell me in a few words what you need help with.',
    found: 'These articles may help:',
    none: 'I couldn’t find an answer to that.',
    helped: 'Did that help?',
    yes: 'Yes, thanks',
    no: 'No, talk to a person',
    solved:
      'Glad that helped. I’ve marked this as solved; message us again any time.',
    handoff:
      'I’m connecting you to a person. Your messages are saved, so you can leave and come back.',
  },
} as const satisfies Record<SupportAssistantFlowKey, Record<string, string>>;

export type SupportAssistantCopy = {
  [K in SupportAssistantFlowKey]: {
    [P in keyof (typeof supportAssistantDefaults)[K]]: string;
  };
};
/** Longest a staff-written assistant text may be. */
export const SUPPORT_ASSISTANT_TEXT_MAX = 400;
/** Longest a quick-reply button label may be. */
export const SUPPORT_ASSISTANT_LABEL_MAX = 40;
/** Keys whose text is a button label, so it stays short. */
export const supportAssistantLabelKeys: Partial<
  Record<SupportAssistantFlowKey, readonly string[]>
> = {
  greeting: [
    'topup',
    'pickup',
    'refund',
    'bidding',
    'account',
    'other',
    'human',
    'menu',
  ],
  refund: ['notAsDescribed', 'damaged', 'missing', 'skip'],
  articles: ['yes', 'no'],
};

/** Defaults with whatever staff changed laid over them. */
export function mergeAssistantCopy(
  overrides: Partial<Record<string, Record<string, unknown>>>,
): SupportAssistantCopy {
  const out = {} as Record<string, Record<string, string>>;
  for (const key of supportAssistantFlowKeys) {
    const base: Record<string, string> = { ...supportAssistantDefaults[key] };
    const own = overrides[key] ?? {};
    for (const field of Object.keys(base)) {
      const value = own[field];
      if (typeof value === 'string' && value.trim()) base[field] = value.trim();
    }
    out[key] = base;
  }
  return out as SupportAssistantCopy;
}

export interface AssistantAction {
  id: string;
  label: string;
}
export interface AssistantMessage {
  text: string;
  cards: SupportCardRef[];
  actions: AssistantAction[];
}
/** Where the buyer is; kept on the conversation between messages. */
export interface AssistantState {
  flow?: SupportAssistantFlowKey;
  step?: string;
  /** Assistant replies so far, for "Talk to a person" after the second. */
  replies?: number;
  invoiceId?: string;
  reason?: string;
}
export interface AssistantInput {
  /** The quick reply tapped, if any. */
  choice?: string;
  text: string;
  /** Photos or files on the buyer's message. */
  files: number;
  /** The buyer asked for a person in their own words. */
  wantsPerson: boolean;
}
export interface AssistantTransfer {
  /** "p-<payment id>" or "r-<reconciliation item id>". */
  ref: string;
  amountKobo: number;
  at: Date;
  credited: boolean;
  /** The wallet entry number when credited, e.g. "LE-1000123". */
  entry: string | null;
}
export interface AssistantPickup {
  invoiceId: string;
  hub: string;
  /** "Saturday 6 Dec, 10:00" in Lagos time, or null when not chosen. */
  slot: string | null;
}
export interface AssistantInvoice {
  id: string;
  number: string;
  totalKobo: number;
}
export interface AssistantArticle {
  slug: string;
  title: string;
}
/** Look-ups the server provides; each reads only this buyer's records. */
export interface AssistantLookups {
  transfers(): Promise<AssistantTransfer[]>;
  pickups(): Promise<AssistantPickup[]>;
  invoices(): Promise<AssistantInvoice[]>;
  articles(query: string, topic?: string): Promise<AssistantArticle[]>;
}
export interface AssistantContext {
  copy: SupportAssistantCopy;
  enabled: Record<SupportAssistantFlowKey, boolean>;
  firstName: string;
  /** Set outside support hours: when a person will reply. */
  closedNote: string | null;
}
export interface AssistantHandoff {
  category?: string;
  priority?: 'high';
  tags?: string[];
}
export interface AssistantOutcome {
  messages: AssistantMessage[];
  state: AssistantState;
  /** Hand the ticket to a person. */
  handoff?: AssistantHandoff;
  /** Change the ticket without handing over (e.g. a missed top-up). */
  flags?: AssistantHandoff;
  /** The buyer said the answer helped. */
  solved?: boolean;
  /** For Assistant settings' numbers: which flow, and what happened. */
  event?: {
    flow: SupportAssistantFlowKey;
    outcome: 'started' | 'solved' | 'handoff';
  };
}

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all);

/** "Fri 5 Dec, 10:42pm" in Lagos time. */
export function assistantTime(at: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}${String(parts.dayPeriod ?? '').toLowerCase()}`;
}

const reasons = ['not_as_described', 'damaged', 'missing'] as const;
const reasonLabel = (copy: SupportAssistantCopy, r: string) =>
  r === 'damaged'
    ? copy.refund.damaged
    : r === 'missing'
      ? copy.refund.missing
      : copy.refund.notAsDescribed;

/** The first assistant message in a new chat. */
export function assistantGreeting(ctx: AssistantContext): AssistantMessage {
  const g = ctx.copy.greeting;
  const topics: [string, SupportAssistantFlowKey | null][] = [
    ['topup', 'topup'],
    ['pickup', 'pickup'],
    ['refund', 'refund'],
    ['bidding', 'bidding'],
    ['account', 'account'],
    ['other', null],
  ];
  return {
    text: fill(g.text, { first_name: ctx.firstName || 'there' }),
    cards: [],
    actions: ctx.enabled.greeting
      ? topics
          .filter(([, flow]) => !flow || ctx.enabled[flow])
          .map(([id]) => ({ id, label: g[id as keyof typeof g] }))
      : [{ id: 'human', label: g.human }],
  };
}

/** One assistant turn: what to say after the buyer's message. */
export async function runAssistant(
  state: AssistantState,
  input: AssistantInput,
  ctx: AssistantContext,
  look: AssistantLookups,
): Promise<AssistantOutcome> {
  const { copy } = ctx;
  const human = { id: 'human', label: copy.greeting.human };
  const helped = [
    { id: 'helped:yes', label: copy.articles.yes },
    { id: 'helped:no', label: copy.articles.no },
  ];
  const say = (
    text: string,
    cards: SupportCardRef[] = [],
    actions: AssistantAction[] = [],
  ): AssistantMessage => ({ text, cards, actions });
  const handoff = (
    text: string,
    flow: SupportAssistantFlowKey,
    extra: AssistantHandoff = {},
    cards: SupportCardRef[] = [],
  ): AssistantOutcome => ({
    messages: [say(ctx.closedNote ? `${text} ${ctx.closedNote}` : text, cards)],
    state: { replies: (state.replies ?? 0) + 1 },
    handoff: extra,
    event: { flow, outcome: 'handoff' },
  });
  const flowOf = state.flow ?? 'greeting';
  const choice = input.choice ?? '';

  // A person, whenever the buyer asks.
  if (choice === 'human' || choice === 'helped:no' || input.wantsPerson) {
    const missed = flowOf === 'topup' && state.step === 'not_credited';
    return handoff(
      copy.articles.handoff,
      flowOf,
      missed
        ? { category: 'topup', priority: 'high', tags: ['missed-webhook'] }
        : {},
    );
  }
  if (choice === 'helped:yes')
    return {
      messages: [say(copy.articles.solved)],
      state: { replies: (state.replies ?? 0) + 1 },
      solved: true,
      event: { flow: flowOf, outcome: 'solved' },
    };

  const out = await turn();
  // "Talk to a person" is always there from the second reply on.
  const replies = (state.replies ?? 0) + 1;
  const last = out.messages.at(-1);
  if (
    !out.handoff &&
    !out.solved &&
    last &&
    replies >= 2 &&
    !last.actions.some((a) => a.id === 'human' || a.id === 'helped:no')
  )
    last.actions = [...last.actions, human].slice(0, 8);
  return { ...out, state: { ...out.state, replies } };

  async function turn(): Promise<AssistantOutcome> {
    if (choice === 'menu')
      return { messages: [assistantGreeting(ctx)], state: {} };
    const topic = (
      ['topup', 'pickup', 'refund', 'bidding', 'account'] as const
    ).find((k) => k === choice);
    if (topic && !ctx.enabled[topic])
      return handoff(copy.articles.handoff, topic);

    if (topic === 'topup') {
      const transfers = await look.transfers();
      const latest = [...transfers].sort(
        (a, b) => b.at.getTime() - a.at.getTime(),
      )[0];
      if (!latest)
        return {
          messages: [
            say(
              copy.topup.notFound,
              [],
              [human, { id: 'menu', label: copy.greeting.menu }],
            ),
          ],
          state: { flow: 'topup', step: 'not_found' },
          event: { flow: 'topup', outcome: 'started' },
        };
      const values = {
        amount: formatNaira(latest.amountKobo),
        time: assistantTime(latest.at),
        entry: latest.entry ?? 'see Wallet',
      };
      const card: SupportCardRef = { type: 'transfer', ref: latest.ref };
      if (latest.credited)
        return {
          messages: [say(fill(copy.topup.credited, values), [card], helped)],
          state: { flow: 'topup', step: 'credited' },
          event: { flow: 'topup', outcome: 'started' },
        };
      // Money we received but did not credit: staff must see it even if the
      // buyer leaves without asking for a person.
      return {
        messages: [say(fill(copy.topup.notCredited, values), [card], [human])],
        state: { flow: 'topup', step: 'not_credited' },
        flags: {
          category: 'topup',
          priority: 'high',
          tags: ['missed-webhook'],
        },
        event: { flow: 'topup', outcome: 'started' },
      };
    }

    if (topic === 'pickup') {
      const pickups = await look.pickups();
      const next = pickups.find((p) => p.slot) ?? pickups[0];
      if (!next)
        return {
          messages: [
            say(
              copy.pickup.none,
              [],
              [{ id: 'menu', label: copy.greeting.menu }, human],
            ),
          ],
          state: { flow: 'pickup', step: 'none' },
          event: { flow: 'pickup', outcome: 'started' },
        };
      const text = next.slot
        ? fill(copy.pickup.slot, { slot: next.slot, hub: next.hub })
        : fill(copy.pickup.noSlot, { hub: next.hub });
      return {
        messages: [
          say(text, [{ type: 'pickup', ref: next.invoiceId }], helped),
        ],
        state: { flow: 'pickup', step: 'shown' },
        event: { flow: 'pickup', outcome: 'started' },
      };
    }

    if (topic === 'refund') {
      const invoices = (await look.invoices()).slice(0, 5);
      if (!invoices.length)
        return {
          messages: [say(copy.refund.none, [], [human])],
          state: { flow: 'refund', step: 'none' },
          event: { flow: 'refund', outcome: 'started' },
        };
      return {
        messages: [
          say(
            copy.refund.pick,
            [],
            invoices.map((i) => ({
              id: 'invoice:' + i.id,
              label: `${i.number} · ${formatNaira(i.totalKobo)}`.slice(0, 40),
            })),
          ),
        ],
        state: { flow: 'refund', step: 'pick' },
        event: { flow: 'refund', outcome: 'started' },
      };
    }
    if (flowOf === 'refund' && choice.startsWith('invoice:')) {
      const id = choice.slice(8);
      // Only one of the buyer's own invoices; anything else starts over.
      if (!(await look.invoices()).some((i) => i.id === id))
        return { messages: [assistantGreeting(ctx)], state: {} };
      return {
        messages: [
          say(
            copy.refund.reason,
            [{ type: 'invoice', ref: id }],
            reasons.map((r) => ({
              id: 'reason:' + r,
              label: reasonLabel(copy, r),
            })),
          ),
        ],
        state: { flow: 'refund', step: 'reason', invoiceId: id },
      };
    }
    if (
      flowOf === 'refund' &&
      state.step === 'reason' &&
      reasons.some((r) => choice === 'reason:' + r)
    )
      return {
        messages: [
          say(
            copy.refund.photos,
            [],
            [{ id: 'photos:skip', label: copy.refund.skip }],
          ),
        ],
        state: { ...state, step: 'photos', reason: choice.slice(7) },
      };
    if (flowOf === 'refund' && state.step === 'photos') {
      const reason = state.reason ?? 'not_as_described';
      return handoff(
        copy.refund.handoff,
        'refund',
        {
          category: reason === 'missing' ? 'refund' : 'condition',
          tags: [reason.replace(/_/g, '-')],
        },
        state.invoiceId ? [{ type: 'invoice', ref: state.invoiceId }] : [],
      );
    }

    if (topic === 'bidding') {
      const found = (await look.articles('', 'bidding')).slice(0, 3);
      return found.length
        ? {
            messages: [
              say(
                copy.bidding.intro,
                found.map((a) => ({ type: 'article', ref: a.slug })),
              ),
              say(copy.articles.helped, [], helped),
            ],
            state: { flow: 'bidding', step: 'shown' },
            event: { flow: 'bidding', outcome: 'started' },
          }
        : handoff(copy.articles.handoff, 'bidding');
    }

    if (topic === 'account')
      return handoff(copy.account.handoff, 'account', { category: 'account' });

    if (choice === 'other')
      return {
        messages: [say(copy.articles.ask)],
        state: { flow: 'articles', step: 'ask' },
      };

    // Anything typed: look for help articles.
    const text = input.text.trim();
    if (!text) return { messages: [assistantGreeting(ctx)], state: {} };
    if (!ctx.enabled.articles)
      return handoff(copy.articles.handoff, 'articles');
    const found = (await look.articles(text)).slice(0, 3);
    if (!found.length)
      return {
        messages: [
          say(
            copy.articles.none,
            [],
            [human, { id: 'menu', label: copy.greeting.menu }],
          ),
        ],
        state: { flow: 'articles', step: 'none' },
        event: { flow: 'articles', outcome: 'started' },
      };
    return {
      messages: [
        say(
          copy.articles.found,
          found.map((a) => ({ type: 'article', ref: a.slug })),
        ),
        say(copy.articles.helped, [], helped),
      ],
      state: { flow: 'articles', step: 'shown' },
      event: { flow: 'articles', outcome: 'started' },
    };
  }
}
