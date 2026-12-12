import { randomBytes } from 'node:crypto';
import { staffSignInRules } from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import { hashPii } from '../security/pii';
import { queueStaffSecurityEmail } from './staff-security-email';

/**
 * Issues a single-use reset link and queues its email. Earlier unused links
 * for the same person stop working, so only the newest email is live.
 */
export async function createStaffReset(
  tx: Prisma.TransactionClient,
  user: { id: string; name: string; emailCiphertext: Uint8Array | null },
  requestedBy: { id: string; name: string } | null,
  now = Date.now(),
) {
  await tx.staffPasswordReset.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date(now) },
  });
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now + staffSignInRules.resetLinkMs);
  const reset = await tx.staffPasswordReset.create({
    data: {
      userId: user.id,
      tokenHash: hashPii(token, 'staff-password-reset'),
      requestedById: requestedBy?.id ?? null,
      expiresAt,
    },
  });
  await queueStaffSecurityEmail(
    tx,
    user,
    {
      kind: 'password-reset',
      name: user.name,
      token,
      expiresAt: expiresAt.toISOString(),
      requestedBy: requestedBy?.name ?? null,
    },
    `staff-reset:${reset.id}`,
  );
  return reset.id;
}
