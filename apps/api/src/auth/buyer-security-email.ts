import { z } from 'zod';
import { signInLockLength } from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import { encryptPii } from '../security/pii';
import { lagos, securityLayout } from './staff-security-email';
import { buyerSiteOrigin } from './welcome-queue';

// Tells a buyer their account was locked after 5 wrong passwords (2026-12-16).
export const BUYER_SECURITY_TEMPLATE = 'buyer-security-v1';

export const buyerLockedMailSchema = z
  .object({
    kind: z.literal('locked'),
    name: z.string().trim().min(1).max(120),
    until: z.iso.datetime(),
    lockMs: z.number().int().positive(),
  })
  .strict();

export function buyerSecurityEmail(input: unknown) {
  const mail = buyerLockedMailSchema.parse(input);
  return {
    Subject: `Sign-in to your GiddyDeal account is locked for ${signInLockLength(mail.lockMs)}`,
    ...securityLayout({
      staff: false,
      heading: 'Sign-in to your account is locked',
      first: mail.name.split(/\s+/)[0] ?? mail.name,
      paragraphs: [
        'Someone entered the wrong password for your GiddyDeal account 5 times in a row, so we locked new sign-ins.',
        `You can sign in again after ${lagos(mail.until)}. To sign in sooner, reset your password.`,
        'Phones and computers that are already signed in stay signed in, and your bids and wallet are not affected.',
      ],
      action: {
        label: 'Reset your password',
        href: new URL('/forgot-password', buyerSiteOrigin()).href,
      },
      note: 'If this wasn’t you, they did not get in. Choose a password you don’t use anywhere else.',
    }),
  };
}

/** Queued in the same transaction as the lock. */
export async function queueBuyerLockedEmail(
  tx: Prisma.TransactionClient,
  user: { id: string; name: string; emailCiphertext: Uint8Array | null },
  lock: { until: Date; lockMs: number; reference: string },
) {
  if (!user.emailCiphertext) return;
  await tx.notification.create({
    data: {
      userId: user.id,
      channel: 'email',
      template: BUYER_SECURITY_TEMPLATE,
      reference: lock.reference,
      payloadCiphertext: encryptPii(
        JSON.stringify({
          emailCiphertext: Buffer.from(user.emailCiphertext).toString('base64'),
          message: buyerLockedMailSchema.parse({
            kind: 'locked',
            name: user.name,
            until: lock.until.toISOString(),
            lockMs: lock.lockMs,
          }),
        }),
        'notification',
      ),
    },
  });
}
