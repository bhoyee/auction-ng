import type { Prisma } from '../generated/prisma/client';

/**
 * Tells every open staff screen to refresh quietly (buyer page real-time,
 * 2026-12-01). The staff activity worker turns it into one socket signal.
 */
export async function signalBuyerChanged(
  tx: Prisma.TransactionClient,
  buyerId: string,
  key: string,
) {
  await tx.staffActivityEvent.upsert({
    where: { sourceKey: `workspace.changed:buyer:${key}`.slice(0, 240) },
    update: {},
    create: {
      sourceKey: `workspace.changed:buyer:${key}`.slice(0, 240),
      kind: 'workspace.changed',
      entityId: buyerId,
    },
  });
}
