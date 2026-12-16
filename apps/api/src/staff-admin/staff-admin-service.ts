import { holdQueuedWithdrawals } from '../risk/risk-engine';
import { queueSuspensionEmail } from '../buyers/buyer-account-email';
import { signalBuyerChanged } from '../buyers/buyer-signal';
import type { CatalogueService } from '../catalogue/catalogue-service';
import { buildOverviewDemo, overviewDemoAllowed } from './overview-demo';
import { readAggregateOverview } from './overview-aggregates';
import {
  overviewResponseSchema,
  overviewWidgetPermissions,
  type OverviewQuery,
  type OverviewWidget,
} from '@auction-ng/shared';
import {
  staffCsvSchema,
  emailSchema,
  holdsRootPermission,
} from '@auction-ng/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  staffRoleSaveSchema,
  staffInviteSchema,
  staffAssignmentSchema,
  staffRenameSchema,
  staffReinviteSchema,
  staffArchiveSchema,
  staffBuyerActionSchema,
  MAX_SUSPENSION_DAYS,
  staffRecordQuerySchema,
  staffRecordPageSchema,
  staffDashboardSchema,
  staffAccessSchema,
  staffEnrollmentStartSchema,
  staffEnrollmentFinishSchema,
  staffMutationResultSchema,
  staffPermissionsFor,
  awaitingPickupStatuses,
  fromLedgerKobo,
  type StaffPermission,
  type StaffRow,
  staffRoles,
  staffSessionRules,
  staffSignInRules,
} from '@auction-ng/shared';
import {
  staffMemberSchema,
  staffMemberActionSchema,
  staffMemberHubsSchema,
  STAFF_ACTIVITY_SHOWN,
  staffHubOptionsSchema,
  staffSessionPageSchema,
  staffSessionQuerySchema,
} from '@auction-ng/shared';
import { createStaffReset } from '../auth/staff-password-reset';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity, AuthService } from '../auth/auth-service';
import type { LedgerService } from '../ledger/ledger-service';
import {
  hubsOf,
  requireStaffPermission,
  staffAccess,
} from '../auth/staff-access';
import { encryptPii, decryptPii, hashPii } from '../security/pii';
import { newTotpSecret, hashStaffPassword } from '../auth/staff-crypto';
import { STAFF_INVITE_TEMPLATE } from './staff-invite-email';
/** Support chats still being worked on; solved and closed ones keep their owner. */
const ACTIVE_SUPPORT = ['waiting', 'open', 'waiting_buyer', 'snoozed'];
type Tx = Prisma.TransactionClient;
type Fence = {
  fenceEligibility: (tx: Tx, id: string) => Promise<unknown>;
  systemPausedSince?: () => Date | null;
};
const encode = (value: unknown) => encryptPii(JSON.stringify(value), 'audit');
const decode = (value: Uint8Array) =>
  JSON.parse(decryptPii(Buffer.from(value), 'audit')) as unknown;
const money = (v: bigint | null | undefined) => fromLedgerKobo(v ?? 0n);
const base = (r: { id: string; createdAt: Date; updatedAt?: Date }) => ({
  id: r.id,
  createdAt: r.createdAt.toISOString(),
  updatedAt: (r.updatedAt ?? r.createdAt).toISOString(),
});
export class StaffAdminService {
  async overviewWidget(
    who: AuthIdentity,
    widget: OverviewWidget,
    query: OverviewQuery,
  ) {
    return this.ledger.db.$transaction(
      async (tx) => {
        await this.actor(tx, who, 'dashboard.view');
        const permission: StaffPermission = overviewWidgetPermissions[widget];
        const access = await this.actor(tx, who, permission);
        const updatedAt = new Date().toISOString();
        if (overviewDemoAllowed(process.env)) {
          const data = buildOverviewDemo(widget, query);
          if (widget === 'attention')
            data.rows = data.rows.filter((row) => {
              const required: Record<string, StaffPermission> = {
                pickup: 'pickup.manage',
                inventory: 'inventory.read',
                finance: 'finance.read',
                support: 'support.manage',
                buyers: 'buyers.read',
              };
              return (
                row.destination &&
                access.permissions.includes(
                  required[row.destination] ?? 'dashboard.view',
                )
              );
            });
          return overviewResponseSchema.parse({
            widget,
            mode: 'demo',
            updatedAt,
            data,
          });
        }
        const result = await readAggregateOverview(tx, widget, query);
        if (widget === 'attention' && result.data) {
          const required: Record<string, StaffPermission> = {
            pickup: 'pickup.manage',
            inventory: 'inventory.read',
            finance: 'finance.read',
            support: 'support.manage',
            buyers: 'buyers.read',
          };
          result.data.rows = result.data.rows.filter(
            (row) =>
              row.destination &&
              access.permissions.includes(
                required[row.destination] ?? 'dashboard.view',
              ),
          );
        }
        return result;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  constructor(
    readonly ledger: LedgerService,
    readonly auth: AuthService,
    readonly bids: Fence,
    readonly catalogue?: CatalogueService,
  ) {}
  async actor(tx: Tx, who: AuthIdentity, permission: StaffPermission) {
    const access = await requireStaffPermission(tx, who.user.id, permission);
    const session = await tx.authSession.findFirst({
      where: {
        id: who.sessionId,
        userId: who.user.id,
        OR: [{ staffAuthenticated: true }, { staffMfa: true }],
        revokedAt: null,
        authenticatorVersion: access.user.authenticatorVersion,
        accessExpiresAt: { gt: new Date() },
        expiresAt: { gt: new Date() },
      },
    });
    // Staff credentials establish staff access; enrolled accounts additionally need MFA proof.
    const credential = await tx.staffCredential.findUnique({
      where: { userId: who.user.id },
      select: { userId: true },
    });
    if (
      !session ||
      !credential ||
      (access.user.authenticatorEnabled && !session.staffMfa)
    )
      throw new UnauthorizedException('A verified staff session is required.');
    return access;
  }
  async images(who: AuthIdentity, id: string) {
    return this.ledger.db.$transaction(async (tx) => {
      await this.actor(tx, who, 'inventory.read');
      return {
        items: await tx.lotImage.findMany({
          where: { lotId: id },
          orderBy: { sortOrder: 'asc' },
          take: 20,
          select: {
            id: true,
            url: true,
            thumbnailUrl: true,
            sortOrder: true,
            width: true,
            height: true,
            thumbnailBytes: true,
          },
        }),
      };
    });
  }
  async me(who: AuthIdentity) {
    return this.ledger.db.$transaction(async (tx) => {
      const a = await staffAccess(tx, who.user.id);
      if (!a.permissions.length) throw new ForbiddenException();
      const pausedSince = this.bids.systemPausedSince?.();
      return staffAccessSchema.parse({
        name: a.user.name,
        roleName: a.roleName,
        permissions: a.permissions,
        ...(pausedSince
          ? { biddingPausedSince: pausedSince.toISOString() }
          : {}),
      });
    });
  }
  // Server operator command only. There is deliberately no HTTP endpoint or UI toggle.
  async setDirectoryVisibility(who: AuthIdentity, input: unknown) {
    const value = z
      .object({
        email: emailSchema,
        hidden: z.boolean(),
        reason: z.string().trim().min(5).max(300),
      })
      .strict()
      .parse(input);
    return this.ledger.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(715,1)`;
      const operator = await this.actor(tx, who, 'staff.manage');
      if (operator.user.role !== 'admin')
        throw new ForbiddenException('Administrator access is required.');
      const target = await tx.user.findUnique({
        where: { emailHash: hashPii(value.email, 'email') },
        include: { staffCredential: { select: { userId: true } } },
      });
      if (!target || target.role !== 'admin' || !target.staffCredential)
        throw new NotFoundException(
          'An existing administrator with staff credentials is required.',
        );
      if (target.hiddenFromStaffDirectory === value.hidden)
        return { id: target.id, changed: false };
      await tx.user.update({
        where: { id: target.id },
        data: { hiddenFromStaffDirectory: value.hidden },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'staff.directory_visibility_changed',
          entityType: 'user',
          entityId: target.id,
          beforeCiphertext: encode({
            hiddenFromStaffDirectory: target.hiddenFromStaffDirectory,
          }),
          afterCiphertext: encode({
            hiddenFromStaffDirectory: value.hidden,
            reason: value.reason,
            method: 'authenticated_server_operator',
          }),
        },
      });
      return { id: target.id, changed: true };
    });
  }
  async mutation(
    who: AuthIdentity,
    value: { idempotencyKey: string; reason: string; id?: string },
    permission: StaffPermission,
    action: string,
    work: (
      tx: Tx,
    ) => Promise<{ id: string; message: string; invitationToken?: string }>,
    customSnapshot?: (tx: Tx, id: string) => Promise<unknown>,
  ) {
    return this.ledger.db.$transaction(
      async (tx) => {
        // Serialize staff administration; role/account writes cannot race their own checks.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(715,1)`;
        await this.actor(tx, who, permission);
        const hash = createHash('sha256')
          .update(JSON.stringify([action, value]))
          .digest('hex');
        const prior = await tx.staffAction.findUnique({
          where: { id: value.idempotencyKey },
        });
        if (prior) {
          if (prior.actorId !== who.user.id || prior.hash !== hash)
            throw new ConflictException(
              'This request key belongs to another action.',
            );
          return staffMutationResultSchema.parse(
            decode(prior.resultCiphertext),
          );
        }
        const snapshot = async (id?: string): Promise<unknown> => {
          if (!id) return null;
          if (customSnapshot) return customSnapshot(tx, id);
          if (
            action === 'role_saved' ||
            ('entity' in value && value.entity === 'role')
          )
            return tx.staffRole.findUnique({
              where: { id },
              select: {
                id: true,
                name: true,
                permissions: true,
                revision: true,
                archivedAt: true,
              },
            });
          if (
            ['staff_invited', 'role_assigned'].includes(action) ||
            action.startsWith('buyer_')
          )
            return tx.user.findUnique({
              where: { id },
              select: {
                id: true,
                role: true,
                status: true,
                archivedAt: true,
                staffMembership: { select: { roleId: true } },
              },
            });
          if ('entity' in value && value.entity === 'lot')
            return tx.lot.findUnique({
              where: { id },
              select: { id: true, status: true, archivedAt: true },
            });
          if ('entity' in value && value.entity === 'user')
            return tx.user.findUnique({
              where: { id },
              select: { id: true, role: true, status: true, archivedAt: true },
            });
          return null;
        };
        const targetId =
          'id' in value && typeof value.id === 'string'
            ? value.id
            : 'invoiceId' in value && typeof value.invoiceId === 'string'
              ? value.invoiceId
              : undefined;
        const before = await snapshot(targetId);
        const result = staffMutationResultSchema.parse(await work(tx));
        const after = await snapshot(result.id);
        await tx.auditLog.create({
          data: {
            actorId: who.user.id,
            action: 'staff.' + action,
            entityType: action.startsWith('category_')
              ? 'category'
              : action.startsWith('location_')
                ? 'pickup-centre'
                : 'staff-operation',
            entityId: result.id,
            beforeCiphertext: encode(before),
            afterCiphertext: encode({
              input: { ...value, idempotencyKey: undefined },
              record: after,
            }),
          },
        });
        await tx.staffAction.create({
          data: {
            id: value.idempotencyKey,
            actorId: who.user.id,
            hash,
            resultCiphertext: encode(result),
          },
        });
        return result;
      },
      { timeout: 30000 },
    );
  }
  /**
   * Owner decision 2026-12-11: "Manage staff and roles" and "Delete for
   * good" start with admins only. An admin may give them to another role;
   * only an admin grants, changes or removes them, assigns a role holding
   * them, or acts on an admin account, so nobody can raise themselves to
   * admin through a delegated permission.
   */
  private async requireAdmin(tx: Tx, who: AuthIdentity, message: string) {
    const { user } = await staffAccess(tx, who.user.id);
    if (user.role !== 'admin') throw new ForbiddenException(message);
  }
  /** A non-admin with staff.manage can't change their own role or account. */
  private async guardTarget(
    tx: Tx,
    who: AuthIdentity,
    target: { id: string; role: string },
  ) {
    const { user } = await staffAccess(tx, who.user.id);
    if (user.role === 'admin') return;
    if (target.role === 'admin')
      throw new ForbiddenException(
        'Only an admin can change an admin account.',
      );
    if (target.id === who.user.id)
      throw new ForbiddenException('Ask an admin to change your own account.');
    const held = await tx.staffMembership.findUnique({
      where: { userId: target.id },
      include: { role: { select: { permissions: true } } },
    });
    if (held && holdsRootPermission(held.role.permissions))
      throw new ForbiddenException(
        'Only an admin can change someone who manages staff or deletes records for good.',
      );
  }
  async saveRole(who: AuthIdentity, input: unknown) {
    const v = staffRoleSaveSchema.parse(input);
    return this.mutation(who, v, 'staff.manage', 'role_saved', async (tx) => {
      const old = v.id
        ? await tx.staffRole.findUnique({ where: { id: v.id } })
        : null;
      if (
        holdsRootPermission(v.permissions) ||
        (old && holdsRootPermission(old.permissions))
      )
        await this.requireAdmin(
          tx,
          who,
          'Only an admin can give or change “Manage staff and roles” and “Delete for good”.',
        );
      const key = v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (!key || (['admin', 'manager', 'support'].includes(key) && !v.id))
        throw new ConflictException('Use another role name.');
      if (v.id) {
        if (!old) throw new NotFoundException();
        if (
          old.key === 'admin' ||
          old.archivedAt ||
          old.revision !== v.expectedRevision
        )
          throw new ConflictException('Reload this role before editing.');
        await tx.staffRole.update({
          where: { id: v.id },
          data: {
            name: v.name,
            permissions: [...new Set(v.permissions)],
            revision: { increment: 1 },
            ...(old.builtIn ? {} : { key }),
          },
        });
        return { id: v.id, message: 'Role permissions updated.' };
      }
      const role = await tx.staffRole.create({
        data: {
          name: v.name,
          key,
          permissions: [...new Set(v.permissions)],
          createdById: who.user.id,
        },
      });
      return { id: role.id, message: 'Role created.' };
    });
  }
  /**
   * A new one-time setup link: earlier unused links stop working, and the
   * link is emailed (encrypted in the queue, removed once sent).
   */
  private async issueInvitation(
    tx: Tx,
    who: AuthIdentity,
    to: { userId: string; name: string; email: string; role: string },
  ) {
    await tx.staffInvitation.updateMany({
      where: { userId: to.userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    const token = randomBytes(32).toString('base64url');
    const invitation = await tx.staffInvitation.create({
      data: {
        userId: to.userId,
        tokenHash: hashPii(token, 'staff-invite'),
        secretCiphertext: encryptPii(newTotpSecret(), 'staff-invite'),
        expiresAt: new Date(Date.now() + 86400000),
      },
    });
    await tx.notification.create({
      data: {
        userId: to.userId,
        channel: 'email',
        template: STAFF_INVITE_TEMPLATE,
        reference: `staff-invite:${invitation.id}`,
        payloadCiphertext: encryptPii(
          JSON.stringify({
            emailCiphertext: encryptPii(to.email, 'email').toString('base64'),
            message: {
              name: to.name,
              role: to.role,
              invitedBy: who.user.name,
              token,
              expiresAt: invitation.expiresAt.toISOString(),
            },
          }),
          'notification',
        ),
      },
    });
    return token;
  }
  /** The invited staff account behind a row, checked as unchanged. */
  private async pendingInvite(tx: Tx, id: string, expectedUpdatedAt: string) {
    const target = await tx.user.findUnique({
      where: { id },
      include: {
        staffCredential: { select: { userId: true } },
        staffMembership: { include: { role: true } },
      },
    });
    if (
      !target ||
      target.role === 'buyer' ||
      target.role === 'supplier' ||
      target.archivedAt ||
      !target.staffMembership
    )
      throw new ConflictException('Select an active staff account.');
    if (target.updatedAt.toISOString() !== expectedUpdatedAt)
      throw new ConflictException('Reload the staff account.');
    return target;
  }
  async reinvite(who: AuthIdentity, input: unknown) {
    const v = staffReinviteSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'staff_reinvited',
      async (tx) => {
        const target = await this.pendingInvite(tx, v.id, v.expectedUpdatedAt);
        if (target.staffCredential || !target.emailCiphertext)
          throw new ConflictException({
            code: 'FIELD_ERROR',
            field: 'form',
            message:
              'This person has already set up their account. Ask them to sign in instead.',
          });
        const email = decryptPii(Buffer.from(target.emailCiphertext), 'email');
        const token = await this.issueInvitation(tx, who, {
          userId: target.id,
          name: target.name,
          email,
          role: target.staffMembership?.role.name ?? 'staff',
        });
        // Touch the row so other open screens reload it.
        await tx.user.update({
          where: { id: target.id },
          data: { updatedAt: new Date() },
        });
        return {
          id: target.id,
          message: `New setup link created and emailed to ${email}. Older links no longer work.`,
          invitationToken: token,
        };
      },
    );
  }
  async invite(who: AuthIdentity, input: unknown) {
    const v = staffInviteSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'staff_invited',
      async (tx) => {
        const role = await tx.staffRole.findUnique({ where: { id: v.roleId } });
        if (!role || role.archivedAt)
          throw new ConflictException('Choose an active role.');
        if (role.key === 'admin' || holdsRootPermission(role.permissions))
          await this.requireAdmin(
            tx,
            who,
            'Only an admin can invite someone to this role.',
          );
        const existing = await tx.user.findUnique({
          where: { emailHash: hashPii(v.email, 'email') },
          include: { staffCredential: true, staffMembership: true },
        });
        // Shown to the admin as plain-language reasons.
        const refuse = (message: string) =>
          new ConflictException({
            code: 'FIELD_ERROR',
            field: 'form',
            message,
          });
        if (existing && (existing.staffCredential || !existing.staffMembership))
          throw refuse(
            existing.role === 'buyer' || existing.role === 'supplier'
              ? 'This email belongs to a customer account. Use a different email for staff access.'
              : 'This email already belongs to a staff account that has been set up. Restore or change that account instead of inviting it again.',
          );
        const staffRole =
          role.key === 'admin'
            ? 'admin'
            : role.key === 'support'
              ? 'support'
              : 'manager';
        const user =
          existing ??
          (await tx.user.create({
            data: {
              name: v.name,
              emailHash: hashPii(v.email, 'email'),
              emailCiphertext: encryptPii(v.email, 'email'),
              role: staffRole,
              status: 'suspended',
              staffMembership: { create: { roleId: role.id } },
            },
          }));
        if (existing) {
          // Never set up (pending or archived): invite again with the name
          // and role now chosen, and a fresh link replacing the old one.
          await this.bids.fenceEligibility(tx, user.id);
          await tx.user.update({
            where: { id: user.id },
            data: {
              name: v.name,
              role: staffRole,
              status: 'suspended',
              archivedAt: null,
            },
          });
          await tx.staffMembership.update({
            where: { userId: user.id },
            data: { roleId: role.id },
          });
          await tx.staffInvitation.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: new Date() },
          });
        }
        if (role.key === 'admin' && v.locationIds?.length)
          throw refuse('Admins always work across all hubs.');
        if (role.key !== 'admin')
          await this.setHubs(tx, user.id, v.locationIds ?? []);
        const token = await this.issueInvitation(tx, who, {
          userId: user.id,
          name: v.name,
          email: v.email,
          role: role.name,
        });
        return {
          id: user.id,
          message: `Invitation created. We’re emailing the setup link to ${v.email}.`,
          invitationToken: token,
        };
      },
    );
  }
  async enrollStart(input: unknown) {
    const v = staffEnrollmentStartSchema.parse(input);
    const r = await this.ledger.db.staffInvitation.findUnique({
      where: { tokenHash: hashPii(v.token, 'staff-invite') },
      include: { user: true },
    });
    if (
      !r ||
      r.usedAt ||
      r.expiresAt <= new Date() ||
      r.attempts >= 5 ||
      !r.user.emailCiphertext
    )
      throw new BadRequestException(
        'This invitation is unavailable. Ask an administrator for a new invitation.',
      );
    const email = decryptPii(Buffer.from(r.user.emailCiphertext), 'email');
    return {
      email,
      name: r.user.name,
    };
  }
  async enrollFinish(input: unknown) {
    const v = staffEnrollmentFinishSchema.parse(input);
    const passwordHash = await hashStaffPassword(v.password);
    const result = await this.ledger.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(715,1)`;
      const row = await tx.staffInvitation.findUnique({
        where: { tokenHash: hashPii(v.token, 'staff-invite') },
        include: { user: true },
      });
      if (
        !row ||
        row.usedAt ||
        row.expiresAt <= new Date() ||
        row.attempts >= 5 ||
        row.user.archivedAt
      )
        throw new BadRequestException('This invitation is unavailable.');
      const member = await tx.staffMembership.findUniqueOrThrow({
        where: { userId: row.userId },
        include: { role: true },
      });
      if (member.role.archivedAt) throw new ForbiddenException();
      await this.bids.fenceEligibility(tx, row.userId);
      await tx.staffCredential.create({
        data: {
          userId: row.userId,
          passwordHash,
          passwordChangedAt: new Date(),
        },
      });
      await tx.user.update({
        where: { id: row.userId },
        data: {
          status: 'active',
          authenticatorEnabled: false,
          emailVerifiedAt: new Date(),
        },
      });
      await tx.staffInvitation.update({
        where: { id: row.id },
        data: { usedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          actorId: row.userId,
          action: 'staff.enrollment_completed',
          entityType: 'user',
          entityId: row.userId,
          afterCiphertext: encode({ mfa: false }),
        },
      });
      return true;
    });
    if (!result) throw new BadRequestException('Setup could not be confirmed.');
    return {
      id: 'enrolled',
      message: 'Staff account created. Sign in with your password.',
    };
  }
  async rename(who: AuthIdentity, input: unknown) {
    const v = staffRenameSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'staff_renamed',
      async (tx) => {
        const target = await tx.user.findUnique({ where: { id: v.id } });
        if (
          !target ||
          target.role === 'buyer' ||
          target.role === 'supplier' ||
          target.archivedAt
        )
          throw new ConflictException('Select an active staff account.');
        if (target.updatedAt.toISOString() !== v.expectedUpdatedAt)
          throw new ConflictException('Reload the staff account.');
        await this.guardTarget(tx, who, target);
        const current = target.emailCiphertext
          ? decryptPii(Buffer.from(target.emailCiphertext), 'email')
          : null;
        const newEmail =
          v.email && v.email !== current?.toLowerCase() ? v.email : undefined;
        if (!newEmail) {
          await tx.user.update({
            where: { id: target.id },
            data: { name: v.name },
          });
          return { id: target.id, message: 'Details updated.' };
        }
        const refuse = (message: string) =>
          new ConflictException({
            code: 'FIELD_ERROR',
            field: 'form',
            message,
          });
        // A set-up account's email is its sign-in identity: not changed here.
        const pending = await this.pendingInvite(tx, v.id, v.expectedUpdatedAt);
        if (pending.staffCredential)
          throw refuse(
            'This person has already set up their account, so their sign-in email can’t be changed here.',
          );
        if (
          await tx.user.findFirst({
            where: {
              emailHash: hashPii(newEmail, 'email'),
              id: { not: target.id },
            },
            select: { id: true },
          })
        )
          throw refuse('That email already belongs to another account.');
        await tx.user.update({
          where: { id: target.id },
          data: {
            name: v.name,
            emailHash: hashPii(newEmail, 'email'),
            emailCiphertext: encryptPii(newEmail, 'email'),
          },
        });
        const token = await this.issueInvitation(tx, who, {
          userId: target.id,
          name: v.name,
          email: newEmail,
          role: pending.staffMembership?.role.name ?? 'staff',
        });
        return {
          id: target.id,
          message: `Details updated. A new setup link was emailed to ${newEmail}; the old link no longer works.`,
          invitationToken: token,
        };
      },
    );
  }
  async assign(who: AuthIdentity, input: unknown) {
    const v = staffAssignmentSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'role_assigned',
      async (tx) => {
        const target = await tx.user.findUnique({ where: { id: v.id } }),
          role = await tx.staffRole.findUnique({ where: { id: v.roleId } });
        if (
          !target ||
          !role ||
          role.archivedAt ||
          target.role === 'buyer' ||
          target.role === 'supplier' ||
          target.archivedAt
        )
          throw new ConflictException(
            'Select an active staff account and role.',
          );
        if (target.updatedAt.toISOString() !== v.expectedUpdatedAt)
          throw new ConflictException('Reload the staff account.');
        await this.guardTarget(tx, who, target);
        if (role.key === 'admin' || holdsRootPermission(role.permissions))
          await this.requireAdmin(
            tx,
            who,
            'Only an admin can give someone this role.',
          );
        await this.protectLastAdmin(
          tx,
          target.id,
          target.role,
          role.key === 'admin',
        );
        await this.bids.fenceEligibility(tx, target.id);
        await tx.user.update({
          where: { id: target.id },
          data: {
            role:
              role.key === 'admin'
                ? 'admin'
                : role.key === 'support'
                  ? 'support'
                  : 'manager',
          },
        });
        await tx.authSession.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.staffMembership.upsert({
          where: { userId: target.id },
          create: { userId: target.id, roleId: role.id },
          update: { roleId: role.id },
        });
        return {
          id: target.id,
          message: 'Staff role updated. The staff member must sign in again.',
        };
      },
    );
  }
  private async protectLastAdmin(
    tx: Tx,
    id: string,
    role: string,
    keepingAdmin = false,
  ) {
    if (
      role === 'admin' &&
      !keepingAdmin &&
      (await tx.user.count({
        where: {
          role: 'admin',
          status: 'active',
          archivedAt: null,
          id: { not: id },
        },
      })) === 0
    )
      throw new ConflictException('Keep at least one active administrator.');
  }
  async buyerAction(who: AuthIdentity, input: unknown) {
    const v = staffBuyerActionSchema.parse(input);
    return this.mutation(
      who,
      v,
      'buyers.manage',
      'buyer_' + v.operation,
      async (tx) => {
        const user = await tx.user.findUnique({ where: { id: v.id } });
        if (!user || user.role === 'supplier' || user.archivedAt)
          throw new NotFoundException();
        if (user.role !== 'buyer') {
          await this.actor(tx, who, 'staff.manage');
          await this.guardTarget(tx, who, user);
          if (v.operation === 'strike')
            throw new BadRequestException(
              'Only buyer accounts receive strikes.',
            );
          await this.protectLastAdmin(
            tx,
            user.id,
            user.role,
            v.operation === 'activate',
          );
          if (
            v.operation === 'activate' &&
            !(await tx.staffCredential.findUnique({
              where: { userId: user.id },
            }))
          )
            // Shown to the admin: invited staff become active by finishing
            // setup from their link, not from this button.
            throw new ConflictException({
              code: 'FIELD_ERROR',
              field: 'form',
              message:
                'This person hasn’t finished setting up yet. Their account turns active by itself when they open the setup link and choose a password. If the link has expired, invite them again with the same email.',
            });
        }
        if (user.updatedAt.toISOString() !== v.expectedUpdatedAt)
          throw new ConflictException('Reload the buyer before saving.');
        let until: Date | null = null;
        if (v.operation === 'suspend' && v.until) {
          until = new Date(v.until);
          const now = Date.now();
          if (
            user.role !== 'buyer' ||
            until.getTime() <= now + 3_600_000 ||
            until.getTime() > now + MAX_SUSPENSION_DAYS * 86_400_000
          )
            throw new BadRequestException({
              code: 'FIELD_ERROR',
              field: 'until',
              message: `Choose an end date at least an hour from now and within ${MAX_SUSPENSION_DAYS} days, or leave it empty.`,
            });
        }
        if (
          v.reasonCode &&
          !(await tx.strikeReason.findFirst({
            where: { code: v.reasonCode, archivedAt: null },
            select: { code: true },
          }))
        )
          throw new BadRequestException({
            code: 'FIELD_ERROR',
            field: 'reasonCode',
            message: 'Pick a reason from the list.',
          });
        await this.bids.fenceEligibility(tx, user.id);
        if (v.operation === 'strike') {
          await tx.strike.create({
            data: {
              userId: user.id,
              issuedById: who.user.id,
              reference: 'staff:' + v.idempotencyKey,
              reason: encryptPii(v.reason, 'audit').toString('base64'),
              reasonCode: v.reasonCode ?? null,
            },
          });
          if (
            (await tx.strike.count({
              where: { userId: user.id, revokedAt: null },
            })) >= 3
          )
            // Three strikes suspend with no end date (existing rule).
            await tx.user.update({
              where: { id: user.id },
              data: { status: 'suspended', suspendedUntil: null },
            });
        } else {
          if (
            v.operation === 'activate' &&
            (await tx.strike.count({
              where: { userId: user.id, revokedAt: null },
            })) >= 3
          )
            throw new ConflictException(
              'Review the active strikes before reactivating this buyer.',
            );
          await tx.user.update({
            where: { id: user.id },
            data: {
              status: v.operation === 'activate' ? 'active' : 'suspended',
              suspendedUntil: v.operation === 'activate' ? null : until,
            },
          });
        }
        const now = await tx.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { status: true, suspendedUntil: true },
        });
        // The buyer is told by email when their account becomes suspended
        // (owner brief, 2026-12-01); the staff reason stays internal.
        if (
          user.role === 'buyer' &&
          user.status !== 'suspended' &&
          now.status === 'suspended'
        )
          await queueSuspensionEmail(tx, {
            userId: user.id,
            until: now.suspendedUntil,
            key: v.idempotencyKey,
          });
        // A suspended buyer's unsent withdrawals wait for finance review
        // instead of sitting stuck in the transfer queue (2026-11-30).
        if (now.status === 'suspended')
          await holdQueuedWithdrawals(tx, user.id);
        else
          await tx.riskAccountState.updateMany({
            where: { userId: user.id, suspendedByRule: { not: null } },
            data: { suspendedByRule: null, updatedAt: new Date() },
          });
        await tx.authSession.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (user.role === 'buyer')
          await signalBuyerChanged(tx, user.id, 'action:' + v.idempotencyKey);
        return { id: user.id, message: 'Buyer account updated.' };
      },
    );
  }
  /**
   * Ends suspensions whose chosen end date has passed (owner brief,
   * 2026-12-01). A buyer with three active strikes, or suspended by a Fraud
   * and risk rule, stays suspended: only the date is cleared and staff
   * reactivate them by hand.
   */
  async reactivateDue(limit = 50) {
    const due = await this.ledger.db.user.findMany({
      where: {
        role: 'buyer',
        status: 'suspended',
        archivedAt: null,
        suspendedUntil: { lte: new Date() },
      },
      select: { id: true },
      orderBy: { suspendedUntil: 'asc' },
      take: limit,
    });
    let reactivated = 0;
    let failed = 0;
    for (const { id } of due) {
      // One buyer's failure (e.g. Redis briefly down) never blocks the rest;
      // they are picked up again on the next run.
      const done = await this.ledger.db
        .$transaction(
          async (tx) => {
            // Same order as staff actions: admin lock, then the bid fence.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(715,1)`;
            const user = await tx.user.findUnique({
              where: { id },
              select: { status: true, suspendedUntil: true, archivedAt: true },
            });
            if (
              !user ||
              user.status !== 'suspended' ||
              user.archivedAt ||
              !user.suspendedUntil ||
              user.suspendedUntil.getTime() > Date.now()
            )
              return false;
            const strikes = await tx.strike.count({
              where: { userId: id, revokedAt: null },
            });
            const risk = await tx.riskAccountState.findUnique({
              where: { userId: id },
              select: { suspendedByRule: true },
            });
            const keep = strikes >= 3 || !!risk?.suspendedByRule;
            if (!keep) await this.bids.fenceEligibility(tx, id);
            await tx.user.update({
              where: { id },
              data: keep
                ? { suspendedUntil: null }
                : { status: 'active', suspendedUntil: null },
            });
            if (!keep)
              await tx.authSession.updateMany({
                where: { userId: id, revokedAt: null },
                data: { revokedAt: new Date() },
              });
            await tx.auditLog.create({
              data: {
                actorId: null,
                action: keep
                  ? 'buyer.suspension_date_cleared'
                  : 'buyer.reactivated_on_date',
                entityType: 'user',
                entityId: id,
                afterCiphertext: encryptPii(
                  JSON.stringify(
                    keep
                      ? {
                          status: 'suspended',
                          activeStrikes: strikes,
                          rule: risk?.suspendedByRule ?? null,
                        }
                      : { status: 'active' },
                  ),
                  'audit',
                ),
              },
            });
            return !keep;
          },
          { timeout: 30000 },
        )
        .catch(() => {
          failed++;
          return false;
        });
      if (done) reactivated++;
    }
    return { reactivated, reactivationFailed: failed };
  }
  /**
   * The nightly clean-up (owner 2026-12-12): removes one role archived on or
   * before `cutoff`, as the system. Built-in roles and roles someone still
   * holds are never removed.
   */
  async removeExpiredRole(
    tx: Prisma.TransactionClient,
    id: string,
    cutoff: Date,
    days: number,
  ) {
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM staff_roles WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
    if (!locked.length) return 'skipped' as const;
    const role = await tx.staffRole.findUnique({ where: { id } });
    if (!role?.archivedAt || role.archivedAt > cutoff || role.builtIn)
      return 'skipped' as const;
    if (await tx.staffMembership.count({ where: { roleId: id } }))
      return 'kept' as const;
    await tx.staffRole.delete({ where: { id } });
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: 'staff.record_purge',
        entityType: 'staff-role',
        entityId: id,
        beforeCiphertext: encryptPii(
          JSON.stringify({
            name: role.name,
            permissions: role.permissions,
            archivedAt: role.archivedAt.toISOString(),
          }),
          'audit',
        ),
        afterCiphertext: encryptPii(
          JSON.stringify({ removed: true, automatic: true, afterDays: days }),
          'audit',
        ),
      },
    });
    return 'removed' as const;
  }

  async archive(who: AuthIdentity, input: unknown) {
    const v = staffArchiveSchema.parse(input);
    return this.mutation(
      who,
      v,
      v.operation === 'purge' ? 'records.purge' : 'records.archive',
      'record_' + v.operation,
      async (tx) => {
        const archivedAt = v.operation === 'archive' ? new Date() : null;
        if (v.entity === 'role') {
          await this.actor(tx, who, 'staff.manage');
          const r = await tx.staffRole.findUnique({ where: { id: v.id } });
          if (
            !r ||
            r.builtIn ||
            r.updatedAt.toISOString() !== v.expectedUpdatedAt
          )
            throw new ConflictException(
              'Built-in or changed roles cannot be removed.',
            );
          if (holdsRootPermission(r.permissions))
            await this.requireAdmin(
              tx,
              who,
              'Only an admin can remove a role that manages staff or deletes records for good.',
            );
          if (await tx.staffMembership.count({ where: { roleId: r.id } }))
            throw new ConflictException(
              'Reassign staff before archiving a role.',
            );
          if (v.operation === 'purge') {
            if (!r.archivedAt)
              throw new ConflictException('Archive this role first.');
            await tx.staffRole.delete({ where: { id: r.id } });
          } else
            await tx.staffRole.update({
              where: { id: r.id },
              data: { archivedAt, revision: { increment: 1 } },
            });
        }
        if (v.entity === 'lot') {
          const r = await tx.lot.findUnique({ where: { id: v.id } });
          if (
            !r ||
            r.updatedAt.toISOString() !== v.expectedUpdatedAt ||
            !['draft', 'closed', 'cancelled'].includes(r.status)
          )
            throw new ConflictException(
              'Only inactive, unchanged lots can be archived.',
            );
          if (r.writtenOffAt)
            throw new ConflictException(
              'Written-off items stay archived: their cost counts against the batch.',
            );
          if (v.operation === 'purge') {
            if (r.status !== 'draft' || !r.archivedAt)
              throw new ConflictException(
                'Only archived unused drafts can be deleted.',
              );
            const refs = await Promise.all([
              tx.bid.count({ where: { lotId: r.id } }),
              tx.bidFundingIntent.count({ where: { lotId: r.id } }),
              tx.preBid.count({ where: { lotId: r.id } }),
              tx.purchase.count({ where: { lotId: r.id } }),
              tx.invoiceLine.count({ where: { lotId: r.id } }),
              tx.imageUpload.count({ where: { lotId: r.id } }),
              tx.lotImage.count({ where: { lotId: r.id } }),
              tx.watchlist.count({ where: { lotId: r.id } }),
            ]);
            if (refs.some(Boolean))
              throw new ConflictException(
                'This lot has linked history and must be retained.',
              );
            await tx.searchIndexJob.deleteMany({ where: { lotId: r.id } });
            await tx.lot.delete({ where: { id: r.id } });
          } else
            await tx.lot.update({ where: { id: r.id }, data: { archivedAt } });
        }
        if (v.entity === 'user') {
          await this.actor(tx, who, 'staff.manage');
          const r = await tx.user.findUnique({ where: { id: v.id } });
          if (
            !r ||
            r.updatedAt.toISOString() !== v.expectedUpdatedAt ||
            r.id === who.user.id
          )
            throw new ConflictException('Select another unchanged account.');
          await this.guardTarget(tx, who, r);
          if (v.operation === 'purge') {
            // Only an invitation that was never set up can be deleted (to
            // fix a mistake or start again). Every other account keeps its
            // history and is archived instead; the database refuses the
            // delete if anything else references the account.
            const credential = await tx.staffCredential.findUnique({
              where: { userId: r.id },
            });
            if (
              credential ||
              r.role === 'buyer' ||
              r.role === 'supplier' ||
              r.status !== 'suspended'
            )
              throw new ConflictException(
                'Accounts retain security and transaction history and cannot be permanently deleted.',
              );
            // Its invitation emails (and their delivery log) go too; any
            // other linked record blocks the delete below.
            await tx.email.deleteMany({
              where: { userId: r.id, templateKey: STAFF_INVITE_TEMPLATE },
            });
            await tx.notification.deleteMany({
              where: { userId: r.id, template: STAFF_INVITE_TEMPLATE },
            });
            await tx.staffInvitation.deleteMany({ where: { userId: r.id } });
            await tx.staffMembership.deleteMany({ where: { userId: r.id } });
            try {
              await tx.user.delete({ where: { id: r.id } });
            } catch {
              throw new ConflictException(
                'This account has history and can only be archived.',
              );
            }
            return { id: v.id, message: 'Invitation deleted.' };
          }
          await this.protectLastAdmin(tx, r.id, r.role);
          await this.bids.fenceEligibility(tx, r.id);
          await tx.user.update({
            where: { id: r.id },
            // Archiving or restoring never leaves a timed suspension behind.
            data: { archivedAt, status: 'suspended', suspendedUntil: null },
          });
          await tx.authSession.updateMany({
            where: { userId: r.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          if (
            v.operation === 'archive' &&
            r.role !== 'buyer' &&
            r.role !== 'supplier'
          ) {
            const moved = await this.handBackWork(tx, r.id);
            const parts = [
              moved.supportChats &&
                `${moved.supportChats} support ${moved.supportChats === 1 ? 'chat' : 'chats'}`,
              moved.storageJobs &&
                `${moved.storageJobs} storage ${moved.storageJobs === 1 ? 'job' : 'jobs'}`,
            ].filter(Boolean);
            return {
              id: v.id,
              message: parts.length
                ? `Deactivated. ${parts.join(' and ')} went back to the queue.`
                : 'Deactivated.',
            };
          }
        }
        return {
          id: v.id,
          message:
            v.operation === 'restore'
              ? 'Record restored.'
              : v.operation === 'purge'
                ? 'Unused record permanently deleted.'
                : 'Record archived.',
        };
      },
    );
  }
  async importDrafts(who: AuthIdentity, input: unknown) {
    const v = staffCsvSchema.parse(input);
    return this.mutation(
      who,
      v,
      'inventory.write',
      'drafts_imported',
      async (tx) => {
        if (!this.catalogue)
          throw new ConflictException('Intake is unavailable.');
        const ids: string[] = [];
        for (const row of v.rows) {
          const result = await this.catalogue.create(who.user.id, row, tx);
          ids.push(result.id);
        }
        return {
          id: ids[0] ?? '',
          message:
            ids.length +
            ' draft lots saved. Add photos and schedule them from Inventory.',
        };
      },
    );
  }
  /** Live staff sign-ins (one row per session family), newest activity first. */
  private async liveSessions(
    tx: Tx,
    who: AuthIdentity,
    where: Prisma.AuthSessionWhereInput,
    take: number,
  ) {
    const now = new Date();
    const rows = await tx.authSession.findMany({
      where: {
        ...where,
        revokedAt: null,
        expiresAt: { gt: now },
        staffLastActiveAt: {
          gt: new Date(now.getTime() - staffSessionRules.idleMs),
        },
        OR: [{ staffAuthenticated: true }, { staffMfa: true }],
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true,
        familyId: true,
        userId: true,
        staffLastActiveAt: true,
        createdAt: true,
        user: { select: { name: true } },
      },
    });
    const families = [...new Set(rows.map((r) => r.familyId))];
    const signIns = families.length
      ? await tx.staffSignIn.findMany({
          where: { familyId: { in: families } },
        })
      : [];
    const byFamily = new Map(signIns.map((s) => [s.familyId, s]));
    const mine = await tx.authSession.findUnique({
      where: { id: who.sessionId },
      select: { familyId: true },
    });
    return {
      rows,
      items: rows.map((r) => {
        const s = byFamily.get(r.familyId);
        return {
          id: r.familyId,
          userId: r.userId,
          name: r.user.name,
          device: s?.deviceLabel ?? 'Unknown device',
          address: s?.ipMasked ?? 'Unknown address',
          signedInAt: (s?.createdAt ?? r.createdAt).toISOString(),
          lastActiveAt: r.staffLastActiveAt.toISOString(),
          current: r.familyId === mine?.familyId,
        };
      }),
    };
  }
  /** "Active sessions" tab: every staff member signed in right now. */
  async staffSessions(who: AuthIdentity, input: unknown) {
    const v = staffSessionQuerySchema.parse(input ?? {});
    return this.ledger.db.$transaction(async (tx) => {
      await this.actor(tx, who, 'staff.manage');
      const { rows, items } = await this.liveSessions(
        tx,
        who,
        {
          user: { hiddenFromStaffDirectory: false },
          ...(v.cursor ? { id: { gt: v.cursor } } : {}),
        },
        v.limit + 1,
      );
      const page = items.slice(0, v.limit);
      return staffSessionPageSchema.parse({
        items: page.sort((a, b) =>
          b.lastActiveAt.localeCompare(a.lastActiveAt),
        ),
        nextCursor:
          rows.length > v.limit ? (rows[v.limit - 1]?.id ?? null) : null,
      });
    });
  }
  /** The staff member page: account, sign-ins, recent activity, work held. */
  async member(who: AuthIdentity, id: string) {
    const value = z.uuid().parse(id);
    return this.ledger.db.$transaction(async (tx) => {
      await this.actor(tx, who, 'staff.manage');
      const user = await tx.user.findFirst({
        where: {
          id: value,
          role: { in: [...staffRoles] },
          hiddenFromStaffDirectory: false,
        },
        include: {
          staffMembership: { include: { role: true } },
          staffCredential: {
            select: {
              userId: true,
              passwordChangedAt: true,
              lockedUntil: true,
            },
          },
        },
      });
      if (!user) throw new NotFoundException('Staff member not found.');
      const since = new Date(Date.now() - staffSignInRules.failureWindowMs);
      const [failed, last, activity, invite, supportChats, storageJobs] =
        await Promise.all([
          tx.auditLog.count({
            where: {
              entityType: 'user',
              entityId: user.id,
              action: 'staff.sign_in_failed',
              createdAt: { gte: since },
            },
          }),
          tx.staffSignIn.findFirst({
            where: { userId: user.id },
            orderBy: { createdAt: 'desc' },
          }),
          tx.auditLog.findMany({
            where: { actorId: user.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: STAFF_ACTIVITY_SHOWN,
            select: { id: true, action: true, createdAt: true },
          }),
          tx.auditLog.findFirst({
            where: {
              entityId: user.id,
              action: { in: ['staff_invited', 'staff.invited'] },
            },
            orderBy: { createdAt: 'asc' },
            select: { actor: { select: { name: true } } },
          }),
          tx.supportConversation.count({
            where: { assigneeId: user.id, state: { in: ACTIVE_SUPPORT } },
          }),
          tx.pickupStorageCase.count({
            where: { assignedToId: user.id, collectedAt: null },
          }),
        ]);
      const { items } = await this.liveSessions(
        tx,
        who,
        { userId: user.id },
        50,
      );
      let canManage = true;
      try {
        await this.guardTarget(tx, who, user);
      } catch {
        canManage = false;
      }
      const invited = !user.staffCredential && user.status === 'suspended';
      return staffMemberSchema.parse({
        id: user.id,
        name: user.name,
        email: user.emailCiphertext
          ? decryptPii(Buffer.from(user.emailCiphertext), 'email')
          : '',
        status: invited
          ? 'invited'
          : user.archivedAt
            ? 'deactivated'
            : user.status === 'active'
              ? 'active'
              : 'suspended',
        role: user.staffMembership
          ? {
              id: user.staffMembership.role.id,
              name: user.staffMembership.role.name,
            }
          : null,
        accountRole: user.role,
        permissions: staffPermissionsFor(
          user.role,
          user.staffMembership?.role.permissions,
        ),
        joinedAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
        invitedBy: invite?.actor?.name ?? null,
        twoFactor: user.authenticatorEnabled,
        passwordChangedAt:
          user.staffCredential?.passwordChangedAt?.toISOString() ?? null,
        lockedUntil:
          user.staffCredential?.lockedUntil &&
          user.staffCredential.lockedUntil.getTime() > Date.now()
            ? user.staffCredential.lockedUntil.toISOString()
            : null,
        failedSignIns30d: failed,
        lastSignIn: last
          ? {
              at: last.createdAt.toISOString(),
              device: last.deviceLabel,
              address: last.ipMasked,
            }
          : null,
        sessions: items.sort((a, b) =>
          b.lastActiveAt.localeCompare(a.lastActiveAt),
        ),
        activity: activity.map((a) => ({
          id: a.id,
          action: a.action,
          at: a.createdAt.toISOString(),
        })),
        handback: { supportChats, storageJobs },
        canManage,
        hubs: user.role === 'admin' ? [] : await this.hubsOfUser(tx, user.id),
      });
    });
  }
  /** Sign out (one sign-in or everywhere), unlock, or email a reset link. */
  async memberAction(who: AuthIdentity, input: unknown) {
    const v = staffMemberActionSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'staff_member_' + v.action.replace('-', '_'),
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id=${v.id}::uuid FOR UPDATE`;
        const target = await tx.user.findFirst({
          where: { id: v.id, role: { in: [...staffRoles] } },
          include: { staffCredential: true },
        });
        if (!target) throw new NotFoundException('Staff member not found.');
        await this.guardTarget(tx, who, target);
        if (v.action === 'sign-out') {
          const where = {
            userId: target.id,
            revokedAt: null,
            ...(v.sessionId ? { familyId: v.sessionId } : {}),
          };
          const ids = await tx.authSession.findMany({
            where,
            orderBy: { id: 'asc' },
            select: { id: true },
          });
          for (const s of ids)
            await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id=${s.id}::uuid FOR UPDATE`;
          const ended = await tx.authSession.updateMany({
            where,
            data: { revokedAt: new Date() },
          });
          return {
            id: target.id,
            message: v.sessionId
              ? ended.count
                ? 'Signed out on that device.'
                : 'That device was already signed out.'
              : `Signed out everywhere (${ended.count} ${ended.count === 1 ? 'session' : 'sessions'}).`,
          };
        }
        if (!target.staffCredential || target.archivedAt)
          throw new ConflictException(
            'This person hasn’t set up their account or has been deactivated.',
          );
        if (v.action === 'unlock') {
          await tx.staffCredential.update({
            where: { userId: target.id },
            data: { lockedUntil: null, failedAttempts: 0, lockLevel: 0 },
          });
          if (target.emailCiphertext)
            await tx.$executeRaw`DELETE FROM auth_rate_limits WHERE key=${hashPii(
              `staff-sign-in-email:${decryptPii(Buffer.from(target.emailCiphertext), 'email')}`,
              'auth-rate',
            )}`;
          return { id: target.id, message: 'Account unlocked.' };
        }
        if (target.status !== 'active')
          throw new ConflictException('This account isn’t active.');
        await createStaffReset(tx, target, {
          id: who.user.id,
          name: who.user.name,
        });
        return {
          id: target.id,
          message: 'Reset link sent. It works once, for 30 minutes.',
        };
      },
      async (tx, id) =>
        tx.user.findUnique({
          where: { id },
          select: {
            id: true,
            status: true,
            staffCredential: { select: { lockedUntil: true } },
          },
        }),
    );
  }
  /** A person's hubs, sorted by name; empty means every hub. */
  private async hubsOfUser(tx: Tx, userId: string) {
    const rows = await tx.locationStaff.findMany({
      where: { userId },
      include: {
        location: {
          select: {
            id: true,
            name: true,
            code: true,
            status: true,
            archivedAt: true,
          },
        },
      },
    });
    return rows
      .map(({ location: l }) => ({
        id: l.id,
        name: l.name,
        code: l.code,
        closed: l.status !== 'open' || l.archivedAt !== null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en-NG'));
  }
  /**
   * Replaces someone's hubs (staff part 4). Hub-limited managers can only give
   * hubs they have themselves and can't leave the list empty, because empty
   * means every hub. Returns whether anything changed.
   */
  private async setHubs(
    tx: Tx,
    userId: string,
    locationIds: readonly string[],
  ) {
    const ids = [...new Set(locationIds)].sort();
    const mine = hubsOf(tx);
    if (mine) {
      if (!ids.length)
        throw new ForbiddenException(
          'Pick at least one hub. Only staff who work across all hubs can give access to every hub.',
        );
      if (ids.some((id) => !mine.includes(id)))
        throw new ForbiddenException(
          'You can only give hubs you’re assigned to yourself.',
        );
    }
    if (ids.length) {
      const found = await tx.location.count({
        where: { id: { in: ids }, archivedAt: null },
      });
      if (found !== ids.length)
        throw new ConflictException(
          'One of those hubs was deleted. Reload and pick again.',
        );
    }
    const before = (
      await tx.locationStaff.findMany({
        where: { userId },
        select: { locationId: true },
      })
    )
      .map((r) => r.locationId)
      .sort();
    if (before.join() === ids.join()) return false;
    await tx.locationStaff.deleteMany({ where: { userId } });
    if (ids.length)
      await tx.locationStaff.createMany({
        data: ids.map((locationId) => ({ locationId, userId })),
      });
    return true;
  }
  /** Hubs the viewer may give on the invite form and member page. */
  async hubOptions(who: AuthIdentity) {
    return this.ledger.db.$transaction(async (tx) => {
      await this.actor(tx, who, 'staff.manage');
      const mine = hubsOf(tx);
      const rows = await tx.location.findMany({
        where: { archivedAt: null, ...(mine ? { id: { in: [...mine] } } : {}) },
        orderBy: { name: 'asc' },
        take: 50,
        select: { id: true, name: true, code: true, status: true },
      });
      return staffHubOptionsSchema.parse({
        items: rows.map((r) => ({
          id: r.id,
          name: r.name,
          code: r.code,
          closed: r.status !== 'open',
        })),
        canGiveAllHubs: mine === null,
      });
    });
  }
  /** Change someone's hubs; signs them out so the new limit applies now. */
  async memberHubs(who: AuthIdentity, input: unknown) {
    const v = staffMemberHubsSchema.parse(input);
    return this.mutation(
      who,
      v,
      'staff.manage',
      'staff_member_hubs',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id=${v.id}::uuid FOR UPDATE`;
        const target = await tx.user.findFirst({
          where: { id: v.id, role: { in: [...staffRoles] } },
        });
        if (!target) throw new NotFoundException('Staff member not found.');
        await this.guardTarget(tx, who, target);
        if (target.role === 'admin')
          throw new ConflictException(
            'Admins always work across all hubs, so their hubs can’t be set.',
          );
        const changed = await this.setHubs(tx, target.id, v.locationIds);
        if (!changed) return { id: target.id, message: 'No change to hubs.' };
        const ended = await this.revokeAll(tx, target.id);
        const first = target.name.split(/\s+/)[0] ?? target.name;
        return {
          id: target.id,
          message: ended
            ? `Hubs saved. ${first} has been signed out so the change applies now.`
            : 'Hubs saved. The change applies when they next sign in.',
        };
      },
      async (tx, id) => ({
        id,
        hubs: (await this.hubsOfUser(tx, id)).map((h) => h.name),
      }),
    );
  }
  /** Ends every session of a person, locking rows in a fixed order. */
  async revokeAll(tx: Tx, userId: string) {
    const live = await tx.authSession.findMany({
      where: { userId, revokedAt: null },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    for (const row of live)
      await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id=${row.id}::uuid FOR UPDATE`;
    const ended = await tx.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return ended.count;
  }
  /**
   * Deactivating hands a person's open work back: their active support chats
   * go to the waiting queue unassigned and uncollected storage jobs lose
   * their assignee. Their name stays on everything they already did.
   */
  private async handBackWork(tx: Tx, userId: string) {
    const chats = await tx.supportConversation.findMany({
      where: { assigneeId: userId, state: { in: ACTIVE_SUPPORT } },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    for (const chat of chats) {
      await tx.$queryRaw`SELECT id FROM support_conversations WHERE id=${chat.id}::uuid FOR UPDATE`;
      await tx.supportConversation.update({
        where: { id: chat.id },
        data: {
          assigneeId: null,
          state: 'waiting',
          snoozedUntil: null,
          waitingSince: new Date(),
        },
      });
    }
    const storage = await tx.pickupStorageCase.updateMany({
      where: { assignedToId: userId, collectedAt: null },
      data: { assignedToId: null, revision: { increment: 1 } },
    });
    await tx.supportAgent.updateMany({
      where: { userId },
      data: { presence: 'offline' },
    });
    return { supportChats: chats.length, storageJobs: storage.count };
  }
  async records(who: AuthIdentity, input: unknown) {
    return this.ledger.db.$transaction(async (tx) => {
      const v = staffRecordQuerySchema.parse(input),
        permission: StaffPermission = (
          {
            lots: 'inventory.read',
            buyers: 'buyers.read',
            staff: 'staff.manage',
            roles: 'staff.manage',
            invoices: 'finance.read',
            withdrawals: 'finance.read',
            audit: 'audit.read',
          } as const
        )[v.kind];
      await this.actor(tx, who, permission);
      let after: string | undefined;
      let afterAt: string | undefined;
      const scope = JSON.stringify([
        who.user.id,
        v.kind,
        v.view,
        v.status ?? '',
        v.search ?? '',
        v.location ?? '',
        v.bin ?? '',
      ]);
      if (v.cursor) {
        try {
          const c = z
            .object({
              id: z.uuid(),
              scope: z.string(),
              at: z.iso.datetime().optional(),
            })
            .strict()
            .parse(JSON.parse(Buffer.from(v.cursor, 'base64url').toString()));
          if (c.scope !== scope) throw Error();
          after = c.id;
          afterAt = c.at;
          if (v.kind === 'audit' && !afterAt) throw Error();
        } catch {
          throw new BadRequestException(
            'Use pagination with the same filters.',
          );
        }
      }
      const take = v.limit + 1,
        archivedAt = v.view === 'archived' ? { not: null } : null;
      const next = (id: string, at?: string) =>
        Buffer.from(JSON.stringify({ id, scope, at })).toString('base64url');
      let items: StaffRow[] = [];
      if (v.kind === 'lots') {
        const rows = await tx.lot.findMany({
          where: {
            archivedAt,
            ...(after ? { id: { gt: after } } : {}),
            ...(v.status ? { status: v.status } : {}),
            ...(v.location ? { locationId: v.location } : {}),
            ...(v.bin ? { binId: v.bin === 'none' ? null : v.bin } : {}),
            ...(v.search
              ? {
                  OR: [
                    { title: { contains: v.search, mode: 'insensitive' } },
                    { lotNumber: v.search },
                  ],
                }
              : {}),
          },
          orderBy: { id: 'asc' },
          take,
          include: {
            category: true,
            location: true,
            bin: { select: { code: true } },
            images: { orderBy: { sortOrder: 'asc' }, take: 1 },
          },
        });
        items = rows.map((r) => ({
          ...base(r),
          title: r.title,
          reference: r.lotNumber,
          status: r.status,
          condition: r.condition,
          detail: r.category.name + ' · ' + r.location.name,
          amountKobo: money(r.startPriceKobo),
          imageUrl: r.images[0]?.thumbnailUrl ?? null,
          bin: r.bin?.code ?? null,
        }));
      }
      if (v.kind === 'buyers' || v.kind === 'staff') {
        const rows = await tx.user.findMany({
          where: {
            archivedAt,
            ...(v.kind === 'staff' ? { hiddenFromStaffDirectory: false } : {}),
            role:
              v.kind === 'buyers'
                ? 'buyer'
                : {
                    in: [
                      'admin',
                      'manager',
                      'support',
                      'intake',
                      'warehouse',
                      'finance',
                    ],
                  },
            ...(after ? { id: { gt: after } } : {}),
            ...(v.status ? { status: v.status } : {}),
            ...(v.search
              ? { name: { contains: v.search, mode: 'insensitive' } }
              : {}),
          },
          include: {
            staffMembership: { include: { role: true } },
            staffCredential: { select: { userId: true } },
            _count: { select: { strikes: { where: { revokedAt: null } } } },
          },
          orderBy: { id: 'asc' },
          take,
        });
        // One query for the page's latest sign-ins (no per-row lookups).
        const lastSignIns =
          v.kind === 'staff' && rows.length
            ? new Map(
                (
                  await tx.staffSignIn.groupBy({
                    by: ['userId'],
                    where: { userId: { in: rows.map((r) => r.id) } },
                    _max: { createdAt: true },
                  })
                ).map((g) => [g.userId, g._max.createdAt]),
              )
            : undefined;
        const hubNames = new Map<string, string[]>();
        if (v.kind === 'staff' && rows.length)
          for (const h of await tx.locationStaff.findMany({
            where: { userId: { in: rows.map((r) => r.id) } },
            select: { userId: true, location: { select: { name: true } } },
            orderBy: { location: { name: 'asc' } },
          }))
            hubNames.set(h.userId, [
              ...(hubNames.get(h.userId) ?? []),
              h.location.name,
            ]);
        items = rows.map((r) => ({
          ...base(r),
          title: r.name,
          reference: r.id.slice(0, 8).toUpperCase(),
          ...(lastSignIns
            ? {
                twoFactor: r.authenticatorEnabled,
                lastSignInAt: lastSignIns.get(r.id)?.toISOString() ?? null,
                hubs: r.role === 'admin' ? [] : (hubNames.get(r.id) ?? []),
              }
            : {}),
          // Invited staff who haven't set a password yet.
          status:
            v.kind === 'staff' && !r.staffCredential && r.status === 'suspended'
              ? 'invited'
              : r.status,
          ...(v.kind === 'staff' && r.emailCiphertext
            ? {
                email: decryptPii(Buffer.from(r.emailCiphertext), 'email'),
              }
            : {}),
          detail:
            v.kind === 'buyers'
              ? `${r._count.strikes} active strikes`
              : (r.staffMembership?.role.name ?? r.role),
          ...(r.staffMembership ? { roleId: r.staffMembership.roleId } : {}),
        }));
      }
      if (v.kind === 'roles') {
        const rows = await tx.staffRole.findMany({
          where: {
            archivedAt,
            ...(after ? { id: { gt: after } } : {}),
            ...(v.search
              ? { name: { contains: v.search, mode: 'insensitive' } }
              : {}),
          },
          orderBy: { id: 'asc' },
          take,
          include: {
            _count: {
              select: {
                members: {
                  where: { user: { hiddenFromStaffDirectory: false } },
                },
              },
            },
          },
        });
        items = rows.map((r) => ({
          ...base(r),
          title: r.name,
          reference: r.key,
          status: r.builtIn ? 'Core role' : 'Custom role',
          detail: `${r._count.members} assigned staff`,
          permissions: staffPermissionsFor(
            r.key === 'admin' ? 'admin' : 'manager',
            r.permissions,
          ),
          revision: r.revision,
        }));
      }
      if (v.kind === 'invoices') {
        const rows = await tx.invoice.findMany({
          where: {
            ...(after ? { id: { gt: after } } : {}),
            ...(v.status ? { status: v.status } : {}),
            ...(v.search
              ? { number: { contains: v.search, mode: 'insensitive' } }
              : {}),
          },
          orderBy: { id: 'asc' },
          take,
          include: {
            user: { select: { name: true } },
            purchase: { select: { id: true } },
          },
        });
        items = rows.map((r) => ({
          ...base(r),
          title: r.number,
          reference: r.number,
          status: r.status,
          detail: r.user.name + ' · ' + (r.purchase ? 'Buy Now' : 'Auction'),
          amountKobo: money(r.totalKobo),
        }));
      }
      if (v.kind === 'withdrawals') {
        const rows = await tx.withdrawal.findMany({
          where: {
            ...(after ? { id: { gt: after } } : {}),
            ...(v.status ? { status: v.status } : {}),
            ...(v.search
              ? { reference: { contains: v.search, mode: 'insensitive' } }
              : {}),
          },
          orderBy: { id: 'asc' },
          take,
          include: { user: { select: { name: true } } },
        });
        items = rows.map((r) => ({
          ...base(r),
          title: r.user.name,
          reference: r.reference,
          status: r.status,
          detail:
            r.processingIssue === 'provider_account'
              ? 'Provider action needed'
              : r.reviewRequired
                ? 'Manual review required'
                : 'Bank-funded request',
          amountKobo: money(r.amountKobo),
        }));
      }
      if (v.kind === 'audit') {
        const rows = await tx.auditLog.findMany({
          where: {
            ...(after && afterAt
              ? {
                  OR: [
                    { createdAt: { lt: new Date(afterAt) } },
                    { createdAt: new Date(afterAt), id: { lt: after } },
                  ],
                }
              : {}),
            ...(v.search
              ? {
                  AND: [
                    {
                      OR: [
                        { action: { contains: v.search, mode: 'insensitive' } },
                        {
                          entityId: { contains: v.search, mode: 'insensitive' },
                        },
                        {
                          actor: {
                            name: { contains: v.search, mode: 'insensitive' },
                          },
                        },
                        ...(z.uuid().safeParse(v.search).success
                          ? [{ actorId: v.search }]
                          : []),
                      ],
                    },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take,
          include: { actor: { select: { name: true } } },
        });
        items = rows.map((r) => ({
          ...base(r),
          title: activityTitle(r.action),
          reference: r.entityId,
          status: r.entityType,
          detail:
            (r.actor?.name ?? 'System') + (r.actorId ? ' · ' + r.actorId : ''),
        }));
      }
      const hasNext = items.length > v.limit;
      items = items.slice(0, v.limit);
      const last = items.at(-1);
      return staffRecordPageSchema.parse({
        items,
        nextCursor:
          hasNext && last
            ? next(last.id, v.kind === 'audit' ? last.createdAt : undefined)
            : null,
      });
    });
  }
  async dashboard(who: AuthIdentity) {
    return this.ledger.db.$transaction(async (tx) => {
      await this.actor(tx, who, 'dashboard.view');
      const db = tx,
        since = new Date(Date.now() - 14 * 86400000);
      const [lots, pickup, support, paid, refunds, sales] = await Promise.all([
        db.lot.groupBy({
          by: ['status'],
          where: { archivedAt: null },
          _count: true,
        }),
        db.fulfilment.count({
          where: {
            type: 'pickup',
            collectedAt: null,
            status: { in: [...awaitingPickupStatuses] },
            invoice: { status: 'paid' },
          },
        }),
        db.supportConversation.count({
          where: { status: { in: ['open', 'in_progress'] } },
        }),
        db.invoice.aggregate({
          where: { status: 'paid', createdAt: { gte: since } },
          _sum: { totalKobo: true },
          _count: true,
        }),
        db.staffRefund.aggregate({
          where: { createdAt: { gte: since } },
          _sum: { amountKobo: true },
        }),
        db.$queryRaw<
          { day: string; amount: bigint; count: bigint }[]
        >`SELECT to_char(created_at AT TIME ZONE 'Africa/Lagos','YYYY-MM-DD') AS day, SUM(total_kobo) AS amount,COUNT(*) AS count FROM invoices WHERE status='paid' AND created_at>=${since} GROUP BY day ORDER BY day`,
      ]);
      const count = (status: string) =>
        lots.find((r) => r.status === status)?._count ?? 0;
      return staffDashboardSchema.parse({
        serverTime: new Date().toISOString(),
        metrics: {
          live: count('open') + count('closing'),
          scheduled: count('scheduled'),
          drafts: count('draft'),
          pickup,
          support,
          paidSalesKobo: money(paid._sum.totalKobo),
          refundsKobo: money(refunds._sum.amountKobo),
          paidOrders: paid._count,
        },
        sales: sales.map((r) => ({
          day: r.day,
          amountKobo: money(r.amount),
          count: Number(r.count),
        })),
        lots: lots.map((r) => ({ status: r.status, count: r._count })),
      });
    });
  }
}

// "lot_setup.category.deleted" -> "Lot setup · Category deleted". Other
// actions keep their stored names.
export function activityTitle(action: string) {
  if (!action.startsWith('lot_setup.')) return action;
  const [, entity = '', ...verb] = action.split('.');
  const words = [entity, ...verb]
    .join(' ')
    .replace(/_/g, ' ')
    .replace(/ purged$/, ' deleted permanently')
    .replace(/ deleted$/, ' moved to Deleted items')
    .trim();
  return words
    ? `Lot setup · ${words.charAt(0).toUpperCase()}${words.slice(1)}`
    : 'Lot setup';
}
