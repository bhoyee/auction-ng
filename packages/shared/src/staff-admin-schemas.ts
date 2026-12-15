import { z } from 'zod';
import { STAFF_PERMISSIONS, type StaffPermission } from './staff-permissions';
import { emailSchema } from './auth-session-schemas';
import {
  catalogueImageSchema,
  createLotInputSchema,
} from './catalogue-schemas';
import { koboSchema } from './kobo-schema';
import { staffPasswordSchema } from './staff-auth-schemas';
export const staffPermissionSchema = z.enum(STAFF_PERMISSIONS);
const knownPermission = (p: string): p is StaffPermission =>
  (STAFF_PERMISSIONS as readonly string[]).includes(p);
/**
 * Permissions read from the API. A staff page loaded before a deploy that
 * added a permission skips the names it doesn't know instead of failing to
 * sign in (2026-12-02); the version check then offers a reload.
 */
export const knownStaffPermissionsSchema = z
  .array(z.string().max(80))
  .max(200)
  .transform((list) => list.filter(knownPermission));
export const staffAccessSchema = z
  .object({
    name: z.string(),
    roleName: z.string(),
    permissions: knownStaffPermissionsSchema,
    /**
     * When the bid engine stopped itself (2026-12-15). Sent only during such a
     * pause, so staff pages opened before a deploy keep working.
     */
    biddingPausedSince: z.iso.datetime().optional(),
  })
  .strict();
const reason = z.string().trim().min(5).max(1000);
const command = { idempotencyKey: z.uuid(), reason };
export const staffRoleSaveSchema = z
  .object({
    ...command,
    id: z.uuid().optional(),
    name: z.string().trim().min(2).max(80),
    permissions: z.array(staffPermissionSchema).max(STAFF_PERMISSIONS.length),
    expectedRevision: z.number().int().positive().optional(),
  })
  .strict();
export const staffInviteSchema = z
  .object({
    ...command,
    name: z.string().trim().min(2).max(120),
    email: emailSchema,
    roleId: z.uuid(),
    /** Hubs they work at; leave out for every hub (staff part 4). */
    locationIds: z.array(z.uuid()).max(20).optional(),
  })
  .strict();
export const staffAssignmentSchema = z
  .object({
    ...command,
    id: z.uuid(),
    roleId: z.uuid(),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
/** Edit a staff member's name (2026-11-28). */
export const staffRenameSchema = z
  .object({
    ...command,
    id: z.uuid(),
    name: z.string().trim().min(2).max(120),
    /** Invites not yet set up only; a new link goes to the new address. */
    email: emailSchema.optional(),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
/** Send a fresh setup link to an invite that hasn't been set up. */
export const staffReinviteSchema = z
  .object({
    ...command,
    id: z.uuid(),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
export const staffArchiveSchema = z
  .object({
    ...command,
    entity: z.enum(['lot', 'user', 'role']),
    id: z.uuid(),
    operation: z.enum(['archive', 'restore', 'purge']),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
export const staffBuyerActionSchema = z
  .object({
    ...command,
    id: z.uuid(),
    operation: z.enum(['suspend', 'activate', 'strike']),
    expectedUpdatedAt: z.iso.datetime(),
    // Buyer page (2026-12-01): why a strike was given, and an optional date
    // a suspension ends by itself.
    reasonCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]{1,23}$/)
      .optional(),
    until: z.iso.datetime().optional(),
  })
  .strict()
  .refine((v) => v.operation === 'strike' || v.reasonCode === undefined, {
    message: 'Only strikes take a strike reason.',
    path: ['reasonCode'],
  })
  .refine((v) => v.operation === 'suspend' || v.until === undefined, {
    message: 'Only a suspension takes an end date.',
    path: ['until'],
  });
export const staffCsvSchema = z
  .object({ ...command, rows: z.array(createLotInputSchema).min(1).max(50) })
  .strict();
export const staffEnrollmentStartSchema = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
  .strict();
export const staffEnrollmentFinishSchema = staffEnrollmentStartSchema
  .extend({
    password: staffPasswordSchema,
  })
  .strict();
export const staffEnrollmentSchema = z
  .object({
    email: emailSchema,
    name: z.string(),
  })
  .strict();
export const staffMutationResultSchema = z
  .object({
    id: z.string(),
    message: z.string(),
    invitationToken: z.string().optional(),
  })
  .strict();
export const staffRecordQuerySchema = z
  .object({
    kind: z.enum([
      'lots',
      'buyers',
      'staff',
      'roles',
      'invoices',
      'withdrawals',
      'audit',
    ]),
    view: z.enum(['active', 'archived']).default('active'),
    status: z.string().max(32).optional(),
    search: z.string().trim().max(120).optional(),
    // Lots only: filter by pickup location and bin ("none" = no bin yet).
    location: z.uuid().optional(),
    bin: z.union([z.uuid(), z.literal('none')]).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(1000).optional(),
  })
  .strict();
export const staffRowSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    reference: z.string(),
    status: z.string(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    detail: z.string(),
    amountKobo: koboSchema.optional(),
    roleId: z.string().optional(),
    permissions: knownStaffPermissionsSchema.optional(),
    revision: z.number().int().optional(),
    imageUrl: z.string().nullable().optional(),
    condition: z.string().optional(),
    // Lots only: the bin code, or null when the lot has no bin yet.
    bin: z.string().nullable().optional(),
    // Staff: their sign-in address (also where an invite goes).
    email: z.string().max(254).optional(),
    // Staff only: two-step sign-in on, and the latest sign-in time.
    twoFactor: z.boolean().optional(),
    lastSignInAt: z.iso.datetime().nullable().optional(),
    // Staff only: hub names they're limited to; empty means every hub.
    hubs: z.array(z.string().max(120)).max(20).optional(),
  })
  .strict();
export const staffRecordPageSchema = z
  .object({
    items: z.array(staffRowSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const staffDashboardSchema = z
  .object({
    serverTime: z.iso.datetime(),
    metrics: z.object({
      live: z.number().int().nonnegative(),
      scheduled: z.number().int().nonnegative(),
      drafts: z.number().int().nonnegative(),
      pickup: z.number().int().nonnegative(),
      support: z.number().int().nonnegative(),
      paidSalesKobo: koboSchema,
      refundsKobo: koboSchema,
      paidOrders: z.number().int().nonnegative(),
    }),
    sales: z
      .array(
        z.object({
          day: z.string(),
          amountKobo: koboSchema,
          count: z.number().int(),
        }),
      )
      .max(31),
    lots: z
      .array(z.object({ status: z.string(), count: z.number().int() }))
      .max(20),
  })
  .strict();
export type StaffRecordQuery = z.input<typeof staffRecordQuerySchema>;
export type StaffRow = z.infer<typeof staffRowSchema>;
export type StaffDashboard = z.infer<typeof staffDashboardSchema>;

export const staffImagesSchema = z
  .object({ items: z.array(catalogueImageSchema).max(20) })
  .strict();

export const staffIdSchema = z.uuid();
export type StaffRoleSave = z.input<typeof staffRoleSaveSchema>;
export type StaffInvite = z.input<typeof staffInviteSchema>;
export type StaffAssignment = z.input<typeof staffAssignmentSchema>;
export type StaffRename = z.input<typeof staffRenameSchema>;
export type StaffReinvite = z.input<typeof staffReinviteSchema>;
export type StaffArchive = z.input<typeof staffArchiveSchema>;
export type StaffBuyerAction = z.input<typeof staffBuyerActionSchema>;
export type StaffCsv = z.input<typeof staffCsvSchema>;
export type StaffEnrollmentFinish = z.input<typeof staffEnrollmentFinishSchema>;
