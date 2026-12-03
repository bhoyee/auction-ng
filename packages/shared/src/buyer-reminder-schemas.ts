import { z } from 'zod';

/** A buyer's reminder settings (2026-11-28). */
export const buyerRemindersSchema = z
  .object({ endingSoon: z.boolean() })
  .strict();
export type BuyerReminders = z.infer<typeof buyerRemindersSchema>;
