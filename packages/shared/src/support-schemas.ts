import { z } from 'zod';
import { SUPPORT_PRESENCE_WATCH_MAX } from './support-live';
import {
  SUPPORT_MAX_CARDS,
  SUPPORT_MAX_FILES,
  SUPPORT_MESSAGE_FILES_MAX_BYTES,
  SUPPORT_PDF_MAX_BYTES,
  SUPPORT_PDF_NAME_MAX,
  HELP_SLUG,
  supportCardForPath,
} from './support-composer';
import {
  SUPPORT_ASSISTANT_TEXT_MAX,
  supportAssistantFlowKeys,
} from './support-assistant';
import {
  LIVE_BID_COMMITMENT_NOTICE,
  bidCancellationRequestSchema,
  bidCancellationStateSchema,
  supportConversationSchema,
  supportStatusSchema,
  supportTopicSchema,
  supportTopics,
  type BidCancellationRequestInput,
} from './bid-cancellation-state';
export {
  LIVE_BID_COMMITMENT_NOTICE,
  bidCancellationRequestSchema,
  bidCancellationStateSchema,
  supportConversationSchema,
  supportStatusSchema,
  supportTopicSchema,
  supportTopics,
  type BidCancellationRequestInput,
};
// Deliberately narrow intent matching, not generative interpretation of messages.
export function requestsSupportHuman(text: string): boolean {
  const value = text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /\b(?:dont|do not|no need to)\s+(?:(?:want|need)\s+(?:to\s+)?)?(?:(?:talk|speak|chat|connect|transfer)\s+(?:me\s+)?(?:(?:to|with)\s+)?)?(?:(?:a|an|real|live|the)\s+)*(?:human|person|agent|someone|customer care|support team)\b/.test(
      value,
    )
  )
    return false;
  return (
    /\b(?:talk|speak|chat|connect|transfer|handoff|hand off|need|want)\b.{0,35}\b(?:human|person|agent|someone|customer care|support team)\b/.test(
      value,
    ) ||
    /^(?:a |an |real |live )?(?:human|agent|person)(?: please)?$/.test(value)
  );
}
export const supportRules = {
  dailyBuyerConversations: 5,
  dailyStaffConversations: 50,
  readPerMinute: 180,
  writePerMinute: 30,
  readIpPerMinute: 600,
  writeIpPerMinute: 90,
  deliveryQueue: 'auction-ng-support-delivery',
  deliveryPollMs: 5000,
  imageOffloadBatch: 2,
  pageSize: 10,
  maxPageSize: 50,
  maxText: 4000,
  maxImages: 3,
  maxImageBytes: 300000,
  maxStoredImageBytes: 220000,
  maxConversationImages: 30,
  maxMessages: 1000,
  presenceMs: 60000,
} as const;
export const supportFaqs = [
  {
    id: 'bidding',
    title: 'How do I bid?',
    answer:
      'Verify your email and fund your wallet before bidding. Direct bidding is the default; automatic bidding is an optional private spending limit. Review the total cost before confirming. Late accepted bids can extend a deal. You can follow your position in Bid history.',
  },
  {
    id: 'payments',
    title: 'A payment is pending',
    answer:
      'Open Wallet to check the payment status. A successful payment must be verified before your wallet is credited. Avoid paying again while the first payment is being checked. If it remains unresolved, ask our team and include the payment reference. Never send card details or verification codes.',
  },
  {
    id: 'wallet',
    title: 'Understand my wallet',
    answer:
      'Available funds can be used for new bids and eligible withdrawals. Reserved funds cover existing bid commitments or withdrawals and cannot be spent twice. Your wallet activity shows the recorded credits, reservations and payments.',
  },
  {
    id: 'withdrawals',
    title: 'Help with a withdrawal',
    answer:
      'Withdrawals use your verified own-name bank account. Review the fee and total deduction before confirming. Bank-funded money may qualify for automatic processing; card-funded or unclassified money requires review. Processing is not a promise of instant arrival. Open Wallet for the latest recorded status.',
  },
  {
    id: 'pickup',
    title: 'Collect my purchase',
    answer:
      'Open Awaiting pickup to see paid orders and their collection location. At the collection centre, open Check-in to show your private collection pass to staff. Inspect and test your item before leaving. Do not share your pickup pass in this chat.',
  },
  {
    id: 'condition',
    title: 'Understand item condition',
    answer:
      'Read the condition grade, notes and actual item photos before bidding or buying. Grades describe the listing; they do not replace checking the item. Inspect and test the item at the collection centre before taking it away. GiddyDeal does not offer change-of-mind returns after collection.',
  },
  {
    id: 'account',
    title: 'Keep my account secure',
    answer:
      'Use a unique password and enable an authenticator from Profile. Never share passwords, email codes, authenticator codes, recovery codes, BVN or full card details with support. If you suspect unauthorised access, ask our team immediately.',
  },
] as const;
export const supportFaqIdSchema = z.enum([
  'bidding',
  'payments',
  'wallet',
  'withdrawals',
  'pickup',
  'condition',
  'account',
]);
export const supportCreateSchema = z
  .object({
    subject: z.string().trim().min(3).max(120),
    topic: supportTopicSchema,
    text: z.string().trim().min(1).max(supportRules.maxText),
    reference: z.string().trim().max(80).default(''),
    human: z.boolean().default(false),
    /** Part 3a: the assistant quick reply tapped to start the chat. */
    choice: z
      .string()
      .regex(/^[a-z_]+(?::[a-z0-9_-]{1,40})?$/)
      .optional(),
    idempotencyKey: z.uuid(),
  })
  .strict();
export const supportStaffCreateSchema = supportCreateSchema
  .extend({ buyerEmail: z.email().trim().toLowerCase() })
  .strict();
export const supportImageInputSchema = z
  .object({
    mime: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    data: z
      .string()
      .max(400000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
/** A PDF (part 2b): checked by its signature on the server, always downloaded. */
export const supportFileInputSchema = z
  .object({
    mime: z.literal('application/pdf'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(SUPPORT_PDF_NAME_MAX)
      .refine(
        (name) =>
          !/[\\/:*?"<>|]/.test(name) &&
          [...name].every((c) => c.charCodeAt(0) >= 32),
        'Rename the file without \\ / : * ? " < > |.',
      ),
    data: z
      .string()
      .max(Math.ceil(SUPPORT_PDF_MAX_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export const supportMessageInputSchema = z
  .object({
    text: z.string().trim().max(supportRules.maxText),
    images: z
      .array(supportImageInputSchema)
      .max(supportRules.maxImages)
      .default([]),
    files: z.array(supportFileInputSchema).max(SUPPORT_MAX_FILES).default([]),
    internal: z.boolean().default(false),
    faqId: supportFaqIdSchema.optional(),
    /** Part 3a: an assistant quick reply. */
    choice: z
      .string()
      .regex(/^[a-z_]+(?::[a-z0-9_-]{1,40})?$/)
      .optional(),
    idempotencyKey: z.uuid(),
  })
  .strict()
  .refine(
    (v) =>
      v.text.length > 0 ||
      v.images.length > 0 ||
      v.files.length > 0 ||
      !!v.faqId ||
      !!v.choice,
    'Enter a message or add a file.',
  )
  .refine((v) => v.images.length + v.files.length <= SUPPORT_MAX_FILES, {
    message: `Attach up to ${SUPPORT_MAX_FILES} files to one message.`,
  })
  .refine(
    (v) =>
      [...v.images, ...v.files].reduce((n, f) => n + f.data.length, 0) <=
      Math.ceil(SUPPORT_MESSAGE_FILES_MAX_BYTES / 3) * 4,
    { message: 'Files on one message must add up to less than 5 MB.' },
  );
/** Staff change their own message within five minutes, or remove it. */
export const supportMessageEditSchema = z.union([
  z
    .object({ text: z.string().trim().min(1).max(supportRules.maxText) })
    .strict(),
  z.object({ delete: z.literal(true) }).strict(),
]);
export const supportActionSchema = z
  .object({
    action: z.enum(['handoff', 'claim', 'release', 'resolve', 'reopen']),
    expectedVersion: z.number().int().nonnegative(),
    idempotencyKey: z.uuid(),
  })
  .strict();
export const supportListInputSchema = z
  .object({
    status: z.enum(['all', 'open', 'in_progress', 'resolved']).default('all'),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();
export const supportMessagesInputSchema = supportListInputSchema
  .omit({ status: true })
  .extend({
    // Catch-up after a reconnect: only messages newer than this sequence,
    // oldest first. Not combined with the older-pages cursor.
    after: z.coerce.number().int().min(0).max(1_000_000).optional(),
  })
  .strict()
  .refine((v) => v.after === undefined || v.cursor === undefined, {
    message: 'Use either after or cursor.',
  });
export const supportAttachmentSchema = z.object({
  id: z.uuid(),
  mime: z.enum(['image/webp', 'application/pdf']),
  bytes: z.number().int().positive(),
  /** PDFs only. */
  name: z.string().nullable().default(null),
  /** Images with a small preview to show in the chat. */
  thumb: z.boolean().default(false),
});
const lotNumberRef = z
  .string()
  .regex(/^(?:LOT|DEMO|DEMO-PREVIEW)-[A-Z0-9]{4,16}$/);
export const supportCardRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('lot'), ref: z.union([z.uuid(), lotNumberRef]) }),
  z.object({ type: z.literal('invoice'), ref: z.uuid() }),
  z.object({ type: z.literal('wallet'), ref: z.literal('me') }),
  // Part 3a: help articles and the assistant's look-ups.
  z.object({
    type: z.literal('article'),
    ref: z.string().max(80).regex(HELP_SLUG),
  }),
  z.object({
    type: z.literal('transfer'),
    ref: z
      .string()
      .regex(
        /^[pr]-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
  }),
  z.object({ type: z.literal('pickup'), ref: z.uuid() }),
]);
/** A quick-reply button under an assistant message. */
export const supportQuickReplySchema = z.object({
  id: z.string().regex(/^[a-z_]+(?::[a-z0-9_-]{1,40})?$/),
  label: z.string().min(1).max(40),
});
/** A list that keeps only the items this version understands. */
function known<T extends z.ZodType>(item: T, max: number) {
  return z
    .array(z.unknown())
    .max(max)
    .default([])
    .transform((list) =>
      list.flatMap((value) => {
        const parsed = item.safeParse(value);
        return parsed.success ? [parsed.data as z.output<T>] : [];
      }),
    );
}
export const supportMessageSchema = z.object({
  id: z.uuid(),
  author: z.enum(['buyer', 'staff', 'assistant', 'system']),
  authorName: z.string(),
  text: z.string(),
  internal: z.boolean(),
  createdAt: z.iso.datetime(),
  attachments: z.array(supportAttachmentSchema),
  sequence: z.number().int().nonnegative(),
  /** Part 2b: edited or deleted staff messages, and our own link cards. */
  editedAt: z.iso.datetime().nullable().default(null),
  deleted: z.boolean().default(false),
  // Unknown card types and buttons from a newer server are dropped, so
  // installed apps keep working (part 3b).
  cards: known(supportCardRefSchema, SUPPORT_MAX_CARDS),
  /** Set for your own staff message while you may still change it. */
  editableUntil: z.iso.datetime().nullable().default(null),
  /** Part 3a: quick replies under an assistant message. */
  actions: known(supportQuickReplySchema, 8),
});
export const supportPageSchema = z.object({
  items: z.array(supportConversationSchema).max(50),
  nextCursor: z.string().nullable(),
});
export const supportSeenMarkSchema = z.object({
  sequence: z.number().int().nonnegative(),
  at: z.iso.datetime(),
});
export const supportMessagePageSchema = z.object({
  items: z.array(supportMessageSchema).max(50),
  nextCursor: z.string().nullable(),
  /** Last message each side has seen, for "Seen" ticks. */
  buyerSeen: supportSeenMarkSchema.nullable(),
  staffSeen: supportSeenMarkSchema.nullable(),
});
export const supportAvailabilitySchema = z.object({
  available: z.boolean(),
  attachmentsEnabled: z.boolean().default(false),
});
export const supportDeliveryReportSchema = z
  .object({ ok: z.literal(true) })
  .strict();
export const supportPresenceSchema = z
  .object({ accepting: z.boolean() })
  .strict();
export const supportSignalSchema = z.object({ conversationId: z.uuid() });
export const supportChangeTypeSchema = z.enum(['message', 'ticket']);
export const supportBridgeSchema = supportSignalSchema
  .extend({
    buyerId: z.uuid(),
    staffOnly: z.boolean(),
    type: supportChangeTypeSchema.default('ticket'),
  })
  .strict();

// ── Live layer (support part 2a, 2026-12-06) ──────────────────────────────
// Typing and presence are never stored; "seen" is.
export const supportSideSchema = z.enum(['buyer', 'staff']);
export const supportSeenInputSchema = z
  .object({ sequence: z.number().int().min(0).max(1_000_000) })
  .strict();
export const supportSeenResultSchema = supportSeenMarkSchema
  .extend({ moved: z.boolean() })
  .strict();
export const supportSeenEventSchema = supportSeenMarkSchema
  .extend({ conversationId: z.uuid(), by: supportSideSchema })
  .strict();
export const supportSeenBridgeSchema = supportSeenEventSchema
  .extend({ buyerId: z.uuid() })
  .strict();
/** What a socket sends while someone types. `note`: an internal note. */
export const supportTypingInputSchema = z
  .object({
    conversationId: z.uuid(),
    typing: z.boolean(),
    note: z.boolean().default(false),
  })
  .strict();
export const supportTypingEventSchema = z.object({
  conversationId: z.uuid(),
  by: supportSideSchema,
  userId: z.uuid(),
  name: z.string().min(1).max(60),
  typing: z.boolean(),
  /** Staff writing an internal note; buyers never receive these. */
  note: z.boolean(),
});
export const supportTypingBridgeSchema = supportTypingEventSchema
  .extend({ buyerId: z.uuid(), socketId: z.string().min(1).max(40) })
  .strict();
/** The realtime server asks the API once whether a socket may type here. */
export const supportLiveAccessSchema = z
  .object({
    conversationId: z.uuid(),
    buyerId: z.uuid(),
    by: supportSideSchema,
    name: z.string().min(1).max(60),
  })
  .strict();
export const supportPresenceWatchSchema = z
  .object({
    buyerIds: z.array(z.uuid()).max(SUPPORT_PRESENCE_WATCH_MAX),
  })
  .strict();
export const supportPresenceEventSchema = z.object({
  buyerId: z.uuid(),
  online: z.boolean(),
});
export type SupportConversation = z.infer<typeof supportConversationSchema>;
export type SupportMessage = z.infer<typeof supportMessageSchema>;
export type SupportCreate = z.input<typeof supportCreateSchema>;
export type SupportMessageInput = z.input<typeof supportMessageInputSchema>;
export type SupportAction = z.infer<typeof supportActionSchema>;
export type SupportListInput = z.input<typeof supportListInputSchema>;
export type SupportSeenMark = z.infer<typeof supportSeenMarkSchema>;
export type SupportSeenEvent = z.infer<typeof supportSeenEventSchema>;
export type SupportTypingEvent = z.infer<typeof supportTypingEventSchema>;
export type SupportTypingInput = z.input<typeof supportTypingInputSchema>;
export type SupportLiveAccess = z.infer<typeof supportLiveAccessSchema>;
export type SupportPresenceEvent = z.infer<typeof supportPresenceEventSchema>;
export type SupportChangeType = z.infer<typeof supportChangeTypeSchema>;

// ── Cards, saved replies and link search (support part 2b, 2026-12-06) ───
/** `refs=lot:LOT-AB12CD,invoice:<id>,wallet:me`, at most five. */
export const supportCardsInputSchema = z
  .object({
    refs: z
      .string()
      .max(400)
      .transform((value, ctx) => {
        const refs = value.split(',').filter(Boolean);
        const parsed = refs.map((r) => {
          const at = r.indexOf(':');
          return supportCardRefSchema.safeParse({
            type: r.slice(0, at),
            ref: r.slice(at + 1),
          });
        });
        if (
          !refs.length ||
          refs.length > SUPPORT_MAX_CARDS ||
          parsed.some((p) => !p.success)
        ) {
          ctx.addIssue({ code: 'custom', message: 'Check the card list.' });
          return z.NEVER;
        }
        return parsed.flatMap((p) => (p.success ? [p.data] : []));
      }),
  })
  .strict();
const money = z.number().int().nonnegative();
export const supportCardSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('lot'),
    ref: z.string(),
    id: z.uuid(),
    lotNumber: z.string(),
    title: z.string(),
    path: z.string(),
    imageUrl: z.string().nullable(),
    priceKobo: money,
    endAt: z.iso.datetime(),
    state: z.enum(['upcoming', 'live', 'ended']),
    /** The conversation buyer's position on this lot. */
    position: z.enum(['winning', 'outbid', 'won', 'lost']).nullable(),
  }),
  z.object({
    type: z.literal('invoice'),
    ref: z.string(),
    id: z.uuid(),
    number: z.string(),
    totalKobo: money,
    status: z.string(),
    path: z.string(),
  }),
  z.object({
    type: z.literal('wallet'),
    ref: z.literal('me'),
    availableKobo: money,
    heldKobo: money,
    path: z.string(),
  }),
  z.object({
    type: z.literal('article'),
    ref: z.string(),
    title: z.string(),
    summary: z.string(),
    path: z.string(),
  }),
  /** A transfer into the buyer's GiddyDeal account, as we recorded it. */
  z.object({
    type: z.literal('transfer'),
    ref: z.string(),
    amountKobo: money,
    receivedAt: z.iso.datetime(),
    credited: z.boolean(),
    /** Wallet entry number when credited. */
    entry: z.string().nullable(),
  }),
  /** An order waiting for pickup. The pass code is never shown in chat. */
  z.object({
    type: z.literal('pickup'),
    ref: z.string(),
    invoiceNumber: z.string(),
    hub: z.string(),
    address: z.string(),
    slotAt: z.iso.datetime().nullable(),
    path: z.string(),
  }),
  /** Not found, or not yours to see: the same answer for both. */
  z.object({ type: z.literal('missing'), ref: z.string() }),
]);
export const supportCardsSchema = z.object({
  items: known(supportCardSchema, SUPPORT_MAX_CARDS),
});

const replyTitle = z.string().trim().min(1).max(80);
const replyBody = z.string().trim().min(1).max(supportRules.maxText);
const replyCategory = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,23}$/)
  .nullable();
export const supportSavedReplySchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    categoryKey: z.string().nullable(),
    shared: z.boolean(),
    /** You may change or archive it. */
    canEdit: z.boolean(),
    archived: z.boolean(),
    version: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime(),
    updatedByName: z.string(),
  })
  .strict();
export const supportSavedReplyListInputSchema = z
  .object({
    q: z.string().trim().max(60).default(''),
    scope: z.enum(['all', 'mine', 'shared', 'archived']).default('all'),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export const supportSavedReplyPageSchema = z
  .object({
    items: z.array(supportSavedReplySchema).max(50),
    nextCursor: z.string().nullable(),
    /** Team leads manage shared replies. */
    canShare: z.boolean(),
  })
  .strict();
export const supportSavedReplyCreateSchema = z
  .object({
    title: replyTitle,
    body: replyBody,
    categoryKey: replyCategory.default(null),
    /** A retry with the same title and text returns the saved one. */
    shared: z.boolean().default(false),
  })
  .strict();
export const supportSavedReplyUpdateSchema = z
  .object({
    title: replyTitle.optional(),
    body: replyBody.optional(),
    categoryKey: replyCategory.optional(),
    archived: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (v) =>
      v.title !== undefined ||
      v.body !== undefined ||
      v.categoryKey !== undefined ||
      v.archived !== undefined,
    { message: 'Change something first.' },
  );
export const supportSavedReplySuggestInputSchema = z
  .object({ ticket: z.uuid() })
  .strict();
export const supportSavedReplySuggestSchema = z
  .object({ items: z.array(supportSavedReplySchema).max(3) })
  .strict();

export const supportLinkSearchInputSchema = z
  .object({
    ticket: z.uuid(),
    q: z.string().trim().max(60).default(''),
  })
  .strict();
export const supportLinkResultSchema = z
  .object({
    type: z.enum(['lot', 'invoice', 'wallet', 'article']),
    label: z.string(),
    detail: z.string(),
    /** A path on the buyer site, e.g. /lots/…; it becomes a card. */
    path: z.string().refine((p) => supportCardForPath(p) !== null),
  })
  .strict();
export const supportLinkSearchSchema = z
  .object({ items: z.array(supportLinkResultSchema).max(10) })
  .strict();
export type SupportCardRefValue = z.infer<typeof supportCardRefSchema>;
export type SupportCard = z.infer<typeof supportCardSchema>;
export type SupportMessageEdit = z.infer<typeof supportMessageEditSchema>;
export type SupportFileInput = z.infer<typeof supportFileInputSchema>;
export type SupportAttachment = z.infer<typeof supportAttachmentSchema>;
export type SupportSavedReply = z.infer<typeof supportSavedReplySchema>;
export type SupportSavedReplyListInput = z.input<
  typeof supportSavedReplyListInputSchema
>;
export type SupportSavedReplyCreate = z.input<
  typeof supportSavedReplyCreateSchema
>;
export type SupportSavedReplyUpdate = z.input<
  typeof supportSavedReplyUpdateSchema
>;
export type SupportLinkResult = z.infer<typeof supportLinkResultSchema>;

// ── Assistant settings, ratings and chat status (support part 3a) ───────
export const supportAssistantFlowSchema = z
  .object({
    key: z.enum(supportAssistantFlowKeys),
    label: z.string(),
    enabled: z.boolean(),
    /** The words in use (defaults with staff changes laid over them). */
    copy: z.record(z.string(), z.string()),
    /** The original words, for "Reset". */
    defaults: z.record(z.string(), z.string()),
    version: z.number().int().nonnegative(),
    updatedAt: z.iso.datetime(),
    updatedByName: z.string().nullable(),
    /** The last 30 days. */
    stats: z
      .object({
        started: z.number().int().nonnegative(),
        solved: z.number().int().nonnegative(),
        handedOver: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();
export const supportAssistantPageSchema = z
  .object({
    items: z.array(supportAssistantFlowSchema),
    /** Team leads may change the assistant. */
    canEdit: z.boolean(),
  })
  .strict();
export const supportAssistantUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** Only the flow's own keys; an empty text goes back to the default. */
    copy: z
      .record(
        z.string().regex(/^[a-zA-Z]{1,24}$/),
        z.string().trim().max(SUPPORT_ASSISTANT_TEXT_MAX),
      )
      .optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => v.enabled !== undefined || v.copy !== undefined, {
    message: 'Change something first.',
  });
/** A buyer's rating once their ticket is solved: 1–5 stars and a comment. */
export const supportRatingInputSchema = z
  .object({
    stars: z.number().int().min(1).max(5),
    comment: z.string().trim().max(500).default(''),
    idempotencyKey: z.uuid(),
  })
  .strict();
/** What the buyer's chat shows beside the messages. */
export const supportChatStatusSchema = z.object({
  ticketNo: z.string(),
  state: z.string(),
  /** While waiting for a person: place in line and a rough wait. */
  queue: z
    .object({
      position: z.number().int().positive(),
      waitMinutes: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  /** Outside support hours: when a person will reply. */
  closedNote: z.string().nullable(),
  rating: z.object({
    canRate: z.boolean(),
    stars: z.number().int().min(1).max(5).nullable(),
  }),
});
export type SupportAssistantFlow = z.infer<typeof supportAssistantFlowSchema>;
export type SupportAssistantPage = z.infer<typeof supportAssistantPageSchema>;
export type SupportAssistantUpdate = z.input<
  typeof supportAssistantUpdateSchema
>;
export type SupportRatingInput = z.input<typeof supportRatingInputSchema>;
export type SupportChatStatus = z.infer<typeof supportChatStatusSchema>;
export type SupportQuickReply = z.infer<typeof supportQuickReplySchema>;
/** The assistant's first message, shown before a chat is started. */
export const supportAssistantGreetingSchema = z.object({
  text: z.string(),
  actions: z.array(supportQuickReplySchema).max(8),
  closedNote: z.string().nullable(),
});
export type SupportAssistantGreeting = z.infer<
  typeof supportAssistantGreetingSchema
>;

// ── Buyer Help home (support part 3b) ───────────────────────────────────
export const supportHomeConversationSchema = z.object({
  id: z.uuid(),
  ticketNo: z.string(),
  subject: z.string(),
  state: z.string(),
  /** The person handling it, when there is one. */
  agentName: z.string().nullable(),
  /** The latest public message, shortened. */
  preview: z.string(),
  previewFrom: z.enum(['you', 'assistant', 'staff', 'system']),
  /** Replies the buyer hasn't seen. */
  unread: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export const supportHomeSchema = z.object({
  /** Open conversations first, then the latest; at most 5. */
  conversations: z.array(supportHomeConversationSchema).max(5),
  /** Typical first reply after a hand-over (last 7 days), in minutes. */
  replyMinutes: z.number().int().positive().nullable(),
  /** Outside support hours: when a person will reply. */
  closedNote: z.string().nullable(),
});
export type SupportHomeConversation = z.infer<
  typeof supportHomeConversationSchema
>;
export type SupportHome = z.infer<typeof supportHomeSchema>;
/** Replies the buyer hasn't read yet, across their chats (2026-12-07). */
export const supportUnreadSchema = z.object({
  total: z.number().int().nonnegative(),
});
export type SupportUnread = z.infer<typeof supportUnreadSchema>;
