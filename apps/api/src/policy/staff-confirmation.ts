import { staffPolicyRules } from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import { requestContext } from '../security/request-context';
import { settleSessionRisk } from '../session-risk/session-risk';

/**
 * Marks this sign-in as confirmed by its owner: sensitive actions open for
 * ten minutes, whatever was unusual about it is settled, and the country it
 * was confirmed from becomes one of the person's usual ones. Follows the
 * sign-in through token renewals. Returns null when it has ended.
 */
export async function confirmStaffSignIn(
  tx: Prisma.TransactionClient,
  sessionId: string,
  now: number,
) {
  const until = new Date(now + staffPolicyRules.confirmMs);
  const country = requestContext()?.country ?? null;
  const changed = await tx.$executeRaw`
    UPDATE staff_sign_ins s SET confirmed_until = ${until}, attention = '{}',
      countries = CASE
        WHEN ${country}::varchar IS NULL OR ${country}::varchar = ANY (s.countries) THEN s.countries
        ELSE array_append(s.countries, ${country}::varchar) END
    FROM auth_sessions a
    WHERE a.id = ${sessionId}::uuid AND a.revoked_at IS NULL AND s.family_id = a.family_id`;
  if (changed === 1) await settleSessionRisk(tx, sessionId, now);
  return changed === 1 ? until : null;
}
