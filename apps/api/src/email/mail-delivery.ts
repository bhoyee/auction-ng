import nodemailer from 'nodemailer';
import { z } from 'zod';
import { emailLogoAttachments, inlineEmailLogo } from './branding';

// ReplyTo lets a recipient answer someone other than the sender (the contact
// form replies go to the person who wrote in).
export type EmailMessage = {
  Subject: string;
  Text: string;
  HTML: string;
  ReplyTo?: string;
  // Files sent with the email (scheduled reports, 2026-12-11).
  Attachments?: readonly EmailAttachment[];
};
export type EmailAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
};
const attachmentName = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9 ._()-]+$/);
// Tracking details for the email log (2026-12-01): our own Message-ID and a
// tag let Brevo's delivery webhooks find the logged email; List-Unsubscribe
// headers give "news and offers" Gmail's one-click unsubscribe.
export type SendOptions = {
  messageId?: string;
  tag?: string;
  listUnsubscribe?: string;
};
export type SendResult = { messageId?: string };
export interface MailDelivery {
  send(
    to: string,
    message: EmailMessage,
    idempotencyKey?: string,
    options?: SendOptions,
  ): Promise<SendResult | void>;
}
const headerValue = z
  .string()
  .max(900)
  .regex(/^[^\r\n\0]+$/);
export function trackingHeaders(options: SendOptions = {}) {
  const headers: Record<string, string> = {};
  if (options.tag) headers['X-Mailin-Tag'] = headerValue.parse(options.tag);
  if (options.listUnsubscribe) {
    headers['List-Unsubscribe'] =
      '<' + z.url().pipe(headerValue).parse(options.listUnsubscribe) + '>';
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  return headers;
}
export function isReservedRecipient(email: string) {
  return /\.(test|invalid)$/i.test(email);
}

export class MailpitDelivery implements MailDelivery {
  private readonly origin: URL;
  constructor(
    url: string,
    private readonly sender = 'login@auction-ng.test',
  ) {
    this.origin = new URL(url);
    if (
      this.origin.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', 'mailpit'].includes(this.origin.hostname) ||
      this.origin.username ||
      this.origin.password
    )
      throw new Error('The development inbox must be a local Mailpit service.');
  }
  async send(
    to: string,
    message: EmailMessage,
    _idempotencyKey?: string,
    options: SendOptions = {},
  ): Promise<SendResult> {
    const headers = trackingHeaders(options);
    const response = await fetch(new URL('/api/v1/send', this.origin), {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(message.Attachments?.length ? 20000 : 5000),
      body: JSON.stringify({
        From: { Email: this.sender, Name: 'GiddyDeal' },
        To: [{ Email: z.email().parse(to) }],
        Subject: message.Subject,
        Text: message.Text,
        HTML: inlineEmailLogo(message.HTML),
        ...(message.Attachments?.length
          ? {
              Attachments: message.Attachments.map((a) => ({
                Filename: attachmentName.parse(a.filename),
                ContentType: a.contentType,
                Content: a.content.toString('base64'),
              })),
            }
          : {}),
        ...(message.ReplyTo
          ? { ReplyTo: [{ Email: z.email().parse(message.ReplyTo) }] }
          : {}),
        ...(Object.keys(headers).length ? { Headers: headers } : {}),
      }),
    });
    if (!response.ok) throw new Error('Development email delivery failed.');
    const body = z.object({ ID: z.string().max(200).optional() }).safeParse(
      await Promise.resolve()
        .then(() => response.json())
        .catch(() => ({})),
    );
    return {
      messageId:
        options.messageId ??
        (body.success && body.data.ID ? 'mailpit:' + body.data.ID : undefined),
    };
  }
}

const smtpSchema = z.object({
  SMTP_HOST: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9.-]+$/)
    .min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  SMTP_SECURITY: z.enum(['TLS', 'STARTTLS', 'SSL', 'SMTPS']),
  SMTP_AUTH: z.enum(['true', 'false']),
  SMTP_USERNAME: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  SMTP_FROM_EMAIL: z.email(),
  SMTP_FROM_NAME: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\r\n\0]+$/),
});

export class SmtpDelivery implements MailDelivery {
  private readonly transport: ReturnType<typeof nodemailer.createTransport>;
  private readonly from: { address: string; name: string };
  constructor(env: NodeJS.ProcessEnv) {
    const parsed = smtpSchema.safeParse(env);
    if (!parsed.success)
      throw new Error('SMTP settings are incomplete or invalid.');
    const config = parsed.data;
    if (isReservedRecipient(config.SMTP_FROM_EMAIL))
      throw new Error('SMTP requires a real sender domain.');
    const secure = ['SSL', 'SMTPS'].includes(config.SMTP_SECURITY);
    const pass =
      config.SMTP_PASSWORD ||
      (config.SMTP_HOST === 'smtp.resend.com'
        ? config.RESEND_API_KEY
        : undefined);
    if (config.SMTP_AUTH === 'true' && (!config.SMTP_USERNAME || !pass))
      throw new Error('SMTP authentication requires a username and password.');
    if (
      (!secure && [465, 2465].includes(config.SMTP_PORT)) ||
      (secure && [587, 2587, 25].includes(config.SMTP_PORT))
    )
      throw new Error('SMTP port and security mode do not match.');
    this.from = {
      address: config.SMTP_FROM_EMAIL,
      name: config.SMTP_FROM_NAME,
    };
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure,
      requireTLS: !secure,
      tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
      ...(config.SMTP_AUTH === 'true'
        ? { auth: { user: config.SMTP_USERNAME, pass } }
        : {}),
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }
  async send(
    to: string,
    message: EmailMessage,
    idempotencyKey?: string,
    options: SendOptions = {},
  ): Promise<SendResult> {
    try {
      const recipient = z.email().parse(to);
      if (isReservedRecipient(recipient))
        throw new Error('Reserved recipient.');
      const headers: Record<string, string> = trackingHeaders(options);
      if (idempotencyKey) headers['Resend-Idempotency-Key'] = idempotencyKey;
      const result = await this.transport.sendMail({
        from: this.from,
        to: recipient,
        subject: message.Subject,
        text: message.Text,
        html: message.HTML,
        attachments: [
          ...emailLogoAttachments(message.HTML),
          ...(message.Attachments ?? []).map((a) => ({
            filename: attachmentName.parse(a.filename),
            content: a.content,
            contentType: a.contentType,
          })),
        ],
        ...(message.ReplyTo
          ? { replyTo: z.email().parse(message.ReplyTo) }
          : {}),
        ...(options.messageId
          ? { messageId: headerValue.parse(options.messageId) }
          : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
      });
      if (result.rejected?.length || !result.accepted?.length)
        throw new Error('Recipient not accepted.');
      return {
        messageId:
          typeof result.messageId === 'string'
            ? result.messageId.slice(0, 255)
            : options.messageId,
      };
    } catch (error) {
      // SMTP errors may contain credentials, recipients or message content,
      // so only the reply class is kept: 5xx means retrying will not help.
      const code =
        error && typeof error === 'object' && 'responseCode' in error
          ? Number(error.responseCode)
          : undefined;
      throw new EmailDeliveryError(
        'Email delivery failed. Check SMTP configuration.',
        !(code && code >= 500 && code < 600),
      );
    }
  }
}
/** `temporary` is false when the provider refused the email for good. */
export class EmailDeliveryError extends Error {
  constructor(
    message: string,
    readonly temporary = true,
  ) {
    super(message);
  }
}

export function createMailDelivery(
  mode = process.env.AUTH_MODE,
  env: NodeJS.ProcessEnv = process.env,
  localSender = 'login@auction-ng.test',
): MailDelivery | undefined {
  if (mode === 'local')
    return new MailpitDelivery(
      env.MAILPIT_URL ?? 'http://localhost:8025',
      localSender,
    );
  if (mode === 'smtp') return new SmtpDelivery(env);
  return undefined;
}
