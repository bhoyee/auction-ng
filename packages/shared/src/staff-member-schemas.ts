import { z } from 'zod';
import { knownStaffPermissionsSchema } from './staff-admin-schemas';

// Staff member page and sign-in sessions (staff and roles part 3b, 2026-12-12).

const iso = z.iso.datetime();
const reason = z.string().trim().min(5).max(1000);
/** Recent actions on the member page; older ones are in the audit log. */
export const STAFF_ACTIVITY_SHOWN = 50;

export const staffSessionRowSchema = z
  .object({
    /** The sign-in (session family); token renewals keep it. */
    id: z.uuid(),
    userId: z.uuid(),
    name: z.string().max(120),
    device: z.string().max(80),
    address: z.string().max(48),
    signedInAt: iso,
    lastActiveAt: iso,
    current: z.boolean(),
  })
  .strict();
export type StaffSessionRow = z.infer<typeof staffSessionRowSchema>;

export const staffSessionPageSchema = z
  .object({
    items: z.array(staffSessionRowSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const staffSessionQuerySchema = z
  .object({
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict();

export const staffHubSchema = z
  .object({
    id: z.uuid(),
    name: z.string().max(120),
    code: z.string().max(32),
    closed: z.boolean(),
  })
  .strict();
export type StaffHub = z.infer<typeof staffHubSchema>;

export const staffMemberSchema = z
  .object({
    id: z.uuid(),
    name: z.string().max(120),
    email: z.string().max(254),
    status: z.enum(['active', 'invited', 'deactivated', 'suspended']),
    role: z.object({ id: z.uuid(), name: z.string().max(80) }).nullable(),
    /** Built-in account type (admin, manager, support or a custom role's base). */
    accountRole: z.string().max(24),
    permissions: knownStaffPermissionsSchema,
    joinedAt: iso,
    updatedAt: iso,
    invitedBy: z.string().max(120).nullable(),
    twoFactor: z.boolean(),
    passwordChangedAt: iso.nullable(),
    lockedUntil: iso.nullable(),
    failedSignIns30d: z.number().int().nonnegative(),
    lastSignIn: z
      .object({ at: iso, device: z.string(), address: z.string() })
      .nullable(),
    sessions: z.array(staffSessionRowSchema).max(50),
    activity: z
      .array(z.object({ id: z.uuid(), action: z.string().max(80), at: iso }))
      .max(STAFF_ACTIVITY_SHOWN),
    /** Work that goes back to the queue if this person is deactivated. */
    handback: z
      .object({
        supportChats: z.number().int().nonnegative(),
        storageJobs: z.number().int().nonnegative(),
      })
      .strict(),
    /** False when the viewer may look but not change this account. */
    canManage: z.boolean(),
    /** Hubs they're limited to; empty means every hub (staff part 4). */
    hubs: z.array(staffHubSchema).max(20),
  })
  .strict();
export type StaffMember = z.infer<typeof staffMemberSchema>;

/** Replace someone's hubs; an empty list means every hub. Signs them out. */
export const staffMemberHubsSchema = z
  .object({
    idempotencyKey: z.uuid(),
    reason,
    id: z.uuid(),
    locationIds: z
      .array(z.uuid())
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'Each hub can only be picked once.',
      }),
  })
  .strict();
export type StaffMemberHubs = z.input<typeof staffMemberHubsSchema>;

/** Hubs the viewer may give, and whether they may leave the list empty. */
export const staffHubOptionsSchema = z
  .object({
    items: z.array(staffHubSchema).max(50),
    canGiveAllHubs: z.boolean(),
  })
  .strict();
export type StaffHubOptions = z.infer<typeof staffHubOptionsSchema>;

export const staffMemberActionSchema = z
  .object({
    idempotencyKey: z.uuid(),
    reason,
    id: z.uuid(),
    action: z.enum(['sign-out', 'unlock', 'password-reset']),
    /** Sign out one sign-in; leave out to sign out everywhere. */
    sessionId: z.uuid().optional(),
  })
  .strict()
  .refine((v) => v.action === 'sign-out' || v.sessionId === undefined, {
    message: 'Only sign-out takes a session.',
  });
export type StaffMemberAction = z.input<typeof staffMemberActionSchema>;

/** Plain words for the member page's recent activity. */
const ACTIVITY: Record<string, string> = {
  'staff.signed_in': 'Signed in',
  'staff.sign_in_failed': 'Wrong password or code',
  'staff.locked': 'Locked after wrong attempts',
  'staff.password_changed': 'Changed password',
  'staff.password_reset': 'Reset password by email',
  'staff.password_reset_requested': 'Asked for a password reset',
  'security.recovery_code_used': 'Used a recovery code',
};
export function staffActivityLabel(action: string) {
  const known = ACTIVITY[action];
  if (known) return known;
  const words = action
    .replace(/^staff\./, '')
    .replace(/[._]+/g, ' ')
    .trim();
  return words ? words[0]?.toUpperCase() + words.slice(1) : 'Activity';
}
