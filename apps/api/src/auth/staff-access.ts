import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { staffPermissionsFor, type StaffPermission } from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';

/**
 * Hub limits (staff and roles part 4, 2026-12-12): `null` means every hub.
 * Admins and staff with no hub set are unlimited; anyone with at least one
 * hub (closed or deleted ones included, so a removed hub never widens access)
 * sees only lots, batches, bins and pickups at those hubs.
 */
export type StaffHubs = readonly string[] | null;

export async function staffAccess(
  db: Pick<Prisma.TransactionClient, 'user'>,
  id: string,
) {
  const user = await db.user.findUnique({
    where: { id },
    include: {
      staffMembership: { include: { role: true } },
      locationAssignments: { select: { locationId: true } },
    },
  });
  if (!user || user.status !== 'active' || user.archivedAt)
    throw new ForbiddenException('Your staff access is unavailable.');
  const assigned = user.staffMembership?.role;
  const permissions = staffPermissionsFor(
    user.role,
    assigned ? (assigned.archivedAt ? [] : assigned.permissions) : undefined,
  );
  const hubs: StaffHubs =
    user.role === 'admin' || user.locationAssignments.length === 0
      ? null
      : user.locationAssignments.map((a) => a.locationId).sort();
  return { user, permissions, roleName: assigned?.name ?? user.role, hubs };
}

// The hub limit of whoever opened a transaction. Every staff entry point
// checks the actor's permission first, which records it here; record lookups read it and
// fail closed if no access check ran in that transaction.
const txHubs = new WeakMap<object, StaffHubs>();
export function rememberHubs(tx: object, hubs: StaffHubs) {
  txHubs.set(tx, hubs);
}
export function hubsOf(tx: object): StaffHubs {
  if (!txHubs.has(tx))
    throw new Error('Staff hub scope used before the access check.');
  return txHubs.get(tx) ?? null;
}
export async function requireStaffPermission(
  db: Pick<Prisma.TransactionClient, 'user' | '$executeRaw'>,
  id: string,
  permission: StaffPermission,
) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock_shared(715,1)`;
  const access = await staffAccess(db, id);
  if (!access.permissions.includes(permission))
    throw new ForbiddenException(
      'Your account does not have permission for this action.',
    );
  rememberHubs(db, access.hubs);
  return access;
}

/** Prisma filter for a model with `locationId`. */
export function hubWhere(hubs: StaffHubs) {
  return hubs ? { locationId: { in: [...hubs] } } : {};
}
/** Raw SQL condition on a location column; TRUE when unlimited. */
export function hubSql(hubs: StaffHubs, column: Prisma.Sql) {
  return hubs
    ? hubs.length
      ? Prisma.sql`${column} IN (${Prisma.join(hubs.map((h) => Prisma.sql`${h}::uuid`))})`
      : Prisma.sql`FALSE`
    : Prisma.sql`TRUE`;
}
export function inHub(hubs: StaffHubs, locationId: string | null | undefined) {
  return !hubs || (!!locationId && hubs.includes(locationId));
}
/** Records at another hub answer "not found" so they aren't revealed. */
export function assertHub(
  hubs: StaffHubs,
  locationId: string | null | undefined,
  message = 'Not found.',
) {
  if (!inHub(hubs, locationId)) throw new NotFoundException(message);
}
/** Creating or moving something needs the target hub in scope. */
export function assertTargetHub(hubs: StaffHubs, locationId: string) {
  if (!inHub(hubs, locationId))
    throw new ForbiddenException(
      'You can only use the hubs you’re assigned to.',
    );
}
/** Hub-wide setup (create, close, delete a hub, assign staff) needs all hubs. */
export function assertAllHubs(hubs: StaffHubs) {
  if (hubs)
    throw new ForbiddenException(
      'Only staff who work across all hubs can do this.',
    );
}
