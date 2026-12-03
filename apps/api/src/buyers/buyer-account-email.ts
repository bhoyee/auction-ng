import { decryptPii } from '../security/pii';
import type { Prisma } from '../generated/prisma/client';
import {
  companyFooter,
  emailReplyTo,
  queueEmail,
  renderEmail,
} from '../email/email-service';

type Tx = Prisma.TransactionClient;
export const BUYER_SUSPENDED_TEMPLATE = 'buyer-suspended-v1';

function lagosDate(value: Date) {
  return new Intl.DateTimeFormat('en-NG', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(value);
}

/**
 * Tells a buyer their account was suspended (owner brief, 2026-12-01). It is
 * a service email, so it is sent even without news and offers, and it never
 * includes the staff member's reason, which stays in the audit log.
 */
export async function queueSuspensionEmail(
  tx: Tx,
  input: { userId: string; until: Date | null; key: string },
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
  const subject = 'Your account is paused';
  const message = [
    'We have paused your account while our team reviews it.',
    input.until
      ? `It is due to open again on **${lagosDate(input.until)}**, unless our review finds a reason to keep it paused.`
      : 'Our team will contact you about what happens next.',
    'While it is paused you can’t bid, use Buy Now or withdraw. The money in your wallet stays safe.',
    'You can still sign in to see your orders and pickup pass, and collect items you have already paid for.',
    'If you think this is a mistake, reply to this email and our team will help you.',
  ].join('\n\n');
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
    templateKey: BUYER_SUSPENDED_TEMPLATE,
    content: { ...rendered, ...(replyTo ? { ReplyTo: replyTo } : {}) },
    idempotencyKey: 'auction-ng/buyer-suspended/' + input.key,
  });
}
