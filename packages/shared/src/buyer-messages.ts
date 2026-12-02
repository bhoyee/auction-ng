import { z } from 'zod';
import { emailPlaceholders, type EmailPlaceholder } from './email-layout';

// Send email to one buyer (owner brief, 2026-12-01). Always a service email;
// replies go to the support inbox.

/** Emails one staff member may send to one buyer in an hour. */
export const BUYER_EMAIL_HOURLY_LIMIT = 20;
/** Test emails one staff member may send to themselves in an hour. */
export const BUYER_EMAIL_TEST_HOURLY_LIMIT = 20;

/**
 * Placeholders staff can use. The pickup code is a collection credential
 * that changes, so it is never emailed: buyers see it in the app.
 */
export const staffEmailPlaceholders = emailPlaceholders.filter(
  (p): p is Exclude<EmailPlaceholder, 'pickupCode'> => p !== 'pickupCode',
);

const subject = z.string().trim().min(1).max(150);
const body = z.string().trim().min(1).max(5000);

export const emailTemplateSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    subject: z.string(),
    body: z.string(),
    revision: z.number().int().positive(),
    updatedAt: z.iso.datetime(),
    updatedBy: z.string().nullable(),
    /** Group email templates (2026-12-02); otherwise for one buyer. */
    forGroups: z.boolean(),
    kind: z.enum(['service', 'news']),
  })
  .strict();
export type EmailTemplate = z.infer<typeof emailTemplateSchema>;
export const emailTemplateListSchema = z
  .object({ items: z.array(emailTemplateSchema).max(100) })
  .strict();

export const emailTemplateSaveSchema = z
  .object({
    idempotencyKey: z.uuid(),
    id: z.uuid().optional(),
    expectedRevision: z.number().int().positive().optional(),
    name: z.string().trim().min(2).max(60),
    subject,
    body,
    forGroups: z.boolean().default(false),
    /** One-buyer templates are always service emails. */
    kind: z.enum(['service', 'news']).default('service'),
  })
  .strict()
  .refine((v) => v.forGroups || v.kind === 'service', {
    message: 'Emails to one buyer are always service emails.',
    path: ['kind'],
  })
  .refine((v) => !v.id || v.expectedRevision !== undefined, {
    message: 'Reload the template before saving.',
    path: ['expectedRevision'],
  });
export type EmailTemplateSave = z.input<typeof emailTemplateSaveSchema>;
export const emailTemplateArchiveSchema = z
  .object({
    idempotencyKey: z.uuid(),
    id: z.uuid(),
    expectedRevision: z.number().int().positive(),
  })
  .strict();
export type EmailTemplateArchive = z.input<typeof emailTemplateArchiveSchema>;

export const buyerEmailLinkSchema = z
  .object({ kind: z.enum(['invoice', 'lot']), id: z.uuid() })
  .strict();
export const buyerEmailDraftSchema = z
  .object({
    templateId: z.uuid().optional(),
    subject,
    message: body,
    link: buyerEmailLinkSchema.optional(),
  })
  .strict();
export type BuyerEmailDraft = z.input<typeof buyerEmailDraftSchema>;
export const buyerEmailSendSchema = buyerEmailDraftSchema
  .extend({
    idempotencyKey: z.uuid(),
    /** Send it to yourself instead of the buyer. */
    test: z.boolean().default(false),
  })
  .strict();
export type BuyerEmailSend = z.input<typeof buyerEmailSendSchema>;

export const buyerEmailPreviewSchema = z
  .object({
    subject: z.string(),
    html: z.string(),
    /** Placeholders with no value yet (link an invoice to fill them). */
    missing: z.array(z.enum(emailPlaceholders)),
    to: z.string().nullable(),
    reachable: z.boolean(),
  })
  .strict();
export type BuyerEmailPreview = z.infer<typeof buyerEmailPreviewSchema>;

export const buyerEmailSentSchema = z
  .object({
    id: z.uuid(),
    status: z.string(),
    message: z.string(),
  })
  .strict();

/** What the staff member can link: the buyer's recent invoices and lots. */
export const buyerEmailLinkOptionsSchema = z
  .object({
    invoices: z.array(z.object({ id: z.uuid(), label: z.string() }).strict()),
    lots: z.array(z.object({ id: z.uuid(), label: z.string() }).strict()),
  })
  .strict();
export type BuyerEmailLinkOptions = z.infer<typeof buyerEmailLinkOptionsSchema>;

/** One logged email, shown exactly as sent. */
export const buyerEmailViewSchema = z
  .object({
    id: z.uuid(),
    subject: z.string(),
    html: z.string(),
    kind: z.enum(['service', 'news']),
    status: z.string(),
    sentBy: z.string().nullable(),
    createdAt: z.iso.datetime(),
    deliveredAt: z.iso.datetime().nullable(),
    openedAt: z.iso.datetime().nullable(),
    clickedAt: z.iso.datetime().nullable(),
    bouncedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type BuyerEmailView = z.infer<typeof buyerEmailViewSchema>;
