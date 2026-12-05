import { z } from 'zod';
import { koboSchema } from './kobo-schema';

/**
 * What the buyer must do about a withdrawal (2026-12-05): finance asked for
 * ID and hasn't recorded it yet. A separate endpoint, so installed mobile
 * apps that parse the withdrawal schemas strictly are unaffected. Its own
 * small file, so the buyer banner doesn't load every withdrawal schema.
 */
export const withdrawalAttentionSchema = z
  .object({
    idRequest: z
      .object({
        reference: z.string().min(1).max(160),
        amountKobo: koboSchema,
        requestedAt: z.iso.datetime(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type WithdrawalAttention = z.infer<typeof withdrawalAttentionSchema>;
