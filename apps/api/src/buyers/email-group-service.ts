import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  BUYER_EMAIL_TEST_HOURLY_LIMIT,
  DEFAULT_GROUP_APPROVAL_OVER,
  buyerSpentBands,
  fillPlaceholders,
  formatBuyerNumber,
  parseBuyerNumber,
  formatNaira,
  groupCampaignPageSchema,
  groupCampaignSchema,
  groupCancelSchema,
  groupCountInputSchema,
  groupCountSchema,
  groupDecisionSchema,
  groupDraftSchema,
  groupFiltersSchema,
  groupSettingsSaveSchema,
  groupSettingsSchema,
  groupMembersPageSchema,
  groupLotOptionsSchema,
  groupPreviewInputSchema,
  groupPreviewSchema,
  groupRecipientsPageSchema,
  groupSubmitSchema,
  groupTestSchema,
  isGroupQuietHour,
  savedGroupListSchema,
  savedGroupSaveSchema,
  type EmailLotCard,
  type GroupFilters,
  type GroupKind,
  type GroupStatus,
  type StaffPermission,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';
import {
  companyFooter,
  emailReplyTo,
  previewHtml,
  queueEmail,
  renderEmail,
  unsubscribePageUrl,
} from '../email/email-service';
import { emailImageUrl } from '../closing/result-mail-extras';
import { buyerSiteUrl } from '../payments/payment-return-url';

// Email a group of buyers (owner brief, 2026-12-01).

type Tx = Prisma.TransactionClient;
const sql = Prisma.sql;
const join = Prisma.join;
const DAY = 86_400_000;
const HOUR = 3_600_000;
export const GROUP_EMAIL_TEMPLATE = 'group-email-v1';
/** Emails queued per campaign per run (the sender respects the rate limit). */
const BATCH = 500;
const MAX_SCHEDULE_DAYS = 60;

function decrypt(value: Uint8Array | null, purpose: string) {
  if (!value) return null;
  try {
    return decryptPii(Buffer.from(value), purpose);
  } catch {
    return null;
  }
}
function badField(field: string, message: string): never {
  throw new BadRequestException({ code: 'FIELD_ERROR', field, message });
}
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Who the filters pick out (before exclusions). */
export function groupFilterSql(f: GroupFilters, now: Date): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    sql`u.role = 'buyer'`,
    sql`u.archived_at IS NULL`,
    sql`u.email_verified_at IS NOT NULL`,
    sql`u.email_ciphertext IS NOT NULL`,
  ];
  if (f.segments?.length)
    parts.push(
      sql`COALESCE(s.segment, 'new') IN (${join(f.segments.map((x) => sql`${x}`))})`,
    );
  if (f.locationId)
    parts.push(sql`s.usual_location_id = ${f.locationId}::uuid`);
  if (f.categoryId)
    parts.push(sql`EXISTS (SELECT 1 FROM bids b JOIN lots l ON l.id = b.lot_id
      WHERE b.user_id = u.id AND l.category_id = ${f.categoryId}::uuid
        AND b.created_at >= ${new Date(now.getTime() - 90 * DAY)})`);
  if (f.lastActive === 'idle60')
    parts.push(
      sql`(s.last_bid_at IS NULL OR s.last_bid_at < ${new Date(now.getTime() - 60 * DAY)})`,
    );
  else if (f.lastActive)
    parts.push(
      sql`s.last_bid_at >= ${new Date(now.getTime() - Number(f.lastActive) * DAY)}`,
    );
  if (f.spent) {
    const [min, max] = buyerSpentBands[f.spent];
    parts.push(
      sql`COALESCE(s.total_spent_kobo, 0) BETWEEN ${BigInt(min)} AND ${BigInt(max)}`,
    );
  }
  if (f.toCollect)
    parts.push(sql`EXISTS (SELECT 1 FROM fulfilments f WHERE f.user_id = u.id
      AND f.type = 'pickup' AND f.status IN ('pending', 'booked', 'ready'))`);
  if (f.joined)
    parts.push(
      sql`u.created_at >= ${new Date(now.getTime() - Number(f.joined) * DAY)}`,
    );
  if (f.maxStrikes !== undefined)
    parts.push(sql`COALESCE(s.active_strikes, 0) <= ${f.maxStrikes}`);
  return join(parts, ' AND ');
}
/** Who of those can get this kind of email. */
export function groupEligibleSql(kind: GroupKind): Prisma.Sql {
  return kind === 'news'
    ? sql`u.status <> 'suspended' AND u.email_status = 'ok' AND u.marketing_opt_in`
    : sql`u.status <> 'suspended' AND u.email_status = 'ok'`;
}
const FROM = sql`FROM users u LEFT JOIN buyer_stats s ON s.user_id = u.id`;

const cursorSchema = z.object({ t: z.string().max(40), id: z.uuid() }).strict();
function readCursor(value: unknown) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const c = cursorSchema.parse(
      JSON.parse(Buffer.from(value, 'base64url').toString()),
    );
    if (Number.isNaN(Date.parse(c.t))) throw Error('bad');
    return { at: new Date(c.t), id: c.id };
  } catch {
    throw new BadRequestException('Reload the list and try again.');
  }
}
const writeCursor = (at: Date, id: string) =>
  Buffer.from(JSON.stringify({ t: at.toISOString(), id })).toString(
    'base64url',
  );

type CampaignRow = Prisma.EmailCampaignGetPayload<{
  include: {
    createdBy: { select: { name: true } };
    approvedBy: { select: { name: true } };
  };
}>;

export class EmailGroupService {
  constructor(
    private readonly ledger: LedgerService,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private get db() {
    return this.ledger.db;
  }
  private access(tx: Tx, who: AuthIdentity, permission: StaffPermission) {
    return requireStaffPermission(tx, who.user.id, permission);
  }
  private async approvalOver(tx: Tx) {
    const row = await tx.buyerSettings.findUnique({
      where: { id: 1 },
      select: { groupEmailApprovalOver: true },
    });
    return row?.groupEmailApprovalOver ?? DEFAULT_GROUP_APPROVAL_OVER;
  }

  private async countFor(tx: Tx, filters: GroupFilters, kind: GroupKind) {
    const now = this.now();
    const [c] = await tx.$queryRaw<
      {
        matches: bigint;
        suspended: bigint;
        not_reachable: bigint;
        no_news: bigint;
      }[]
    >`
      SELECT count(*) AS matches,
        count(*) FILTER (WHERE u.status = 'suspended') AS suspended,
        count(*) FILTER (WHERE u.status <> 'suspended' AND u.email_status <> 'ok') AS not_reachable,
        count(*) FILTER (WHERE u.status <> 'suspended' AND u.email_status = 'ok'
          AND ${kind === 'news' ? sql`NOT u.marketing_opt_in` : sql`false`}) AS no_news
      ${FROM} WHERE ${groupFilterSql(filters, now)}`;
    const matches = Number(c?.matches ?? 0);
    const excluded = {
      noNews: Number(c?.no_news ?? 0),
      suspended: Number(c?.suspended ?? 0),
      notReachable: Number(c?.not_reachable ?? 0),
    };
    return {
      matches,
      recipients:
        matches - excluded.noNews - excluded.suspended - excluded.notReachable,
      excluded,
      approvalOver: await this.approvalOver(tx),
    };
  }

  async count(who: AuthIdentity, input: unknown) {
    const parsed = groupCountInputSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Check the filters.');
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      return groupCountSchema.parse(
        await this.countFor(tx, parsed.data.filters, parsed.data.kind),
      );
    });
  }

  /** "See who's in the group": the buyers who will get it, by name. */
  async members(who: AuthIdentity, input: unknown) {
    const parsed = z
      .object({
        filters: groupFiltersSchema,
        kind: z.enum(['service', 'news']),
        cursor: z.uuid().optional(),
      })
      .strict()
      .safeParse(input);
    if (!parsed.success) throw new BadRequestException('Check the filters.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const rows = await tx.$queryRaw<
        {
          id: string;
          name: string;
          buyer_number: bigint | null;
          hub: string | null;
        }[]
      >`
        SELECT u.id::text, u.name, u.buyer_number, loc.name AS hub
        ${FROM} LEFT JOIN locations loc ON loc.id = s.usual_location_id
        WHERE ${groupFilterSql(v.filters, this.now())} AND ${groupEligibleSql(v.kind)}
          ${v.cursor ? sql`AND u.id > ${v.cursor}::uuid` : Prisma.empty}
        ORDER BY u.id LIMIT 51`;
      const page = rows.slice(0, 50);
      return groupMembersPageSchema.parse({
        items: page.map((r) => ({
          id: r.id,
          name: r.name,
          buyerNumber: formatBuyerNumber(r.buyer_number),
          hub: r.hub,
        })),
        nextCursor: rows.length > 50 ? (page.at(-1)?.id ?? null) : null,
      });
    });
  }

  /** Lots staff can add as cards: live or scheduled, by number or title. */
  async lotOptions(who: AuthIdentity, input: unknown) {
    const parsed = z
      .object({ q: z.string().trim().max(80).optional() })
      .strict()
      .safeParse(input ?? {});
    if (!parsed.success) throw new BadRequestException('Search by lot.');
    const q = parsed.data.q;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const lots = await tx.lot.findMany({
        where: {
          status: { in: ['open', 'closing', 'scheduled'] },
          archivedAt: null,
          ...(q
            ? {
                OR: [
                  { lotNumber: { contains: q, mode: 'insensitive' } },
                  { title: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: [{ endAt: 'asc' }, { id: 'asc' }],
        take: 20,
        select: { id: true },
      });
      return groupLotOptionsSchema.parse({
        items: await this.lotCards(
          tx,
          lots.map((l) => l.id),
        ),
      });
    });
  }
  private async lotCards(tx: Tx, ids: string[]) {
    if (!ids.length) return [];
    const lots = await tx.lot.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        lotNumber: true,
        title: true,
        startPriceKobo: true,
        images: {
          where: { isDefect: false },
          orderBy: { sortOrder: 'asc' },
          take: 1,
          select: { url: true, thumbnailUrl: true },
        },
      },
    });
    const byId = new Map(lots.map((l) => [l.id, l]));
    return ids
      .map((id) => byId.get(id))
      .filter((l): l is NonNullable<typeof l> => !!l)
      .map((l) => ({
        id: l.id,
        lotNumber: l.lotNumber,
        title: l.title,
        startPriceKobo: Number(l.startPriceKobo),
        imageUrl:
          emailImageUrl(l.images[0]?.thumbnailUrl ?? l.images[0]?.url) ?? null,
      }));
  }
  private emailLots(
    cards: Awaited<ReturnType<EmailGroupService['lotCards']>>,
  ): EmailLotCard[] {
    return cards.map((l) => ({
      title: l.title,
      priceLabel: `Starting price ${formatNaira(l.startPriceKobo)}`,
      url: buyerSiteUrl('/lots/' + l.id),
      ...(l.imageUrl ? { imageUrl: l.imageUrl } : {}),
    }));
  }

  private async render(
    tx: Tx,
    input: z.output<typeof groupPreviewInputSchema>,
    person: { name: string; userId: string | null },
    cards?: Awaited<ReturnType<EmailGroupService['lotCards']>>,
    footer?: string,
  ) {
    const values = { firstName: firstName(person.name) };
    const lots = this.emailLots(
      cards ?? (await this.lotCards(tx, input.lotIds)),
    );
    return renderEmail({
      kind: input.kind,
      subject: fillPlaceholders(input.subject, values).text,
      firstName: values.firstName,
      message: fillPlaceholders(input.message, values).text,
      ...(lots.length ? { lots } : {}),
      ...(input.button
        ? {
            button: {
              label: input.button.label,
              url: buyerSiteUrl(input.button.path),
            },
          }
        : {}),
      ...(input.kind === 'news'
        ? {
            unsubscribeUrl: person.userId
              ? unsubscribePageUrl(person.userId)
              : buyerSiteUrl('/unsubscribe'),
          }
        : {}),
      companyAddress: footer ?? (await companyFooter(tx)),
    });
  }

  async preview(who: AuthIdentity, input: unknown) {
    const parsed = groupPreviewInputSchema.safeParse(input);
    if (!parsed.success)
      badField('form', 'Write a subject and a message to see the preview.');
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const rendered = await this.render(tx, parsed.data, {
        name: 'Kelechi',
        userId: null,
      });
      return groupPreviewSchema.parse({
        subject: rendered.Subject,
        html: previewHtml(rendered.HTML),
      });
    });
  }

  /** A test to yourself, exactly as buyers will see it. */
  async test(who: AuthIdentity, input: unknown) {
    const parsed = groupTestSchema.safeParse(input);
    if (!parsed.success)
      badField('form', 'Write a subject and a message first.');
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.email_group');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'staff-email:' + who.user.id}))`;
      const to = decrypt(access.user.emailCiphertext, 'email');
      if (!to) badField('form', 'Your staff account has no email address.');
      const tests = await tx.email.count({
        where: {
          sentById: who.user.id,
          isTest: true,
          createdAt: { gt: new Date(Date.now() - HOUR) },
        },
      });
      if (tests >= BUYER_EMAIL_TEST_HOURLY_LIMIT)
        throw new HttpException(
          'You have sent 20 test emails in the last hour. Try again later.',
          429,
        );
      const rendered = await this.render(tx, parsed.data, {
        name: access.user.name,
        userId: null,
      });
      const replyTo = emailReplyTo();
      const queued = await queueEmail(tx, {
        userId: null,
        to,
        kind: 'service',
        templateKey: GROUP_EMAIL_TEMPLATE,
        sentById: who.user.id,
        isTest: true,
        content: {
          ...rendered,
          Subject: '[Test] ' + rendered.Subject,
          ...(replyTo ? { ReplyTo: replyTo } : {}),
        },
        idempotencyKey: 'auction-ng/group-test/' + randomUUID(),
      });
      return { id: queued.id, message: 'Test sent to your email.' };
    });
  }

  // Drafts, sending, approval ---------------------------------------------
  private async campaign(tx: Tx, id: string) {
    const row = await tx.emailCampaign.findUnique({
      where: { id },
      include: {
        createdBy: { select: { name: true } },
        approvedBy: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException('Group email not found.');
    return row;
  }
  private async locked(tx: Tx, id: string, revision: number) {
    await tx.$queryRaw`SELECT id FROM email_campaigns WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await this.campaign(tx, id);
    if (row.revision !== revision)
      throw new ConflictException(
        'Someone else changed this group email. Reload it and try again.',
      );
    return row;
  }
  private audit(
    tx: Tx,
    who: AuthIdentity,
    action: string,
    id: string,
    after: unknown,
  ) {
    return tx.auditLog.create({
      data: {
        actorId: who.user.id,
        action: 'email_group.' + action,
        entityType: 'email-campaign',
        entityId: id,
        afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
      },
    });
  }
  private async checkLots(tx: Tx, ids: string[]) {
    if (!ids.length) return;
    const found = await tx.lot.count({ where: { id: { in: ids } } });
    if (found !== new Set(ids).size)
      badField('lotIds', 'One of the lots no longer exists. Remove it.');
  }

  async saveDraft(who: AuthIdentity, input: unknown) {
    const parsed = groupDraftSchema.safeParse(input);
    if (!parsed.success)
      badField(
        String(parsed.error.issues[0]?.path[0] ?? 'form'),
        parsed.error.issues[0]?.message ??
          'Check the subject, message and filters.',
      );
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      await this.checkLots(tx, v.lotIds);
      const data = {
        kind: v.kind,
        subject: v.subject,
        message: v.message,
        lotIds: v.lotIds,
        buttonLabel: v.button?.label ?? null,
        buttonUrl: v.button?.path ?? null,
        filters: v.filters as Prisma.InputJsonValue,
      };
      if (!v.id) {
        const prior = await tx.emailCampaign.findUnique({
          where: { idempotencyKey: v.idempotencyKey },
          select: { id: true, createdById: true, revision: true },
        });
        if (prior) {
          if (prior.createdById !== who.user.id) throw new ForbiddenException();
          return {
            id: prior.id,
            revision: prior.revision,
            message: 'Draft saved.',
          };
        }
        const row = await tx.emailCampaign.create({
          data: {
            ...data,
            createdById: who.user.id,
            idempotencyKey: v.idempotencyKey,
          },
          select: { id: true, revision: true },
        });
        await this.audit(tx, who, 'draft_created', row.id, {
          subject: v.subject,
          kind: v.kind,
        });
        return { id: row.id, revision: row.revision, message: 'Draft saved.' };
      }
      if (v.expectedRevision === undefined)
        badField('form', 'Reload the draft before saving.');
      const row = await this.locked(tx, v.id, v.expectedRevision);
      // A rejected email goes back to being a draft when it is changed.
      if (!['draft', 'rejected'].includes(row.status))
        throw new ConflictException(
          'This group email can no longer be changed. Cancel it and start a new one.',
        );
      const updated = await tx.emailCampaign.update({
        where: { id: row.id },
        data: {
          ...data,
          status: 'draft',
          approvalNote: row.status === 'rejected' ? row.approvalNote : null,
          revision: { increment: 1 },
          updatedAt: new Date(),
        },
        select: { revision: true },
      });
      await this.audit(tx, who, 'draft_saved', row.id, { subject: v.subject });
      return {
        id: row.id,
        revision: updated.revision,
        message: 'Draft saved.',
      };
    });
  }

  async submit(who: AuthIdentity, input: unknown) {
    const parsed = groupSubmitSchema.safeParse(input);
    if (!parsed.success) badField('form', 'Reload and try again.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const row = await this.locked(tx, v.id, v.expectedRevision);
      if (row.status !== 'draft')
        throw new ConflictException('This group email was already sent on.');
      const now = this.now();
      let at = now;
      if (v.scheduledFor) {
        at = new Date(v.scheduledFor);
        if (at.getTime() < now.getTime() + 5 * 60_000)
          badField(
            'scheduledFor',
            'Pick a time at least 5 minutes from now, or choose Send now.',
          );
        if (at.getTime() > now.getTime() + MAX_SCHEDULE_DAYS * DAY)
          badField(
            'scheduledFor',
            `Pick a time within the next ${MAX_SCHEDULE_DAYS} days.`,
          );
        if (isGroupQuietHour(at))
          badField(
            'scheduledFor',
            'Group emails can’t be scheduled between 9pm and 7am Lagos time. Pick a time in the day.',
          );
      }
      const filters = groupFiltersSchema.parse(row.filters);
      const kind = row.kind === 'news' ? 'news' : 'service';
      const count = await this.countFor(tx, filters, kind);
      if (count.recipients < 1)
        badField(
          'form',
          'No one in this group can get this email. Change the filters.',
        );
      const needsApproval = count.recipients > count.approvalOver;
      const status: GroupStatus = needsApproval
        ? 'waiting_approval'
        : 'scheduled';
      const updated = await tx.emailCampaign.update({
        where: { id: row.id },
        data: {
          status,
          scheduledFor: at,
          recipientCount: count.recipients,
          excluded: count.excluded as Prisma.InputJsonValue,
          submittedAt: now,
          approvalNote: null,
          revision: { increment: 1 },
          updatedAt: now,
        },
        select: { revision: true },
      });
      if (needsApproval)
        await tx.staffActivityEvent.create({
          data: {
            sourceKey: `email-group.review:${row.id}:${updated.revision}`,
            kind: 'email-group.review',
            entityId: row.id,
          },
        });
      await this.audit(tx, who, 'submitted', row.id, {
        status,
        scheduledFor: at.toISOString(),
        recipients: count.recipients,
      });
      return {
        id: row.id,
        revision: updated.revision,
        message: needsApproval
          ? `This goes to ${count.recipients.toLocaleString('en-NG')} buyers, so an admin must approve it before it sends.`
          : v.scheduledFor
            ? 'Scheduled. It sends at the time you picked.'
            : 'Sending now. Progress shows in Recent group emails.',
      };
    });
  }

  async decide(who: AuthIdentity, input: unknown) {
    const parsed = groupDecisionSchema.safeParse(input);
    if (!parsed.success)
      badField('note', 'Add a short note (at least 3 characters).');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_approve');
      const row = await this.locked(tx, v.id, v.expectedRevision);
      if (row.createdById === who.user.id)
        throw new ForbiddenException(
          'You wrote this group email, so another admin must approve it.',
        );
      if (row.status !== 'waiting_approval')
        throw new ConflictException(
          'This group email isn’t waiting for approval.',
        );
      const now = this.now();
      const updated = await tx.emailCampaign.update({
        where: { id: row.id },
        data: {
          status: v.decision === 'approve' ? 'scheduled' : 'rejected',
          approvedById: who.user.id,
          approvedAt: now,
          approvalNote: v.note,
          revision: { increment: 1 },
          updatedAt: now,
        },
        select: { revision: true },
      });
      await this.audit(
        tx,
        who,
        v.decision === 'approve' ? 'approved' : 'rejected',
        row.id,
        {
          note: v.note,
        },
      );
      return {
        id: row.id,
        revision: updated.revision,
        message:
          v.decision === 'approve'
            ? 'Approved. It sends at its scheduled time (or now, if that has passed).'
            : 'Rejected. The writer can change it and send it again.',
      };
    });
  }

  async cancel(who: AuthIdentity, input: unknown) {
    const parsed = groupCancelSchema.safeParse(input);
    if (!parsed.success) badField('form', 'Reload and try again.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const row = await this.locked(tx, v.id, v.expectedRevision);
      if (
        !['draft', 'waiting_approval', 'scheduled', 'rejected'].includes(
          row.status,
        )
      )
        throw new ConflictException(
          'It has already started sending, so it can’t be cancelled.',
        );
      const updated = await tx.emailCampaign.update({
        where: { id: row.id },
        data: {
          status: 'cancelled',
          cancelledById: who.user.id,
          revision: { increment: 1 },
          updatedAt: this.now(),
        },
        select: { revision: true },
      });
      await this.audit(tx, who, 'cancelled', row.id, { from: row.status });
      return { id: row.id, revision: updated.revision, message: 'Cancelled.' };
    });
  }

  // Settings ---------------------------------------------------------------
  async settings(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const row = await tx.buyerSettings.findUnique({
        where: { id: 1 },
        select: {
          groupEmailApprovalOver: true,
          updatedAt: true,
          updatedById: true,
        },
      });
      const by = row?.updatedById
        ? await tx.user.findUnique({
            where: { id: row.updatedById },
            select: { name: true },
          })
        : null;
      return groupSettingsSchema.parse({
        approvalOver:
          row?.groupEmailApprovalOver ?? DEFAULT_GROUP_APPROVAL_OVER,
        updatedAt: row?.updatedById ? row.updatedAt.toISOString() : null,
        updatedBy: by?.name ?? null,
      });
    });
  }
  /** Admins who approve group emails set when approval is needed. */
  async saveSettings(who: AuthIdentity, input: unknown) {
    const parsed = groupSettingsSaveSchema.safeParse(input);
    if (!parsed.success)
      badField(
        String(parsed.error.issues[0]?.path[0] ?? 'form'),
        'Enter a whole number of buyers from 1 to 1,000,000 and a reason (at least 5 characters).',
      );
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_approve');
      const before = await tx.buyerSettings.findUnique({
        where: { id: 1 },
        select: { groupEmailApprovalOver: true },
      });
      await tx.buyerSettings.upsert({
        where: { id: 1 },
        update: {
          groupEmailApprovalOver: v.approvalOver,
          updatedAt: this.now(),
          updatedById: who.user.id,
        },
        create: {
          id: 1,
          groupEmailApprovalOver: v.approvalOver,
          updatedById: who.user.id,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'email_group.settings_saved',
          entityType: 'buyer-settings',
          entityId: '1',
          beforeCiphertext: encryptPii(
            JSON.stringify({
              approvalOver: before?.groupEmailApprovalOver ?? null,
            }),
            'audit',
          ),
          afterCiphertext: encryptPii(
            JSON.stringify({ approvalOver: v.approvalOver, reason: v.reason }),
            'audit',
          ),
        },
      });
      return {
        id: '1',
        message: `Saved. Group emails to more than ${v.approvalOver.toLocaleString('en-NG')} buyers now need approval.`,
      };
    });
  }

  // History and report ---------------------------------------------------
  private async reports(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, Record<string, number>>();
    const rows = await tx.$queryRaw<
      {
        campaign_id: string;
        sent: bigint;
        delivered: bigint;
        opened: bigint;
        clicked: bigint;
        bounced: bigint;
      }[]
    >`
      SELECT campaign_id::text,
        count(*) FILTER (WHERE status IN ('sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained')) AS sent,
        count(*) FILTER (WHERE delivered_at IS NOT NULL OR status IN ('delivered', 'opened', 'clicked')) AS delivered,
        count(*) FILTER (WHERE opened_at IS NOT NULL OR status IN ('opened', 'clicked')) AS opened,
        count(*) FILTER (WHERE clicked_at IS NOT NULL OR status = 'clicked') AS clicked,
        count(*) FILTER (WHERE status = 'bounced' OR bounced_at IS NOT NULL) AS bounced
      FROM emails
      WHERE campaign_id IN (${join(ids.map((id) => sql`${id}::uuid`))}) AND NOT is_test
      GROUP BY campaign_id`;
    return new Map(
      rows.map((r) => [
        r.campaign_id,
        {
          sent: Number(r.sent),
          delivered: Number(r.delivered),
          opened: Number(r.opened),
          clicked: Number(r.clicked),
          bounced: Number(r.bounced),
        },
      ]),
    );
  }
  private row(r: CampaignRow, report: Record<string, number> | undefined) {
    return {
      id: r.id,
      subject: r.subject,
      kind: r.kind === 'news' ? ('news' as const) : ('service' as const),
      status: r.status as GroupStatus,
      recipientCount: r.recipientCount,
      scheduledFor: r.scheduledFor?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy.name,
      sent: report?.sent ?? 0,
      delivered: report?.delivered ?? 0,
      opened: report?.opened ?? 0,
      clicked: report?.clicked ?? 0,
      bounced: report?.bounced ?? 0,
    };
  }

  async list(who: AuthIdentity, input: unknown) {
    const parsed = z
      .object({
        cursor: z.string().max(200).optional(),
        q: z.string().trim().max(80).optional(),
      })
      .strict()
      .safeParse(input ?? {});
    if (!parsed.success) throw new BadRequestException('Reload the list.');
    const after = readCursor(parsed.data.cursor);
    const q = parsed.data.q;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const rows = await tx.emailCampaign.findMany({
        where: {
          // Live search by subject (2026-12-02).
          ...(q ? { subject: { contains: q, mode: 'insensitive' } } : {}),
          ...(after
            ? {
                OR: [
                  { createdAt: { lt: after.at } },
                  { createdAt: after.at, id: { lt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 21,
        include: {
          createdBy: { select: { name: true } },
          approvedBy: { select: { name: true } },
        },
      });
      const page = rows.slice(0, 20);
      const reports = await this.reports(
        tx,
        page.map((r) => r.id),
      );
      const last = page.at(-1);
      return groupCampaignPageSchema.parse({
        items: page.map((r) => this.row(r, reports.get(r.id))),
        nextCursor:
          rows.length > 20 && last
            ? writeCursor(last.createdAt, last.id)
            : null,
      });
    });
  }

  async detail(who: AuthIdentity, id: unknown) {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) throw new NotFoundException('Group email not found.');
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.email_group');
      const r = await this.campaign(tx, parsed.data);
      const reports = await this.reports(tx, [r.id]);
      const excluded = groupCountSchema.shape.excluded.safeParse(r.excluded);
      return groupCampaignSchema.parse({
        ...this.row(r, reports.get(r.id)),
        message: r.message,
        lotIds: r.lotIds,
        lots: await this.lotCards(tx, r.lotIds),
        button:
          r.buttonLabel && r.buttonUrl
            ? { label: r.buttonLabel, path: r.buttonUrl }
            : null,
        filters: groupFiltersSchema.parse(r.filters),
        excluded: excluded.success ? excluded.data : null,
        revision: r.revision,
        createdById: r.createdById,
        approvedBy: r.approvedBy?.name ?? null,
        approvedAt: r.approvedAt?.toISOString() ?? null,
        approvalNote: r.approvalNote,
        startedAt: r.startedAt?.toISOString() ?? null,
        canDecide:
          r.status === 'waiting_approval' &&
          r.createdById !== who.user.id &&
          access.permissions.includes('buyers.email_approve'),
      });
    });
  }

  async recipients(who: AuthIdentity, id: unknown, input: unknown) {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) throw new NotFoundException('Group email not found.');
    const cursor = z
      .object({
        cursor: z.uuid().optional(),
        q: z.string().trim().max(80).optional(),
      })
      .strict()
      .safeParse(input ?? {});
    if (!cursor.success) throw new BadRequestException('Reload the list.');
    const q = cursor.data.q;
    const number = q ? parseBuyerNumber(q) : undefined;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      await this.campaign(tx, parsed.data);
      const rows = await tx.emailCampaignRecipient.findMany({
        where: {
          campaignId: parsed.data,
          ...(cursor.data.cursor ? { userId: { gt: cursor.data.cursor } } : {}),
          // Live search by name or buyer ID (2026-12-02).
          ...(q
            ? {
                user:
                  number !== undefined && /^\s*(b-?)?\d+\s*$/i.test(q)
                    ? { buyerNumber: BigInt(number) }
                    : { name: { contains: q, mode: 'insensitive' } },
              }
            : {}),
        },
        orderBy: { userId: 'asc' },
        take: 51,
        select: {
          userId: true,
          user: { select: { name: true, buyerNumber: true } },
          email: { select: { status: true } },
        },
      });
      const page = rows.slice(0, 50);
      return groupRecipientsPageSchema.parse({
        items: page.map((r) => ({
          id: r.userId,
          name: r.user.name,
          buyerNumber: formatBuyerNumber(r.user.buyerNumber),
          status: r.email?.status ?? 'waiting',
        })),
        nextCursor: rows.length > 50 ? (page.at(-1)?.userId ?? null) : null,
      });
    });
  }

  // Saved groups ---------------------------------------------------------
  async savedGroups(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const rows = await tx.savedGroup.findMany({
        where: { archivedAt: null },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 100,
        include: { createdBy: { select: { name: true } } },
      });
      return savedGroupListSchema.parse({
        items: rows.flatMap((r) => {
          const filters = groupFiltersSchema.safeParse(r.filters);
          return filters.success
            ? [
                {
                  id: r.id,
                  name: r.name,
                  filters: filters.data,
                  createdBy: r.createdBy.name,
                },
              ]
            : [];
        }),
      });
    });
  }
  async saveGroup(who: AuthIdentity, input: unknown) {
    const parsed = savedGroupSaveSchema.safeParse(input);
    if (!parsed.success) badField('name', 'Give the group a name.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('saved-groups'))`;
      const clash = await tx.savedGroup.findFirst({
        where: {
          archivedAt: null,
          name: { equals: v.name, mode: 'insensitive' },
        },
        select: { id: true, createdById: true, filters: true },
      });
      if (clash) {
        if (
          clash.createdById === who.user.id &&
          JSON.stringify(clash.filters) === JSON.stringify(v.filters)
        )
          return { id: clash.id, message: 'Group saved.' };
        badField('name', 'Another saved group has this name.');
      }
      const row = await tx.savedGroup.create({
        data: {
          name: v.name,
          filters: v.filters as Prisma.InputJsonValue,
          createdById: who.user.id,
        },
        select: { id: true },
      });
      await this.audit(tx, who, 'group_saved', row.id, { name: v.name });
      return { id: row.id, message: 'Group saved.' };
    });
  }
  async removeGroup(who: AuthIdentity, id: unknown) {
    const parsed = z.uuid().safeParse(id);
    if (!parsed.success) throw new NotFoundException();
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email_group');
      const row = await tx.savedGroup.updateMany({
        where: { id: parsed.data, archivedAt: null },
        data: { archivedAt: this.now() },
      });
      if (row.count)
        await this.audit(tx, who, 'group_removed', parsed.data, {});
      return { id: parsed.data, message: 'Group removed.' };
    });
  }

  // Sending --------------------------------------------------------------
  /**
   * Starts group emails that are due (fixing who gets them) and queues the
   * next batch of each. Safe to run often and from more than one worker.
   */
  async run() {
    let queued = 0;
    const due = await this.db.emailCampaign.findMany({
      where: {
        status: { in: ['scheduled', 'sending'] },
        scheduledFor: { lte: this.now() },
      },
      orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
      take: 5,
      select: { id: true },
    });
    for (const { id } of due) queued += await this.step(id);
    return { campaigns: due.length, queued };
  }

  private async step(id: string) {
    return this.db.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM email_campaigns WHERE id = ${id}::uuid
            AND status IN ('scheduled', 'sending') FOR UPDATE SKIP LOCKED`;
        if (!locked.length) return 0;
        let c = await tx.emailCampaign.findUniqueOrThrow({ where: { id } });
        const now = this.now();
        if (!c.scheduledFor || c.scheduledFor > now) return 0;
        const kind: GroupKind = c.kind === 'news' ? 'news' : 'service';
        if (c.status === 'scheduled') {
          // The group is fixed now: people who match later don't get it.
          const filters = groupFiltersSchema.parse(c.filters);
          const inserted = await tx.$executeRaw`
            INSERT INTO email_campaign_recipients (campaign_id, user_id)
            SELECT ${id}::uuid, u.id ${FROM}
            WHERE ${groupFilterSql(filters, now)} AND ${groupEligibleSql(kind)}
            ON CONFLICT DO NOTHING`;
          c = await tx.emailCampaign.update({
            where: { id },
            data: {
              status: 'sending',
              startedAt: now,
              recipientCount: inserted,
              revision: { increment: 1 },
              updatedAt: now,
            },
          });
        }
        const batch = await tx.$queryRaw<{ user_id: string }[]>`
          SELECT user_id::text FROM email_campaign_recipients
          WHERE campaign_id = ${id}::uuid AND email_id IS NULL
          ORDER BY user_id LIMIT ${BATCH}`;
        if (!batch.length) {
          await tx.emailCampaign.update({
            where: { id },
            data: {
              status: 'sent',
              finishedAt: now,
              revision: { increment: 1 },
              updatedAt: now,
            },
          });
          return 0;
        }
        const users = await tx.user.findMany({
          where: { id: { in: batch.map((b) => b.user_id) } },
          select: { id: true, name: true, emailCiphertext: true },
        });
        const input = groupPreviewInputSchema.parse({
          kind,
          subject: c.subject,
          message: c.message,
          lotIds: c.lotIds,
          ...(c.buttonLabel && c.buttonUrl
            ? { button: { label: c.buttonLabel, path: c.buttonUrl } }
            : {}),
        });
        const cards = await this.lotCards(tx, c.lotIds);
        const footer = await companyFooter(tx);
        const replyTo = emailReplyTo();
        let count = 0;
        for (const user of users) {
          const to = decrypt(user.emailCiphertext, 'email');
          if (!to) {
            await tx.emailCampaignRecipient.delete({
              where: { campaignId_userId: { campaignId: id, userId: user.id } },
            });
            continue;
          }
          const rendered = await this.render(
            tx,
            input,
            { name: user.name, userId: user.id },
            cards,
            footer,
          );
          // Suppression (opted out since, bounced since) is applied here.
          const email = await queueEmail(tx, {
            userId: user.id,
            to,
            kind,
            templateKey: GROUP_EMAIL_TEMPLATE,
            campaignId: id,
            sentById: c.createdById,
            content: { ...rendered, ...(replyTo ? { ReplyTo: replyTo } : {}) },
            idempotencyKey: `auction-ng/group/${id}/${user.id}`,
          });
          await tx.emailCampaignRecipient.update({
            where: { campaignId_userId: { campaignId: id, userId: user.id } },
            data: { emailId: email.id },
          });
          count++;
        }
        return count;
      },
      { timeout: 120_000 },
    );
  }
}
