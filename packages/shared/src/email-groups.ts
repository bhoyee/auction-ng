import { z } from 'zod';
import { buyerSegments, buyerSpentBands } from './buyers-admin';

// Email a group of buyers (owner brief, 2026-12-01).

/** Groups bigger than this need another admin's approval (setting default). */
export const DEFAULT_GROUP_APPROVAL_OVER = 500;
/** Lagos hours when scheduled group emails may not go out: 9pm to 7am. */
export const GROUP_QUIET_FROM_HOUR = 21;
export const GROUP_QUIET_UNTIL_HOUR = 7;
export const GROUP_MAX_LOTS = 6;

/** Group email settings (2026-12-02): who needs a second admin's approval. */
export const groupSettingsSchema = z
  .object({
    approvalOver: z.number().int().min(1).max(1_000_000),
    updatedAt: z.iso.datetime().nullable(),
    updatedBy: z.string().nullable(),
  })
  .strict();
export type GroupSettings = z.infer<typeof groupSettingsSchema>;
export const groupSettingsSaveSchema = z
  .object({
    approvalOver: z.number().int().min(1).max(1_000_000),
    reason: z.string().trim().min(5).max(500),
  })
  .strict();

/** True between 9pm and 7am Lagos time (UTC+1, no daylight saving). */
export function isGroupQuietHour(at: Date) {
  const hour = (at.getUTCHours() + 1) % 24;
  return hour >= GROUP_QUIET_FROM_HOUR || hour < GROUP_QUIET_UNTIL_HOUR;
}

export const groupLastActive = ['7', '30', '90', 'idle60'] as const;
export const groupLastActiveLabels: Record<
  (typeof groupLastActive)[number],
  string
> = {
  '7': 'Bid in the last 7 days',
  '30': 'Bid in the last 30 days',
  '90': 'Bid in the last 90 days',
  idle60: 'Haven’t bid in 60 days',
};
export const groupJoined = ['30', '90', '365'] as const;
export const groupJoinedLabels: Record<(typeof groupJoined)[number], string> = {
  '30': 'Joined in the last 30 days',
  '90': 'Joined in the last 90 days',
  '365': 'Joined in the last year',
};

export const groupFiltersSchema = z
  .object({
    segments: z.array(z.enum(buyerSegments)).max(3).optional(),
    /** Usual pickup hub (buyers don't give a city). */
    locationId: z.uuid().optional(),
    /** Bid on this category in the last 90 days. */
    categoryId: z.uuid().optional(),
    lastActive: z.enum(groupLastActive).optional(),
    spent: z
      .enum(
        Object.keys(buyerSpentBands) as [
          keyof typeof buyerSpentBands,
          ...(keyof typeof buyerSpentBands)[],
        ],
      )
      .optional(),
    toCollect: z.literal(true).optional(),
    joined: z.enum(groupJoined).optional(),
    /** At most this many active strikes. */
    maxStrikes: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  })
  .strict();
export type GroupFilters = z.infer<typeof groupFiltersSchema>;

/** Saved groups everyone gets (owner brief). */
export const groupPresets = [
  { key: 'active', name: 'All active buyers', filters: { lastActive: '30' } },
  {
    key: 'to-collect',
    name: 'Items not collected',
    filters: { toCollect: true },
  },
  {
    key: 'idle',
    name: 'Haven’t bid in 60 days',
    filters: { lastActive: 'idle60' },
  },
] as const satisfies readonly {
  key: string;
  name: string;
  filters: GroupFilters;
}[];

export const groupKinds = ['service', 'news'] as const;
export type GroupKind = (typeof groupKinds)[number];

export const groupCountInputSchema = z
  .object({ filters: groupFiltersSchema, kind: z.enum(groupKinds) })
  .strict();
export const groupCountSchema = z
  .object({
    matches: z.number().int().nonnegative(),
    recipients: z.number().int().nonnegative(),
    excluded: z
      .object({
        noNews: z.number().int().nonnegative(),
        suspended: z.number().int().nonnegative(),
        notReachable: z.number().int().nonnegative(),
      })
      .strict(),
    approvalOver: z.number().int().positive(),
  })
  .strict();
export type GroupCount = z.infer<typeof groupCountSchema>;

export const groupMemberSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    buyerNumber: z.string(),
    hub: z.string().nullable(),
  })
  .strict();
export const groupMembersPageSchema = z
  .object({
    items: z.array(groupMemberSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();

/** A button in the email: a label and a page on the buyer website. */
export const groupButtonSchema = z
  .object({
    label: z.string().trim().min(2).max(40),
    path: z
      .string()
      .trim()
      .max(300)
      .regex(
        /^\/(?!\/)[A-Za-z0-9\-._~/?=&%+]*$/,
        'Use a page on the buyer site, like /search?q=phones',
      ),
  })
  .strict();

const content = {
  kind: z.enum(groupKinds),
  subject: z.string().trim().min(1).max(150),
  message: z.string().trim().min(1).max(5000),
  lotIds: z.array(z.uuid()).max(GROUP_MAX_LOTS).default([]),
  button: groupButtonSchema.optional(),
};
export const groupPreviewInputSchema = z.object(content).strict();
export type GroupPreviewInput = z.input<typeof groupPreviewInputSchema>;
export const groupPreviewSchema = z
  .object({ subject: z.string(), html: z.string() })
  .strict();

export const groupDraftSchema = z
  .object({
    idempotencyKey: z.uuid(),
    id: z.uuid().optional(),
    expectedRevision: z.number().int().positive().optional(),
    ...content,
    filters: groupFiltersSchema,
  })
  .strict();
export type GroupDraft = z.input<typeof groupDraftSchema>;

export const groupSubmitSchema = z
  .object({
    id: z.uuid(),
    expectedRevision: z.number().int().positive(),
    /** Omit to send now. */
    scheduledFor: z.iso.datetime().optional(),
  })
  .strict();
export type GroupSubmit = z.input<typeof groupSubmitSchema>;
export const groupDecisionSchema = z
  .object({
    id: z.uuid(),
    expectedRevision: z.number().int().positive(),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(500),
  })
  .strict();
export type GroupDecision = z.input<typeof groupDecisionSchema>;
export const groupCancelSchema = z
  .object({ id: z.uuid(), expectedRevision: z.number().int().positive() })
  .strict();
export const groupTestSchema = groupPreviewInputSchema;

export const groupStatuses = [
  'draft',
  'waiting_approval',
  'scheduled',
  'sending',
  'sent',
  'cancelled',
  'rejected',
] as const;
export type GroupStatus = (typeof groupStatuses)[number];
export const groupStatusLabels: Record<GroupStatus, string> = {
  draft: 'Draft',
  waiting_approval: 'Waiting approval',
  scheduled: 'Scheduled',
  sending: 'Sending',
  sent: 'Sent',
  cancelled: 'Cancelled',
  rejected: 'Rejected',
};

const report = {
  sent: z.number().int().nonnegative(),
  delivered: z.number().int().nonnegative(),
  opened: z.number().int().nonnegative(),
  clicked: z.number().int().nonnegative(),
  bounced: z.number().int().nonnegative(),
};
export const groupCampaignRowSchema = z
  .object({
    id: z.uuid(),
    subject: z.string(),
    kind: z.enum(groupKinds),
    status: z.enum(groupStatuses),
    recipientCount: z.number().int().nullable(),
    scheduledFor: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    createdBy: z.string(),
    ...report,
  })
  .strict();
export type GroupCampaignRow = z.infer<typeof groupCampaignRowSchema>;
export const groupCampaignPageSchema = z
  .object({
    items: z.array(groupCampaignRowSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const groupCampaignSchema = groupCampaignRowSchema
  .extend({
    message: z.string(),
    lotIds: z.array(z.uuid()),
    lots: z.array(
      z
        .object({
          id: z.uuid(),
          lotNumber: z.string(),
          title: z.string(),
          startPriceKobo: z.number().int(),
          imageUrl: z.string().nullable(),
        })
        .strict(),
    ),
    button: groupButtonSchema.nullable(),
    filters: groupFiltersSchema,
    excluded: groupCountSchema.shape.excluded.nullable(),
    revision: z.number().int().positive(),
    createdById: z.uuid(),
    approvedBy: z.string().nullable(),
    approvedAt: z.iso.datetime().nullable(),
    approvalNote: z.string().nullable(),
    startedAt: z.iso.datetime().nullable(),
    /** The viewer may approve or reject it (an admin who didn't write it). */
    canDecide: z.boolean(),
  })
  .strict();
export type GroupCampaign = z.infer<typeof groupCampaignSchema>;

export const groupRecipientsPageSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.uuid(),
          name: z.string(),
          buyerNumber: z.string(),
          status: z.string(),
        })
        .strict(),
    ),
    nextCursor: z.string().nullable(),
  })
  .strict();

export const groupLotOptionSchema = z
  .object({
    id: z.uuid(),
    lotNumber: z.string(),
    title: z.string(),
    startPriceKobo: z.number().int(),
    imageUrl: z.string().nullable(),
  })
  .strict();
export const groupLotOptionsSchema = z
  .object({ items: z.array(groupLotOptionSchema).max(20) })
  .strict();

export const savedGroupSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    filters: groupFiltersSchema,
    createdBy: z.string(),
  })
  .strict();
export const savedGroupListSchema = z
  .object({ items: z.array(savedGroupSchema).max(100) })
  .strict();
export const savedGroupSaveSchema = z
  .object({
    idempotencyKey: z.uuid(),
    name: z.string().trim().min(2).max(60),
    filters: groupFiltersSchema,
  })
  .strict();
export type SavedGroupSave = z.input<typeof savedGroupSaveSchema>;
