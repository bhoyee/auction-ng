import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  BUYER_EMAIL_HOURLY_LIMIT,
  BUYER_EMAIL_TEST_HOURLY_LIMIT,
  buyerEmailDraftSchema,
  buyerEmailLinkOptionsSchema,
  buyerEmailPreviewSchema,
  buyerEmailSendSchema,
  buyerEmailSentSchema,
  buyerEmailViewSchema,
  emailPlaceholderLabels,
  emailTemplateArchiveSchema,
  emailTemplateListSchema,
  emailTemplateSaveSchema,
  fillPlaceholders,
  formatNaira,
  type EmailPlaceholder,
  type StaffPermission,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';
import {
  companyFooter,
  emailReplyTo,
  previewHtml,
  queueEmail,
  readEmailContent,
  renderEmail,
} from '../email/email-service';
import { buyerSiteUrl } from '../payments/payment-return-url';
import { signalBuyerChanged } from './buyer-signal';

// Send email to one buyer (owner brief, 2026-12-01): templates, placeholders,
// a link button to an invoice or lot, a test to yourself, and a copy on the
// buyer's Emails tab. Always a service email.

type Tx = Prisma.TransactionClient;
export const STAFF_EMAIL_TEMPLATE = 'staff-message-v1';
const uuid = z.uuid();
const HOUR = 3_600_000;

const lagosSlot = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at);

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

export class BuyerEmailService {
  constructor(private readonly ledger: LedgerService) {}
  private get db() {
    return this.ledger.db;
  }
  private access(tx: Tx, who: AuthIdentity, permission: StaffPermission) {
    return requireStaffPermission(tx, who.user.id, permission);
  }
  private async buyer(tx: Tx, id: unknown) {
    const parsed = uuid.safeParse(id);
    if (!parsed.success) throw new NotFoundException('Buyer not found.');
    const user = await tx.user.findUnique({
      where: { id: parsed.data },
      select: {
        id: true,
        role: true,
        archivedAt: true,
        name: true,
        emailCiphertext: true,
        emailStatus: true,
      },
    });
    if (!user || user.role !== 'buyer' || user.archivedAt)
      throw new NotFoundException('Buyer not found.');
    return user;
  }

  // Templates -------------------------------------------------------------
  async templates(who: AuthIdentity, query?: unknown) {
    const forGroups = (query as { for?: unknown } | undefined)?.for === 'group';
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.read');
      if (
        !access.permissions.includes(
          forGroups ? 'buyers.email_group' : 'buyers.email',
        ) &&
        !access.permissions.includes('email.templates')
      )
        throw new ForbiddenException(
          'Your account does not have permission for this action.',
        );
      const rows = await tx.emailTemplate.findMany({
        where: { forGroups, archivedAt: null },
        orderBy: [{ position: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        take: 100,
        include: { updatedBy: { select: { name: true } } },
      });
      return emailTemplateListSchema.parse({
        items: rows.map((r) => ({
          id: r.id,
          name: r.name,
          subject: r.subject,
          body: r.body,
          revision: r.revision,
          updatedAt: r.updatedAt.toISOString(),
          updatedBy: r.updatedBy?.name ?? null,
          forGroups: r.forGroups,
          kind: r.kind === 'news' ? 'news' : 'service',
        })),
      });
    });
  }

  async saveTemplate(who: AuthIdentity, input: unknown) {
    const parsed = emailTemplateSaveSchema.safeParse(input);
    if (!parsed.success)
      badField(
        String(parsed.error.issues[0]?.path[0] ?? 'form'),
        'Give the template a name, a subject (up to 150 characters) and a message.',
      );
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'email.templates');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('email-templates'))`;
      const prior = await tx.auditLog.findFirst({
        where: {
          action: 'email_template.saved',
          entityType: 'email-template-key',
          entityId: v.idempotencyKey,
        },
        select: { actorId: true, afterCiphertext: true },
      });
      if (prior) {
        if (prior.actorId !== who.user.id) throw new ForbiddenException();
        const saved = z
          .object({ id: z.string() })
          .safeParse(
            JSON.parse(decrypt(prior.afterCiphertext, 'audit') ?? '{}'),
          );
        return {
          id: saved.success ? saved.data.id : (v.id ?? ''),
          message: 'Template saved.',
        };
      }
      const clash = await tx.emailTemplate.findFirst({
        where: {
          archivedAt: null,
          forGroups: v.forGroups,
          name: { equals: v.name, mode: 'insensitive' },
          ...(v.id ? { id: { not: v.id } } : {}),
        },
        select: { id: true },
      });
      if (clash) badField('name', 'Another template already has this name.');
      let id = v.id;
      let before: unknown = null;
      if (v.id) {
        const current = await tx.emailTemplate.findUnique({
          where: { id: v.id },
        });
        if (!current || current.archivedAt)
          throw new NotFoundException('Template not found.');
        if (current.forGroups !== v.forGroups)
          badField('form', 'Reload the template before saving.');
        if (current.revision !== v.expectedRevision)
          throw new ConflictException(
            'Someone else changed this template. Reload it and try again.',
          );
        before = { name: current.name, subject: current.subject };
        await tx.emailTemplate.update({
          where: { id: v.id },
          data: {
            name: v.name,
            subject: v.subject,
            body: v.body,
            kind: v.kind,
            revision: { increment: 1 },
            updatedAt: new Date(),
            updatedById: who.user.id,
          },
        });
      } else {
        const last = await tx.emailTemplate.aggregate({
          _max: { position: true },
          where: { archivedAt: null, forGroups: v.forGroups },
        });
        id = (
          await tx.emailTemplate.create({
            data: {
              name: v.name,
              subject: v.subject,
              body: v.body,
              kind: v.kind,
              forGroups: v.forGroups,
              position: (last._max.position ?? 0) + 1,
              updatedById: who.user.id,
            },
          })
        ).id;
      }
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'email_template.saved',
          entityType: 'email-template-key',
          entityId: v.idempotencyKey,
          beforeCiphertext: before
            ? encryptPii(JSON.stringify(before), 'audit')
            : null,
          afterCiphertext: encryptPii(
            JSON.stringify({ id, name: v.name, subject: v.subject }),
            'audit',
          ),
        },
      });
      return { id: id ?? '', message: 'Template saved.' };
    });
  }

  async archiveTemplate(who: AuthIdentity, input: unknown) {
    const parsed = emailTemplateArchiveSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Reload and try again.');
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'email.templates');
      const current = await tx.emailTemplate.findUnique({
        where: { id: v.id },
      });
      if (!current) throw new NotFoundException('Template not found.');
      if (current.archivedAt) return { id: v.id, message: 'Template removed.' };
      if (current.revision !== v.expectedRevision)
        throw new ConflictException(
          'Someone else changed this template. Reload it and try again.',
        );
      await tx.emailTemplate.update({
        where: { id: v.id },
        data: {
          archivedAt: new Date(),
          revision: { increment: 1 },
          updatedById: who.user.id,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: 'email_template.removed',
          entityType: 'email-template',
          entityId: v.id,
          beforeCiphertext: encryptPii(
            JSON.stringify({ name: current.name }),
            'audit',
          ),
        },
      });
      return { id: v.id, message: 'Template removed.' };
    });
  }

  // Composing -------------------------------------------------------------
  async linkOptions(who: AuthIdentity, id: unknown) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email');
      const buyer = await this.buyer(tx, id);
      const invoices = await tx.invoice.findMany({
        where: { userId: buyer.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
        select: { id: true, number: true, totalKobo: true },
      });
      const lots = await tx.$queryRaw<
        { id: string; lot_number: string; title: string }[]
      >`
        SELECT l.id::text, l.lot_number, l.title
        FROM (SELECT lot_id, max(created_at) AS last_at FROM bids
              WHERE user_id = ${buyer.id}::uuid GROUP BY lot_id
              ORDER BY last_at DESC LIMIT 20) b
        JOIN lots l ON l.id = b.lot_id
        ORDER BY b.last_at DESC`;
      return buyerEmailLinkOptionsSchema.parse({
        invoices: invoices.map((i) => ({
          id: i.id,
          label: `Invoice ${i.number} · ${formatNaira(Number(i.totalKobo))}`,
        })),
        lots: lots.map((l) => ({
          id: l.id,
          label: `${l.lot_number} · ${l.title}`.slice(0, 120),
        })),
      });
    });
  }

  /** Placeholder values and the button for a draft, from the linked record. */
  private async compose(
    tx: Tx,
    buyer: { id: string; name: string },
    draft: z.output<typeof buyerEmailDraftSchema>,
  ) {
    const values: Partial<Record<EmailPlaceholder, string>> = {
      firstName: buyer.name.trim().split(/\s+/)[0],
    };
    let button: { label: string; url: string } | undefined;
    if (draft.link?.kind === 'invoice') {
      const invoice = await tx.invoice.findFirst({
        where: { id: draft.link.id, userId: buyer.id },
        select: {
          id: true,
          number: true,
          totalKobo: true,
          refundedKobo: true,
          fulfilment: {
            select: { slotAt: true, location: { select: { name: true } } },
          },
        },
      });
      if (!invoice)
        badField('link', 'Choose one of this buyer’s own invoices.');
      values.invoiceNumber = invoice.number;
      values.amount = formatNaira(
        Number(
          invoice.refundedKobo > 0n ? invoice.refundedKobo : invoice.totalKobo,
        ),
      );
      if (invoice.fulfilment) {
        values.hub = invoice.fulfilment.location.name;
        if (invoice.fulfilment.slotAt)
          values.pickupSlot = lagosSlot(invoice.fulfilment.slotAt);
      }
      button = {
        label: `View invoice ${invoice.number}`,
        url: buyerSiteUrl('/invoices/' + invoice.id),
      };
    } else if (draft.link?.kind === 'lot') {
      const lot = await tx.lot.findFirst({
        where: { id: draft.link.id },
        select: { id: true, lotNumber: true },
      });
      if (!lot) badField('link', 'That lot no longer exists.');
      button = {
        label: `View lot ${lot.lotNumber}`,
        url: buyerSiteUrl('/lots/' + lot.id),
      };
    }
    const subject = fillPlaceholders(draft.subject, values);
    const message = fillPlaceholders(draft.message, values);
    const missing = [...new Set([...subject.missing, ...message.missing])];
    const rendered = renderEmail({
      kind: 'service',
      subject: subject.text,
      firstName: values.firstName,
      message: message.text,
      ...(button ? { button } : {}),
      companyAddress: await companyFooter(tx),
    });
    return { rendered, missing };
  }

  async preview(who: AuthIdentity, id: unknown, input: unknown) {
    const parsed = buyerEmailDraftSchema.safeParse(input);
    if (!parsed.success)
      badField('form', 'Write a subject and a message to see the preview.');
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.email');
      const buyer = await this.buyer(tx, id);
      const { rendered, missing } = await this.compose(tx, buyer, parsed.data);
      const email = decrypt(buyer.emailCiphertext, 'email');
      return buyerEmailPreviewSchema.parse({
        subject: rendered.Subject,
        html: previewHtml(rendered.HTML),
        missing,
        to: access.permissions.includes('buyers.contact') ? email : null,
        reachable: !!email && buyer.emailStatus === 'ok',
      });
    });
  }

  async send(who: AuthIdentity, id: unknown, input: unknown) {
    const parsed = buyerEmailSendSchema.safeParse(input);
    if (!parsed.success)
      badField(
        String(parsed.error.issues[0]?.path[0] ?? 'form'),
        'Write a subject (up to 150 characters) and a message.',
      );
    const v = parsed.data;
    return this.db.$transaction(async (tx) => {
      const access = await this.access(tx, who, 'buyers.email');
      const buyer = await this.buyer(tx, id);
      const key = 'auction-ng/staff-email/' + v.idempotencyKey;
      // Same-key retries and the hourly limit are checked one at a time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'staff-email:' + who.user.id}))`;
      const prior = await tx.email.findUnique({
        where: { idempotencyKey: key },
        select: { id: true, status: true, sentById: true },
      });
      if (prior) {
        if (prior.sentById !== who.user.id) throw new ForbiddenException();
        return buyerEmailSentSchema.parse({
          id: prior.id,
          status: prior.status,
          message: v.test ? 'Test sent to you.' : 'Email sent.',
        });
      }
      const draft = buyerEmailDraftSchema.parse({
        templateId: v.templateId,
        subject: v.subject,
        message: v.message,
        link: v.link,
      });
      const { rendered, missing } = await this.compose(tx, buyer, draft);
      if (missing.length)
        badField(
          'message',
          `Fill in or remove: ${missing.map((m) => emailPlaceholderLabels[m]).join(', ')}. Link an invoice to fill invoice details.`,
        );
      const since = new Date(Date.now() - HOUR);
      let to: string | null;
      if (v.test) {
        to = decrypt(access.user.emailCiphertext, 'email');
        if (!to) badField('form', 'Your staff account has no email address.');
        const tests = await tx.email.count({
          where: {
            sentById: who.user.id,
            isTest: true,
            createdAt: { gt: since },
          },
        });
        if (tests >= BUYER_EMAIL_TEST_HOURLY_LIMIT)
          throw new HttpException(
            'You have sent 20 test emails in the last hour. Try again later.',
            429,
          );
      } else {
        to = decrypt(buyer.emailCiphertext, 'email');
        if (!to || buyer.emailStatus !== 'ok')
          throw new ConflictException(
            'This buyer’s email address is not reachable, so the email can’t be sent.',
          );
        const sent = await tx.email.count({
          where: {
            sentById: who.user.id,
            userId: buyer.id,
            isTest: false,
            createdAt: { gt: since },
          },
        });
        if (sent >= BUYER_EMAIL_HOURLY_LIMIT)
          throw new HttpException(
            `You have sent ${BUYER_EMAIL_HOURLY_LIMIT} emails to this buyer in the last hour. Try again later.`,
            429,
          );
      }
      const replyTo = emailReplyTo();
      const queued = await queueEmail(tx, {
        userId: v.test ? null : buyer.id,
        to,
        kind: 'service',
        templateKey: STAFF_EMAIL_TEMPLATE,
        sentById: who.user.id,
        isTest: v.test,
        content: {
          ...rendered,
          Subject: v.test ? '[Test] ' + rendered.Subject : rendered.Subject,
          ...(replyTo ? { ReplyTo: replyTo } : {}),
        },
        idempotencyKey: key,
      });
      await tx.auditLog.create({
        data: {
          actorId: who.user.id,
          action: v.test ? 'buyer.email_test_sent' : 'buyer.email_sent',
          entityType: 'buyer',
          entityId: buyer.id,
          afterCiphertext: encryptPii(
            JSON.stringify({
              emailId: queued.id,
              templateId: v.templateId ?? null,
              link: v.link ?? null,
            }),
            'audit',
          ),
        },
      });
      if (!v.test) await signalBuyerChanged(tx, buyer.id, 'email:' + queued.id);
      return buyerEmailSentSchema.parse({
        id: queued.id,
        status: queued.status,
        message: v.test
          ? 'Test sent to your email.'
          : 'Email sent. A copy is on the Emails tab.',
      });
    });
  }

  /** One logged email exactly as sent. */
  async view(who: AuthIdentity, id: unknown, emailId: unknown) {
    const parsedEmail = uuid.safeParse(emailId);
    if (!parsedEmail.success) throw new NotFoundException('Email not found.');
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'buyers.email');
      const buyer = await this.buyer(tx, id);
      const row = await tx.email.findFirst({
        where: { id: parsedEmail.data, userId: buyer.id, isTest: false },
        include: { sentBy: { select: { name: true } } },
      });
      if (!row) throw new NotFoundException('Email not found.');
      let content: { Subject: string; HTML: string };
      try {
        content = readEmailContent(row);
      } catch {
        throw new NotFoundException('This email can’t be shown.');
      }
      return buyerEmailViewSchema.parse({
        id: row.id,
        subject: content.Subject,
        html: previewHtml(content.HTML),
        kind: row.kind === 'news' ? 'news' : 'service',
        status: row.status,
        sentBy: row.sentBy?.name ?? null,
        createdAt: row.createdAt.toISOString(),
        deliveredAt: row.deliveredAt?.toISOString() ?? null,
        openedAt: row.openedAt?.toISOString() ?? null,
        clickedAt: row.clickedAt?.toISOString() ?? null,
        bouncedAt: row.bouncedAt?.toISOString() ?? null,
      });
    });
  }
}
