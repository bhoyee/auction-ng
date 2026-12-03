import { z } from 'zod';

// Email service (2026-12-01).

/** Delivery states of a logged email, in the order they normally happen. */
export const emailStatuses = [
  'queued',
  'sending',
  'sent',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'failed',
  'suppressed',
  'cancelled',
] as const;
export type EmailStatus = (typeof emailStatuses)[number];

/** Whether a buyer's address can still receive email. */
export const emailAddressStatuses = ['ok', 'bounced', 'complained'] as const;
export type EmailAddressStatus = (typeof emailAddressStatuses)[number];

/** A buyer's email choices. Service emails cannot be switched off. */
export const buyerEmailPreferencesSchema = z
  .object({ newsAndOffers: z.boolean() })
  .strict();
export type BuyerEmailPreferences = z.infer<typeof buyerEmailPreferencesSchema>;

/** Body of the no-login unsubscribe call made from an email link. */
export const emailUnsubscribeInputSchema = z
  .object({ token: z.string().min(20).max(400) })
  .strict();
export const emailUnsubscribeResultSchema = z
  .object({ newsAndOffers: z.literal(false) })
  .strict();
