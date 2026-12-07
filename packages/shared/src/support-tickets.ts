import { z } from 'zod';

// Support tickets (owner brief 2026-12-05; mockups admin-support-inbox.png and
// admin-tickets.png). Every conversation is a ticket. The buyer apps keep the
// older status/mode words; staff screens use these detailed states.

export const supportTicketStates = [
  'assistant',
  'waiting',
  'open',
  'waiting_buyer',
  'snoozed',
  'solved',
  'closed',
] as const;
export type SupportTicketState = (typeof supportTicketStates)[number];
export const supportTicketStateLabels: Record<SupportTicketState, string> = {
  assistant: 'With assistant',
  waiting: 'Waiting for a person',
  open: 'Open',
  waiting_buyer: 'Waiting on buyer',
  snoozed: 'Snoozed',
  solved: 'Solved',
  closed: 'Closed',
};
/** Not yet finished: counted as open tickets. */
export const supportActiveStates: readonly SupportTicketState[] = [
  'assistant',
  'waiting',
  'open',
  'waiting_buyer',
  'snoozed',
];
/** A person is handling it: counts towards the agent's chat limit. */
export const supportAgentLoadStates: readonly SupportTicketState[] = [
  'open',
  'waiting_buyer',
];

export const supportChannels = ['live_chat', 'email', 'ticket'] as const;
export type SupportChannel = (typeof supportChannels)[number];
export const supportChannelLabels: Record<SupportChannel, string> = {
  live_chat: 'Live chat',
  email: 'Email',
  ticket: 'Ticket',
};
export const supportPriorities = ['low', 'normal', 'high', 'urgent'] as const;
export type SupportPriority = (typeof supportPriorities)[number];
export const supportPriorityLabels: Record<SupportPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'Urgent',
};
export const supportCategories = [
  'topup',
  'refund',
  'pickup',
  'delivery',
  'condition',
  'bidding',
  'account',
  'withdrawal',
  'other',
] as const;
export type SupportCategory = (typeof supportCategories)[number];
export const supportCategoryLabels: Record<SupportCategory, string> = {
  topup: 'Top-up',
  refund: 'Refund',
  pickup: 'Pickup',
  delivery: 'Delivery',
  condition: 'Item condition',
  bidding: 'Bidding',
  account: 'Account',
  withdrawal: 'Withdrawal',
  other: 'Other',
};
export const supportAgentPresences = ['online', 'away', 'offline'] as const;
export type SupportAgentPresence = (typeof supportAgentPresences)[number];

/** The older columns the buyer apps read, for a given state. */
export function legacySupportStatus(state: SupportTicketState): {
  status: 'open' | 'in_progress' | 'resolved';
  mode: 'assistant' | 'human';
} {
  switch (state) {
    case 'assistant':
      return { status: 'open', mode: 'assistant' };
    case 'waiting':
      return { status: 'open', mode: 'human' };
    case 'open':
    case 'waiting_buyer':
    case 'snoozed':
      return { status: 'in_progress', mode: 'human' };
    case 'solved':
    case 'closed':
      return { status: 'resolved', mode: 'human' };
  }
}

export function formatTicketNo(number: number | bigint) {
  return 'T-' + String(number).padStart(4, '0');
}
/** T-4421, t4421 or 4421, as typed into search. */
export function parseTicketNo(value: string): number | undefined {
  const match = /^(?:T-?)?(\d{1,12})$/i.exec(value.trim());
  if (!match?.[1]) return undefined;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** Which state changes a person may make by hand. */
const manualMoves: Record<SupportTicketState, readonly SupportTicketState[]> = {
  assistant: ['waiting', 'open', 'solved'],
  waiting: ['open', 'solved'],
  open: ['waiting_buyer', 'snoozed', 'solved'],
  waiting_buyer: ['open', 'snoozed', 'solved'],
  snoozed: ['open', 'waiting_buyer', 'solved'],
  solved: ['open'],
  closed: [],
};
export function canMoveTicket(
  from: SupportTicketState,
  to: SupportTicketState,
) {
  return manualMoves[from].includes(to);
}

// ── Support hours and SLAs ─────────────────────────────────────────────────
// Lagos keeps UTC+1 all year, so a fixed offset is exact.
const LAGOS_OFFSET_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

export interface SupportHours {
  /** Minutes after Lagos midnight, e.g. 480 for 8am. */
  opensMinute: number;
  /** Minutes after Lagos midnight, e.g. 1200 for 8pm. Exclusive. */
  closesMinute: number;
  /** Lagos weekdays, 0 = Sunday. */
  openDays: readonly number[];
}
export const DEFAULT_SUPPORT_HOURS: SupportHours = {
  opensMinute: 480,
  closesMinute: 1200,
  openDays: [0, 1, 2, 3, 4, 5, 6],
};

function checkHours(hours: SupportHours) {
  if (
    !Number.isInteger(hours.opensMinute) ||
    !Number.isInteger(hours.closesMinute) ||
    hours.opensMinute < 0 ||
    hours.closesMinute > 1440 ||
    hours.opensMinute >= hours.closesMinute ||
    hours.openDays.length === 0 ||
    hours.openDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
  )
    throw new RangeError('Support hours are not valid.');
}

/** Lagos midnight (as a UTC instant) for the day containing `at`. */
function lagosDayStart(at: number) {
  return Math.floor((at + LAGOS_OFFSET_MS) / DAY_MS) * DAY_MS - LAGOS_OFFSET_MS;
}
function lagosWeekday(dayStart: number) {
  return new Date(dayStart + LAGOS_OFFSET_MS).getUTCDay();
}

export function isWithinSupportHours(at: Date, hours: SupportHours) {
  checkHours(hours);
  const time = at.getTime(),
    day = lagosDayStart(time),
    minute = (time - day) / MINUTE_MS;
  return (
    hours.openDays.includes(lagosWeekday(day)) &&
    minute >= hours.opensMinute &&
    minute < hours.closesMinute
  );
}

/** When support next opens: `at` itself if it is open now. */
export function nextSupportOpening(at: Date, hours: SupportHours): Date {
  return addSupportMinutes(at, 0, hours);
}

/** "Tunde joined at 07:14 · waited 3m." for both sides of the chat (part 3a). */
export function supportJoinedLine(
  name: string,
  now: Date,
  waitingSince: Date | null,
) {
  const at = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    hour: '2-digit',
    minute: '2-digit',
  }).format(now);
  if (!waitingSince) return `${name} joined at ${at}.`;
  const waited = Math.max(
    0,
    Math.round((now.getTime() - waitingSince.getTime()) / MINUTE_MS),
  );
  return `${name} joined at ${at} · waited ${formatSupportMinutes(waited)}.`;
}

/**
 * Outside support hours, when a person will reply (support part 3a):
 * "Our team is away now. A person will reply tomorrow from 8am, and we’ll
 * also email you." Null while support is open.
 */
export function supportClosedNote(now: Date, hours: SupportHours) {
  if (isWithinSupportHours(now, hours)) return null;
  const next = nextSupportOpening(now, hours);
  const days = Math.round(
    (lagosDayStart(next.getTime()) - lagosDayStart(now.getTime())) / DAY_MS,
  );
  const minute = Math.round(
    (next.getTime() - lagosDayStart(next.getTime())) / MINUTE_MS,
  );
  const h = Math.floor(minute / 60),
    m = minute % 60;
  const clock = `${h % 12 === 0 ? 12 : h % 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  const when =
    days <= 0
      ? `today from ${clock}`
      : days === 1
        ? `tomorrow from ${clock}`
        : `on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][lagosWeekday(lagosDayStart(next.getTime()))]} from ${clock}`;
  return `Our team is away now. A person will reply ${when}, and we’ll also email you.`;
}

/**
 * `minutes` of support time after `start`. Time outside support hours does
 * not count, so a chat at 9pm with a 5 minute target is due at 8:05am.
 */
export function addSupportMinutes(
  start: Date,
  minutes: number,
  hours: SupportHours,
): Date {
  checkHours(hours);
  if (!Number.isFinite(minutes) || minutes < 0)
    throw new RangeError('Minutes must be zero or more.');
  let cursor = start.getTime(),
    remaining = minutes * MINUTE_MS;
  for (let i = 0; i < 400; i++) {
    const day = lagosDayStart(cursor),
      opens = day + hours.opensMinute * MINUTE_MS,
      closes = day + hours.closesMinute * MINUTE_MS;
    if (hours.openDays.includes(lagosWeekday(day)) && cursor < closes) {
      const from = Math.max(cursor, opens);
      if (from + remaining <= closes) return new Date(from + remaining);
      remaining -= closes - from;
    }
    cursor = day + DAY_MS;
  }
  throw new RangeError('Support hours never open.');
}

/** Support minutes between two instants (zero if `to` is not later). */
export function supportMinutesBetween(
  from: Date,
  to: Date,
  hours: SupportHours,
): number {
  checkHours(hours);
  let cursor = from.getTime(),
    total = 0;
  const end = to.getTime();
  for (let i = 0; cursor < end && i < 4000; i++) {
    const day = lagosDayStart(cursor),
      opens = day + hours.opensMinute * MINUTE_MS,
      closes = day + hours.closesMinute * MINUTE_MS;
    if (hours.openDays.includes(lagosWeekday(day))) {
      const a = Math.max(cursor, opens),
        b = Math.min(end, closes);
      if (b > a) total += b - a;
    }
    cursor = day + DAY_MS;
  }
  return total / MINUTE_MS;
}

export interface SupportSlaTargets {
  chatFirstReplyMinutes: number;
  ticketFirstReplyMinutes: number;
  nextReplyMinutes: number;
}
export const DEFAULT_SLA_TARGETS: SupportSlaTargets = {
  chatFirstReplyMinutes: 5,
  ticketFirstReplyMinutes: 120,
  nextReplyMinutes: 240,
};
/** When the first reply from a person is due, from the hand-over time. */
export function firstReplyDue(
  channel: SupportChannel,
  from: Date,
  hours: SupportHours,
  targets: SupportSlaTargets,
) {
  return addSupportMinutes(
    from,
    channel === 'live_chat'
      ? targets.chatFirstReplyMinutes
      : targets.ticketFirstReplyMinutes,
    hours,
  );
}

export type SupportSlaTone = 'ok' | 'soon' | 'breached' | 'paused' | 'none';
/**
 * How an SLA reads on a list: "38m left", "Past by 40m", "paused".
 * Soon means a fifth of a chat target or 30 minutes of a ticket target left.
 */
export function supportSlaView(input: {
  state: SupportTicketState;
  channel: SupportChannel;
  dueAt: Date | null;
  now: Date;
}): { tone: SupportSlaTone; minutes: number } {
  if (input.state === 'waiting_buyer' || input.state === 'snoozed')
    return { tone: 'paused', minutes: 0 };
  if (!input.dueAt || input.state === 'solved' || input.state === 'closed')
    return { tone: 'none', minutes: 0 };
  const left = (input.dueAt.getTime() - input.now.getTime()) / MINUTE_MS;
  if (left <= 0) return { tone: 'breached', minutes: Math.ceil(-left) };
  const soon = input.channel === 'live_chat' ? 1 : 30;
  return { tone: left <= soon ? 'soon' : 'ok', minutes: Math.ceil(left) };
}
export function formatSupportMinutes(minutes: number) {
  const value = Math.max(0, Math.round(minutes));
  if (value < 60) return `${value}m`;
  // Days, hours and minutes (owner request 2026-12-06), not "45211 min".
  const d = Math.floor(value / 1440),
    h = Math.floor((value % 1440) / 60),
    m = value % 60;
  return [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ');
}

// ── Routing ────────────────────────────────────────────────────────────────
export interface RoutableAgent {
  userId: string;
  presence: SupportAgentPresence;
  /** Chats this agent is handling now. */
  load: number;
  chatLimit: number;
  lastAssignedAt: Date | null;
}
/**
 * Round-robin: the online agent with room who was given a chat longest ago
 * (never first), then the lightest load, then a fixed order.
 */
export function pickSupportAgent(
  agents: readonly RoutableAgent[],
): RoutableAgent | undefined {
  return agents
    .filter((a) => a.presence === 'online' && a.load < a.chatLimit)
    .sort(
      (a, b) =>
        (a.lastAssignedAt?.getTime() ?? -Infinity) -
          (b.lastAssignedAt?.getTime() ?? -Infinity) ||
        a.load - b.load ||
        a.userId.localeCompare(b.userId),
    )[0];
}

// ── Staff API schemas ──────────────────────────────────────────────────────
const stateSchema = z.enum(supportTicketStates);
const channelSchema = z.enum(supportChannels);
const prioritySchema = z.enum(supportPriorities);
const categorySchema = z.enum(supportCategories);
const tagSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'Use letters, numbers and dashes.');

export const supportTicketTabs = [
  'open',
  'waiting',
  'assistant',
  'mine',
  'unassigned',
  'past_sla',
  'waiting_buyer',
  'solved',
] as const;
export type SupportTicketTab = (typeof supportTicketTabs)[number];
export const supportTicketListInputSchema = z
  .object({
    tab: z.enum(supportTicketTabs).default('open'),
    q: z.string().trim().max(80).default(''),
    channel: channelSchema.optional(),
    category: categorySchema.optional(),
    priority: prioritySchema.optional(),
    assignee: z.union([z.uuid(), z.literal('none')]).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict();
export type SupportTicketListInput = z.input<
  typeof supportTicketListInputSchema
>;

export const supportTicketRowSchema = z
  .object({
    id: z.uuid(),
    ticketNo: z.string(),
    subject: z.string(),
    preview: z.string(),
    buyerId: z.uuid(),
    buyerName: z.string(),
    channel: channelSchema,
    priority: prioritySchema,
    category: categorySchema.nullable(),
    state: stateSchema,
    assigneeId: z.uuid().nullable(),
    assigneeName: z.string().nullable(),
    slaDueAt: z.iso.datetime().nullable(),
    waitingSince: z.iso.datetime().nullable(),
    unread: z.number().int().nonnegative(),
    /** Never handed to a person. */
    byAssistant: z.boolean(),
    version: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime(),
    lastMessageAt: z.iso.datetime(),
  })
  .strict();
export type SupportTicketRow = z.infer<typeof supportTicketRowSchema>;

export const supportTicketPageSchema = z
  .object({
    items: z.array(supportTicketRowSchema).max(50),
    nextCursor: z.string().nullable(),
    prevCursor: z.string().nullable(),
    total: z.number().int().nonnegative(),
    counts: z
      .object({
        open: z.number().int().nonnegative(),
        waiting: z.number().int().nonnegative(),
        assistant: z.number().int().nonnegative(),
        mine: z.number().int().nonnegative(),
        unassigned: z.number().int().nonnegative(),
        past_sla: z.number().int().nonnegative(),
        waiting_buyer: z.number().int().nonnegative(),
        solved: z.number().int().nonnegative(),
      })
      .strict(),
    serverTime: z.iso.datetime(),
  })
  .strict();
export type SupportTicketPage = z.infer<typeof supportTicketPageSchema>;

export const supportKpisSchema = z
  .object({
    open: z.number().int().nonnegative(),
    withAssistant: z.number().int().nonnegative(),
    waiting: z.number().int().nonnegative(),
    longestWaitMinutes: z.number().int().nonnegative(),
    pastSla: z.number().int().nonnegative(),
    pastSlaCategories: z.array(z.string()).max(3),
    firstReplyChatSeconds: z.number().int().nonnegative().nullable(),
    firstReplyEmailSeconds: z.number().int().nonnegative().nullable(),
    solvedByAssistantPercent: z.number().int().min(0).max(100).nullable(),
    rating: z.number().min(1).max(5).nullable(),
    ratings: z.number().int().nonnegative(),
  })
  .strict();
export type SupportKpis = z.infer<typeof supportKpisSchema>;

export const supportTeamMemberSchema = z
  .object({
    userId: z.uuid(),
    name: z.string(),
    presence: z.enum(supportAgentPresences),
    load: z.number().int().nonnegative(),
    chatLimit: z.number().int().positive(),
    lastActiveAt: z.iso.datetime().nullable(),
  })
  .strict();
export const supportTeamSchema = z
  .object({
    members: z.array(supportTeamMemberSchema).max(200),
    assistantChats: z.number().int().nonnegative(),
    hours: z
      .object({
        opensMinute: z.number().int(),
        closesMinute: z.number().int(),
        openDays: z.array(z.number().int().min(0).max(6)),
      })
      .strict(),
    openNow: z.boolean(),
  })
  .strict();
export type SupportTeam = z.infer<typeof supportTeamSchema>;

export const supportMeSchema = z
  .object({
    userId: z.uuid(),
    presence: z.enum(supportAgentPresences),
    load: z.number().int().nonnegative(),
    chatLimit: z.number().int().positive(),
    sound: z.boolean(),
    /** Show "(3) Support" in the tab title while the tab is hidden. */
    titleCount: z.boolean(),
    lead: z.boolean(),
  })
  .strict();
export type SupportMe = z.infer<typeof supportMeSchema>;
export const supportMeUpdateSchema = z
  .object({
    presence: z.enum(supportAgentPresences).optional(),
    sound: z.boolean().optional(),
    titleCount: z.boolean().optional(),
  })
  .strict();

export const supportTicketEventSchema = z
  .object({
    type: z.string(),
    actorName: z.string().nullable(),
    text: z.string(),
    createdAt: z.iso.datetime(),
  })
  .strict();

export const supportBuyerContextSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    online: z.boolean(),
    verified: z.boolean(),
    reseller: z.boolean(),
    strikes: z.number().int().nonnegative(),
    walletAvailableKobo: z.number().int(),
    walletHeldKobo: z.number().int(),
    spentKobo: z.number().int(),
    wins: z.number().int().nonnegative(),
    lastTopUp: z
      .object({
        reference: z.string(),
        credited: z.boolean(),
        at: z.iso.datetime(),
      })
      .strict()
      .nullable(),
    earlier: z
      .array(
        z
          .object({
            id: z.uuid(),
            ticketNo: z.string(),
            subject: z.string(),
            state: stateSchema,
            updatedAt: z.iso.datetime(),
          })
          .strict(),
      )
      .max(5),
  })
  .strict();

export const supportTicketDetailSchema = z
  .object({
    ticket: supportTicketRowSchema
      .extend({
        tags: z.array(z.string()),
        reference: z.string(),
        createdAt: z.iso.datetime(),
        firstRepliedAt: z.iso.datetime().nullable(),
        snoozedUntil: z.iso.datetime().nullable(),
        solvedAt: z.iso.datetime().nullable(),
        rating: z.number().int().min(1).max(5).nullable(),
      })
      .strict(),
    buyer: supportBuyerContextSchema,
    events: z.array(supportTicketEventSchema).max(200),
    can: z
      .object({
        take: z.boolean(),
        assign: z.boolean(),
        reply: z.boolean(),
        resolve: z.boolean(),
        reopen: z.boolean(),
      })
      .strict(),
    agents: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .max(200),
    /**
     * The order this ticket disputes, and refund requests raised from it
     * (2026-12-07). Null for ordinary tickets.
     */
    dispute: z
      .object({
        invoiceNumber: z.string(),
        invoiceStatus: z.string(),
        disputed: z.boolean(),
        canRequestRefund: z.boolean(),
        refunds: z
          .array(
            z
              .object({
                ref: z.string(),
                amountKobo: z.number().int().nonnegative(),
                status: z.enum([
                  'requested',
                  'approved',
                  'rejected',
                  'sent_back',
                ]),
                createdAt: z.iso.datetime(),
              })
              .strict(),
          )
          .max(20),
      })
      .strict()
      .nullable(),
    serverTime: z.iso.datetime(),
  })
  .strict();
export type SupportTicketDetail = z.infer<typeof supportTicketDetailSchema>;

const ticketActionBase = {
  expectedVersion: z.number().int().nonnegative(),
  idempotencyKey: z.uuid(),
};
export const supportTicketActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('take'), ...ticketActionBase }).strict(),
  z
    .object({
      action: z.literal('assign'),
      assigneeId: z.uuid().nullable(),
      ...ticketActionBase,
    })
    .strict(),
  z
    .object({
      action: z.literal('state'),
      state: z.enum(['open', 'waiting_buyer', 'solved']),
      ...ticketActionBase,
    })
    .strict(),
  z
    .object({
      action: z.literal('snooze'),
      until: z.iso.datetime(),
      ...ticketActionBase,
    })
    .strict(),
  z.object({ action: z.literal('reopen'), ...ticketActionBase }).strict(),
  z
    .object({
      action: z.literal('priority'),
      priority: prioritySchema,
      ...ticketActionBase,
    })
    .strict(),
  z
    .object({
      action: z.literal('category'),
      category: categorySchema,
      ...ticketActionBase,
    })
    .strict(),
  z
    .object({
      action: z.literal('tags'),
      tags: z.array(tagSchema).max(10),
      ...ticketActionBase,
    })
    .strict(),
]);
export type SupportTicketAction = z.input<typeof supportTicketActionSchema>;

export const supportBulkActionSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(50),
    action: z.enum(['assign', 'solve', 'priority']),
    assigneeId: z.uuid().nullable().optional(),
    priority: prioritySchema.optional(),
    idempotencyKey: z.uuid(),
  })
  .strict()
  .refine((v) => v.action !== 'assign' || v.assigneeId !== undefined, {
    message: 'Choose who to assign.',
  })
  .refine((v) => v.action !== 'priority' || v.priority !== undefined, {
    message: 'Choose a priority.',
  });
export const supportBulkResultSchema = z
  .object({
    changed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();

export const supportSettingsSchema = z
  .object({
    opensMinute: z.number().int().min(0).max(1439),
    closesMinute: z.number().int().min(1).max(1440),
    openDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    chatFirstReplyMinutes: z.number().int().min(1).max(1440),
    ticketFirstReplyMinutes: z.number().int().min(1).max(10080),
    nextReplyMinutes: z.number().int().min(1).max(10080),
    defaultChatLimit: z.number().int().min(1).max(20),
    autoCloseHours: z.number().int().min(1).max(720),
    awayAfterMinutes: z.number().int().min(1).max(240),
  })
  .strict()
  .refine((v) => v.opensMinute < v.closesMinute, {
    message: 'Support must open before it closes.',
    path: ['closesMinute'],
  });
export type SupportSettings = z.infer<typeof supportSettingsSchema>;

/** Staff socket: something about tickets changed; refetch what is shown. */
export const supportQueueSignalSchema = z
  .object({ conversationId: z.uuid().optional(), reason: z.string().max(40) })
  .strict();
