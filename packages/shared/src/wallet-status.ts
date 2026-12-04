import * as z from 'zod';

/**
 * Whether the signed-in buyer's wallet is on hold (Wallets and ledger part 2,
 * 2026-12-04). A separate read from the balance so installed apps that parse
 * the balance strictly keep working. The staff reason is never sent.
 */
export const walletStatusSchema = z.object({ frozen: z.boolean() }).strict();
export type WalletStatus = z.infer<typeof walletStatusSchema>;

/**
 * The wallet page notice (owner wording, 2026-12-04). Screens follow it with
 * a "Contact support" link or button.
 */
export const WALLET_ON_HOLD_NOTICE =
  'Your wallet is on hold while our team reviews it. You can still add money and collect items you’ve paid for.';
/** Next to bid, Buy Now and withdraw buttons; also followed by support. */
export const WALLET_ON_HOLD_SHORT =
  'Your wallet is on hold while our team reviews it, so you can’t bid, use Buy Now or withdraw right now.';
