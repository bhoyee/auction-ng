import type { LedgerService } from '../src/ledger/ledger-service';

/**
 * Tests that make a staff session directly skip signing in. This gives it
 * the sign-in record a real one has, already confirmed, so sensitive actions
 * open (staff access policy, 2026-12-15). staff-policy.test.ts covers the
 * policy itself.
 */
export async function confirmStaffFixture(
  db: LedgerService['db'],
  userId: string,
) {
  const sessions = await db.authSession.findMany({
    where: { userId, OR: [{ staffAuthenticated: true }, { staffMfa: true }] },
    select: { familyId: true, deviceHash: true },
  });
  await db.staffSignIn.createMany({
    skipDuplicates: true,
    data: sessions.map((session) => ({
      ...session,
      userId,
      deviceLabel: 'Test browser',
      ipMasked: '102.89.x.x',
      method: 'password_totp',
      confirmedUntil: new Date(Date.now() + 24 * 60 * 60_000),
    })),
  });
}
