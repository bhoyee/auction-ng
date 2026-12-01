import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  type EmailKind,
  type EmailTheme,
  renderBuyerEmail,
  type BuyerEmailInput,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii, hashPii } from '../security/pii';
import { buyerSiteUrl } from '../payments/payment-return-url';
import brand from './brand.generated.json';
import {
  createMailDelivery,
  EmailDeliveryError,
  isReservedRecipient,
  type EmailMessage,
  type MailDelivery,
  type SendOptions,
} from './mail-delivery';

// The email service (owner decisions 2026-12-01). Every email a person gets
// is logged in `emails`, whether it was sent straight away by an automatic
// notification or queued (staff emails, group emails) and sent by the email
// worker. Addresses that hard-bounced or complained are never sent to again,
// and news and offers go only to buyers who said yes.

type Tx = Prisma.TransactionClient;
type Db = LedgerService['db'];

export const emailTheme: EmailTheme = {
  colors: brand.colors,
  radius: brand.radius,
  logoSrc: 'cid:' + brand.logo.cid,
};

export function renderEmail(input: BuyerEmailInput) {
  return renderBuyerEmail(input, emailTheme);
}
/**
 * The logo travels as an attachment (cid:) in real emails. Staff previews
 * show it inline instead so the page looks exactly like the inbox.
 */
export function previewHtml(html: string) {
  return html.replaceAll(
    'cid:' + brand.logo.cid,
    `data:${brand.logo.contentType};base64,${brand.logo.base64}`,
  );
}
/**
 * The footer line "Company name · address", from Settings › Company details
 * (owner, 2026-12-01), so staff keep it up to date without a deploy.
 */
export async function companyFooter(tx: Pick<Tx, 'companyDetails'>) {
  const row = await tx.companyDetails.findUnique({ where: { id: 1 } });
  const details = z
    .object({
      name: z.string().max(120).optional(),
      address: z.string().max(240).optional(),
      rcNumber: z.string().max(40).optional(),
    })
    .safeParse(row?.details ?? {});
  if (!details.success) return undefined;
  const parts = [
    details.data.name?.trim(),
    details.data.rcNumber?.trim() ? 'RC ' + details.data.rcNumber.trim() : '',
    details.data.address?.trim(),
  ]
    .map((part) => part?.replace(/,?\s*[\r\n]+\s*/g, ', ') ?? '')
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}
/** Replies to buyer emails go to the support inbox (owner, 2026-12-01). */
export function emailReplyTo() {
  const value =
    process.env.EMAIL_REPLY_TO?.trim() || process.env.SUPPORT_EMAIL?.trim();
  return value && z.email().safeParse(value).success ? value : undefined;
}

export function emailAddressHash(email: string) {
  return hashPii(email.trim().toLowerCase(), 'email');
}

/** Unsubscribe links work without signing in, so they carry a signed token. */
export function unsubscribeToken(userId: string) {
  z.uuid().parse(userId);
  return userId + '.' + hashPii(userId, 'email-unsubscribe').slice(0, 40);
}
export function verifyUnsubscribeToken(token: string) {
  const [userId, signature] = token.split('.');
  if (!userId || !signature || !z.uuid().safeParse(userId).success)
    return undefined;
  const expected = Buffer.from(unsubscribeToken(userId).split('.')[1] ?? '');
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual)
    ? userId
    : undefined;
}
export function unsubscribePageUrl(userId: string) {
  const url = new URL(buyerSiteUrl('/unsubscribe'));
  url.searchParams.set('t', unsubscribeToken(userId));
  return url.href;
}
/** Gmail's one-click unsubscribe posts here (RFC 8058). */
export function unsubscribeOneClickUrl(userId: string) {
  const url = new URL(buyerSiteUrl('/api/unsubscribe'));
  url.searchParams.set('t', unsubscribeToken(userId));
  return url.href;
}

export type SuppressedReason =
  'not_reachable' | 'no_news' | 'suspended' | 'reserved';

/** Why an email must not go to this person now, or undefined if it may. */
export async function suppressionReason(
  tx: Tx,
  userId: string | null,
  kind: EmailKind,
  to: string,
): Promise<SuppressedReason | undefined> {
  if (process.env.AUTH_MODE === 'smtp' && isReservedRecipient(to))
    return 'reserved';
  if (!userId) return undefined;
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { emailStatus: true, marketingOptIn: true, status: true },
  });
  if (!user) return undefined;
  if (user.emailStatus !== 'ok') return 'not_reachable';
  if (kind === 'news') {
    if (!user.marketingOptIn) return 'no_news';
    if (user.status !== 'active') return 'suspended';
  }
  return undefined;
}

function messageIdFor(emailId: string) {
  const from = process.env.SMTP_FROM_EMAIL ?? '';
  const domain = /@([a-zA-Z0-9.-]+)$/.exec(from)?.[1] ?? 'giddydeal.ng';
  return `<${emailId}@${domain}>`;
}
export function emailTag(emailId: string) {
  return 'gd-' + emailId;
}
export function sendOptionsFor(
  emailId: string,
  kind: EmailKind,
  userId: string | null,
): SendOptions {
  return {
    messageId: messageIdFor(emailId),
    tag: emailTag(emailId),
    ...(kind === 'news' && userId
      ? { listUnsubscribe: unsubscribeOneClickUrl(userId) }
      : {}),
  };
}

type LogInput = {
  userId: string | null;
  to: string;
  kind: EmailKind;
  content: EmailMessage;
  templateKey?: string;
  notificationId?: string;
  campaignId?: string;
  sentById?: string;
  isTest?: boolean;
  idempotencyKey: string;
};
function logData(id: string, input: LogInput) {
  return {
    id,
    userId: input.userId,
    recipientCiphertext: encryptPii(input.to, 'email'),
    recipientHash: emailAddressHash(input.to),
    kind: input.kind,
    templateKey: input.templateKey ?? null,
    notificationId: input.notificationId ?? null,
    campaignId: input.campaignId ?? null,
    sentById: input.sentById ?? null,
    isTest: input.isTest ?? false,
    subjectCiphertext: encryptPii(input.content.Subject, 'email-content'),
    contentCiphertext: encryptPii(
      JSON.stringify(input.content),
      'email-content',
    ),
    idempotencyKey: input.idempotencyKey,
  };
}
export function readEmailContent(row: {
  contentCiphertext: Uint8Array;
}): EmailMessage {
  return z
    .object({
      Subject: z.string(),
      Text: z.string(),
      HTML: z.string(),
      ReplyTo: z.string().optional(),
    })
    .parse(
      JSON.parse(
        decryptPii(Buffer.from(row.contentCiphertext), 'email-content'),
      ),
    );
}

/**
 * Queues an email for the email worker. Retrying with the same idempotency
 * key returns the email already queued instead of adding a second one.
 */
export async function queueEmail(tx: Tx, input: LogInput) {
  const existing = await tx.email.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { id: true, status: true },
  });
  if (existing) return { ...existing, created: false };
  const id = randomUUID();
  const reason = await suppressionReason(
    tx,
    input.userId,
    input.kind,
    input.to,
  );
  await tx.email.create({
    data: {
      ...logData(id, input),
      ...(reason ? { status: 'suppressed', suppressedReason: reason } : {}),
    },
  });
  return { id, status: reason ? 'suppressed' : 'queued', created: true };
}

/**
 * Sends one automatic email straight away and logs it, inside the caller's
 * transaction. Returns false (and logs why) when the address must not get it.
 */
export async function sendLogged(
  tx: Tx,
  delivery: MailDelivery,
  input: Omit<LogInput, 'idempotencyKey'> & { idempotencyKey: string },
) {
  const id = randomUUID();
  const reason = await suppressionReason(
    tx,
    input.userId,
    input.kind,
    input.to,
  );
  if (reason) {
    await tx.email.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      create: {
        ...logData(id, input),
        status: 'suppressed',
        suppressedReason: reason,
      },
      update: {},
    });
    return false;
  }
  const result = await delivery.send(
    input.to,
    input.content,
    input.idempotencyKey,
    sendOptionsFor(id, input.kind, input.userId),
  );
  const now = new Date();
  await tx.email.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    create: {
      ...logData(id, input),
      status: 'sent',
      sentAt: now,
      attempts: 1,
      providerMessageId: result?.messageId?.slice(0, 255) ?? null,
    },
    update: {},
  });
  return true;
}

const RETRY_LIMIT = 8;
function retryDelayMs(attempts: number) {
  return Math.min(60 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));
}

/** Sends queued emails. Run by the email worker every few seconds. */
export class EmailSender {
  constructor(
    private readonly db: Db,
    private readonly delivery: MailDelivery | undefined = createMailDelivery(
      process.env.AUTH_MODE,
      process.env,
      'hello@giddydeal.test',
    ),
    private readonly perRun = sendRatePerRun(),
  ) {}

  async run() {
    if (!this.delivery) return { sent: 0, failed: 0, suppressed: 0 };
    // Claim a batch first and send outside the claim, so network time never
    // holds row locks. A crashed run's claim expires and is picked up again.
    const claimed = await this.db.$queryRaw<{ id: string }[]>`
      UPDATE emails SET status = 'sending', attempts = attempts + 1,
        lease_until = now() + interval '2 minutes'
      WHERE id IN (
        SELECT id FROM emails
        WHERE (status = 'queued' OR (status = 'sending' AND lease_until < now()))
          AND next_attempt_at <= now()
        ORDER BY next_attempt_at, id
        LIMIT ${this.perRun}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    const report = { sent: 0, failed: 0, suppressed: 0 };
    for (const { id } of claimed) {
      const outcome = await this.sendOne(id);
      report[outcome] += 1;
    }
    return report;
  }

  private async sendOne(id: string): Promise<'sent' | 'failed' | 'suppressed'> {
    const row = await this.db.email.findUniqueOrThrow({ where: { id } });
    const to = decryptPii(Buffer.from(row.recipientCiphertext), 'email');
    const kind = row.kind === 'news' ? 'news' : 'service';
    const reason = await this.db.$transaction((tx) =>
      suppressionReason(tx, row.userId, kind, to),
    );
    if (reason) {
      await this.db.email.updateMany({
        where: { id, status: 'sending' },
        data: {
          status: 'suppressed',
          suppressedReason: reason,
          leaseUntil: null,
        },
      });
      return 'suppressed';
    }
    try {
      const result = await this.delivery?.send(
        to,
        readEmailContent(row),
        'giddydeal/email/' + id,
        sendOptionsFor(id, kind, row.userId),
      );
      await this.db.email.updateMany({
        where: { id, status: 'sending' },
        data: {
          status: 'sent',
          sentAt: new Date(),
          leaseUntil: null,
          providerMessageId: result?.messageId?.slice(0, 255) ?? null,
        },
      });
      return 'sent';
    } catch (error) {
      const temporary =
        !(error instanceof EmailDeliveryError) || error.temporary;
      const retry = temporary && row.attempts < RETRY_LIMIT;
      await this.db.email.updateMany({
        where: { id, status: 'sending' },
        data: retry
          ? {
              status: 'queued',
              leaseUntil: null,
              nextAttemptAt: new Date(Date.now() + retryDelayMs(row.attempts)),
            }
          : { status: 'failed', leaseUntil: null },
      });
      return 'failed';
    }
  }
}

/** Emails per worker run (every 10 seconds), from a per-minute limit. */
export function sendRatePerRun() {
  const perMinute = Number(process.env.EMAIL_SEND_PER_MINUTE ?? 300);
  return Number.isSafeInteger(perMinute) && perMinute > 0
    ? Math.max(1, Math.min(500, Math.floor(perMinute / 6)))
    : 50;
}

/** Brevo transactional webhook events (single or batched). */
const brevoEventSchema = z
  .object({
    event: z.string().max(40),
    'message-id': z.string().max(400).optional(),
    tag: z.string().max(400).optional(),
    tags: z.array(z.string().max(400)).max(20).optional(),
    date: z.string().max(60).optional(),
    ts_event: z.number().optional(),
  })
  .passthrough();
export const brevoWebhookBodySchema = z.union([
  brevoEventSchema,
  z.array(brevoEventSchema).max(500),
]);

const TAG = /^gd-([0-9a-f-]{36})$/i;
function eventTime(event: z.infer<typeof brevoEventSchema>) {
  const when =
    typeof event.ts_event === 'number'
      ? new Date(event.ts_event * 1000)
      : event.date
        ? new Date(event.date)
        : new Date();
  return Number.isNaN(when.getTime()) ? new Date() : when;
}

/**
 * Applies Brevo delivery events. Statuses only move forward; a hard bounce
 * or spam complaint marks the person's address as not reachable.
 */
export async function applyBrevoEvents(
  db: Db,
  body: z.infer<typeof brevoWebhookBodySchema>,
) {
  const events = Array.isArray(body) ? body : [body];
  let applied = 0;
  for (const event of events) {
    const tagged = [event.tag, ...(event.tags ?? [])]
      .map((tag) => (tag ? TAG.exec(tag)?.[1] : undefined))
      .find(Boolean);
    const row = tagged
      ? await db.email.findUnique({ where: { id: tagged.toLowerCase() } })
      : event['message-id']
        ? await db.email.findUnique({
            where: { providerMessageId: event['message-id'].slice(0, 255) },
          })
        : null;
    if (!row) continue;
    const at = eventTime(event);
    const name = event.event.toLowerCase();
    await db.$transaction(async (tx) => {
      if (name === 'delivered')
        await tx.$executeRaw`UPDATE emails SET delivered_at = COALESCE(delivered_at, ${at}),
          status = CASE WHEN status IN ('queued','sending','sent') THEN 'delivered' ELSE status END
          WHERE id = ${row.id}::uuid`;
      else if (/^(unique_)?(proxy_)?open(ed)?$/.test(name))
        await tx.$executeRaw`UPDATE emails SET opened_at = COALESCE(opened_at, ${at}),
          delivered_at = COALESCE(delivered_at, ${at}),
          status = CASE WHEN status IN ('sent','delivered') THEN 'opened' ELSE status END
          WHERE id = ${row.id}::uuid`;
      else if (name === 'click')
        await tx.$executeRaw`UPDATE emails SET clicked_at = COALESCE(clicked_at, ${at}),
          opened_at = COALESCE(opened_at, ${at}),
          delivered_at = COALESCE(delivered_at, ${at}),
          status = CASE WHEN status IN ('sent','delivered','opened') THEN 'clicked' ELSE status END
          WHERE id = ${row.id}::uuid`;
      else if (['hard_bounce', 'invalid_email', 'blocked'].includes(name)) {
        await tx.$executeRaw`UPDATE emails SET bounced_at = COALESCE(bounced_at, ${at}),
          status = CASE WHEN status = 'complained' THEN status ELSE 'bounced' END
          WHERE id = ${row.id}::uuid`;
        await markAddress(tx, row, 'bounced', at);
      } else if (name === 'spam') {
        await tx.$executeRaw`UPDATE emails SET complained_at = COALESCE(complained_at, ${at}),
          status = 'complained' WHERE id = ${row.id}::uuid`;
        await markAddress(tx, row, 'complained', at);
      } else if (name === 'unsubscribed' && row.userId && !row.isTest)
        await tx.user.updateMany({
          where: { id: row.userId, marketingOptIn: true },
          data: { marketingOptIn: false, marketingOptInAt: at },
        });
      else return;
      applied += 1;
    });
  }
  return { received: events.length, applied };
}
async function markAddress(
  tx: Tx,
  row: { userId: string | null; recipientHash: string; isTest: boolean },
  status: 'bounced' | 'complained',
  at: Date,
) {
  if (!row.userId || row.isTest) return;
  // Only the address the email went to: a later change of address is not
  // marked by an old email's bounce.
  await tx.user.updateMany({
    where: {
      id: row.userId,
      emailHash: row.recipientHash,
      ...(status === 'bounced' ? { emailStatus: 'ok' } : {}),
    },
    data: {
      emailStatus: status,
      emailStatusAt: at,
      ...(status === 'complained'
        ? { marketingOptIn: false, marketingOptInAt: at }
        : {}),
    },
  });
}

/** Switches news and offers off from an unsubscribe link (no sign-in). */
export async function unsubscribe(db: Db, token: string) {
  const userId = verifyUnsubscribeToken(token);
  if (!userId) return false;
  await db.user.updateMany({
    where: { id: userId, marketingOptIn: true },
    data: { marketingOptIn: false, marketingOptInAt: new Date() },
  });
  return true;
}
