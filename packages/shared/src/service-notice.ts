import { z } from 'zod';

// Status message for buyers (owner-approved 2026-12-17): one short message at
// the top of every buyer page and in the app, written by support team leads
// and admins. Plain text only, and it always ends by itself.

export const SERVICE_NOTICE_MAX = 160;
export const serviceNoticeTones = ['info', 'warning'] as const;
export type ServiceNoticeTone = (typeof serviceNoticeTones)[number];
/** How long a message shows, in hours. */
export const serviceNoticeHours = [1, 3, 6, 12, 24, 48, 72] as const;

export const serviceNoticeMessageSchema = z
  .string()
  .trim()
  .min(10, 'Write at least 10 characters.')
  .max(SERVICE_NOTICE_MAX, `Keep it to ${SERVICE_NOTICE_MAX} characters.`)
  .refine((v) => !/[<>{}]/.test(v), 'Use plain words, without < > { }.')
  .refine(
    (v) => !/(https?:|www\.|\.[a-z]{2,}\/)/i.test(v),
    'Links can’t be added. Point buyers to the help centre in words.',
  );

const noticeSchema = z
  .object({
    message: z.string().min(1).max(SERVICE_NOTICE_MAX),
    tone: z.enum(serviceNoticeTones),
    endsAt: z.iso.datetime(),
  })
  .strict();
export type ServiceNotice = z.infer<typeof noticeSchema>;

/** What buyers get: the message showing now, or null. */
export const publicServiceNoticeSchema = z
  .object({ notice: noticeSchema.nullable() })
  .strict();

export const serviceNoticeStaffSchema = z
  .object({
    notice: noticeSchema.nullable(),
    revision: z.number().int().min(0),
    updatedAt: z.iso.datetime(),
    /** Support team leads and admins may change it. */
    canEdit: z.boolean(),
  })
  .strict();
export type ServiceNoticeStaff = z.infer<typeof serviceNoticeStaffSchema>;

const base = {
  expectedRevision: z.number().int().min(0),
  idempotencyKey: z.uuid(),
};
export const serviceNoticeUpdateSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('show'),
      message: serviceNoticeMessageSchema,
      tone: z.enum(serviceNoticeTones),
      hours: z
        .number()
        .int()
        .refine(
          (h) => (serviceNoticeHours as readonly number[]).includes(h),
          'Choose how long it shows.',
        ),
      ...base,
    })
    .strict(),
  z.object({ action: z.literal('clear'), ...base }).strict(),
]);
export type ServiceNoticeUpdate = z.infer<typeof serviceNoticeUpdateSchema>;

/** Ready messages, the same words as docs/INCIDENT_PLAN.md. */
export const serviceNoticePresets: readonly {
  label: string;
  tone: ServiceNoticeTone;
  message: string;
}[] = [
  {
    label: 'Site slow or down',
    tone: 'warning',
    message:
      'Some pages aren’t loading right now. We’re fixing it. Your wallet and bids are safe.',
  },
  {
    label: 'Bidding paused',
    tone: 'warning',
    message:
      'Bidding is paused for a short while to fix a problem. Every item keeps its remaining time, and your bids and held money are safe.',
  },
  {
    label: 'Top-ups paused',
    tone: 'warning',
    message:
      'Top-ups are paused for a short while. Money you have already sent will still be added. Your balance is safe.',
  },
  {
    label: 'Withdrawals paused',
    tone: 'warning',
    message:
      'New withdrawals are paused for a short while. Withdrawals already on their way will still be paid.',
  },
  {
    label: 'Fixed',
    tone: 'info',
    message:
      'Everything is working again. Thanks for your patience. If something still looks wrong, contact support.',
  },
];
