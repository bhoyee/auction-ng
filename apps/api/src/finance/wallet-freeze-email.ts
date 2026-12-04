import { formatNaira, fromLedgerKobo } from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import {
  companyFooter,
  emailReplyTo,
  queueEmail,
  renderEmail,
} from '../email/email-service';
import { decryptPii } from '../security/pii';

type Tx = Prisma.TransactionClient;
export const WALLET_FROZEN_TEMPLATE = 'wallet-frozen-v1';
export const WALLET_UNFROZEN_TEMPLATE = 'wallet-unfrozen-v1';

/**
 * Tells a buyer their wallet was put on hold or opened again (Wallets and
 * ledger part 2, 2026-12-04). A service email, sent even without news and
 * offers. It never includes the staff reason, which stays in the audit log.
 */
export async function queueWalletFreezeEmail(
  tx: Tx,
  input: {
    userId: string;
    frozen: boolean;
    key: string;
    stoppedWithdrawals?: { count: number; returnedKobo: bigint };
  },
) {
  const user = await tx.user.findUnique({
    where: { id: input.userId },
    select: { name: true, emailCiphertext: true, role: true },
  });
  if (!user || user.role !== 'buyer' || !user.emailCiphertext) return;
  let to: string;
  try {
    to = decryptPii(Buffer.from(user.emailCiphertext), 'email');
  } catch {
    return;
  }
  const stopped = input.stoppedWithdrawals;
  const subject = input.frozen
    ? 'Your wallet is on hold'
    : 'Your wallet is open again';
  const message = (
    input.frozen
      ? [
          'We have put your GiddyDeal wallet on hold while our team reviews it.',
          'While it is on hold you can’t place new bids, use Buy Now or withdraw. The money in your wallet stays safe, and you can still add money.',
          stopped && stopped.count > 0
            ? `We also stopped your withdrawal request${stopped.count === 1 ? '' : 's'}, and **${formatNaira(fromLedgerKobo(stopped.returnedKobo))}** is back in your wallet.`
            : null,
          'Bids you are already winning still complete when their auctions end, and you can collect items you have already paid for.',
          'If you think this is a mistake, reply to this email and our team will help you.',
        ]
      : [
          'Your GiddyDeal wallet is open again. You can bid, use Buy Now and withdraw as usual.',
          'Thank you for your patience while our team reviewed it.',
        ]
  )
    .filter((line): line is string => line !== null)
    .join('\n\n');
  const rendered = renderEmail({
    kind: 'service',
    subject,
    firstName: user.name.trim().split(/\s+/)[0],
    message,
    companyAddress: await companyFooter(tx),
  });
  const replyTo = emailReplyTo();
  await queueEmail(tx, {
    userId: input.userId,
    to,
    kind: 'service',
    templateKey: input.frozen
      ? WALLET_FROZEN_TEMPLATE
      : WALLET_UNFROZEN_TEMPLATE,
    content: { ...rendered, ...(replyTo ? { ReplyTo: replyTo } : {}) },
    idempotencyKey:
      'giddydeal/wallet-' +
      (input.frozen ? 'frozen/' : 'unfrozen/') +
      input.key,
  });
}
