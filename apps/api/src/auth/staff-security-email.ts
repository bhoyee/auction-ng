import { z } from 'zod';
import { signInLockLength, signInLockRules } from '@auction-ng/shared';
import { EMAIL_BRAND_HEADER } from '../email/branding';
import { encryptPii, hashPii } from '../security/pii';
import type { LedgerService } from '../ledger/ledger-service';
import { escape, staffOrigin } from '../staff-admin/staff-invite-email';

type Tx = Parameters<Parameters<LedgerService['db']['$transaction']>[0]>[0];

// Staff sign-in security emails (2026-12-12): account locked, sign-in from a
// new device, and password reset links.
export const STAFF_SECURITY_TEMPLATE = 'staff-security-v1';

export const staffSecurityMailSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('locked'),
      name: z.string().trim().min(1).max(120),
      until: z.iso.datetime(),
      // Emails queued before 2026-12-16 don't say.
      lockMs: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('new-device'),
      name: z.string().trim().min(1).max(120),
      device: z.string().trim().min(1).max(80),
      address: z.string().trim().min(1).max(48),
      at: z.iso.datetime(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('password-reset'),
      name: z.string().trim().min(1).max(120),
      token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: z.iso.datetime(),
      requestedBy: z.string().trim().min(1).max(120).nullable(),
    })
    .strict(),
]);
export type StaffSecurityMail = z.infer<typeof staffSecurityMailSchema>;

/** A reset email goes only while its link still works. */
export async function staffResetStillValid(
  tx: Tx,
  mail: StaffSecurityMail,
): Promise<boolean> {
  if (mail.kind !== 'password-reset') return true;
  const row = await tx.staffPasswordReset.findUnique({
    where: { tokenHash: hashPii(mail.token, 'staff-password-reset') },
    select: { usedAt: true, expiresAt: true, attempts: true },
  });
  return !!row && !row.usedAt && row.expiresAt > new Date() && row.attempts < 5;
}

/** What is kept once sent: never the reset link. */
export function staffSecurityKept(mail: StaffSecurityMail) {
  if (mail.kind !== 'password-reset') return mail;
  const { token, ...kept } = mail;
  void token;
  return kept;
}

export const lagos = (iso: string) =>
  new Date(iso).toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }) + ' WAT';

export function securityLayout(input: {
  heading: string;
  first: string;
  paragraphs: string[];
  action?: { label: string; href: string };
  note: string;
  /** Shown in the header and footer of staff emails. */
  staff?: boolean;
}) {
  const staff = input.staff ?? true;
  const safety =
    'GiddyDeal staff will never ask for your password or verification codes.';
  const button = input.action
    ? `<p style="margin:28px 0"><a href="${escape(input.action.href)}" style="display:inline-block;background:#1c2a6b;color:white;text-decoration:none;border-radius:8px;padding:15px 24px;font-weight:bold">${escape(input.action.label)}</a></p><p style="font-size:13px;line-height:1.7;color:#556074;margin:0 0 12px;overflow-wrap:anywhere">If the button doesn’t work, copy this address into your browser:<br><a href="${escape(input.action.href)}" style="color:#1c2a6b">${escape(input.action.href)}</a></p>`
    : '';
  const body = input.paragraphs
    .map(
      (p) =>
        `<p style="font-size:16px;line-height:1.7;margin:0 0 12px">${escape(p)}</p>`,
    )
    .join('');
  return {
    Text: [
      `Hello ${input.first},`,
      ...input.paragraphs,
      ...(input.action ? [`${input.action.label}:\n${input.action.href}`] : []),
      input.note,
      safety,
      'GiddyDeal',
    ].join('\n\n'),
    HTML: `<!doctype html><html lang="en"><body style="margin:0;background:#f5f6f8;color:#151a30;font-family:Arial,sans-serif"><table role="presentation" style="width:100%;padding:32px 16px"><tr><td align="center"><table role="presentation" style="max-width:560px;width:100%;background:white;border:1px solid #e3e6ec;border-radius:12px"><tr><td>${staff ? EMAIL_BRAND_HEADER.replace('Bid. Win. Save.', 'Staff workspace') : EMAIL_BRAND_HEADER}</td></tr><tr><td style="padding:32px"><h1 style="font-size:26px;line-height:1.3;margin-top:0">${escape(input.heading)}</h1><p style="font-size:16px;line-height:1.7;margin:0 0 12px">Hello ${escape(input.first)},</p>${body}${button}<p style="font-size:14px;line-height:1.7;color:#556074;margin:0">${escape(input.note)}</p></td></tr><tr><td style="padding:20px 32px;border-top:1px solid #e3e6ec;color:#556074;font-size:12px;line-height:1.6">${escape(safety)}<br>${staff ? 'GiddyDeal · Staff workspace' : 'GiddyDeal'}</td></tr></table></td></tr></table></body></html>`,
  };
}

export function staffSecurityEmail(input: unknown) {
  const mail = staffSecurityMailSchema.parse(input);
  const first = mail.name.split(/\s+/)[0] ?? mail.name;
  const forgot = new URL('/?forgot=1', staffOrigin()).href;
  if (mail.kind === 'locked')
    return {
      Subject: `Your GiddyDeal staff account is locked for ${signInLockLength(mail.lockMs ?? signInLockRules.locksMs[0])}`,
      ...securityLayout({
        heading: 'Your staff account is locked',
        first,
        paragraphs: [
          'Someone entered the wrong password or code for your staff account 5 times in a row, so we locked it.',
          `You can sign in again after ${lagos(mail.until)}, or ask an administrator to unlock it sooner. Resetting your password also unlocks it.`,
        ],
        action: { label: 'Reset your password', href: forgot },
        note: 'If this wasn’t you, reset your password now and tell your administrator.',
      }),
    };
  if (mail.kind === 'new-device')
    return {
      Subject: 'New sign-in to your GiddyDeal staff account',
      ...securityLayout({
        heading: 'New sign-in to your staff account',
        first,
        paragraphs: [
          `Your staff account was signed in on ${mail.device} (address ${mail.address}) on ${lagos(mail.at)}.`,
          'If this was you, there’s nothing to do.',
        ],
        action: { label: 'Reset your password', href: forgot },
        note: 'If this wasn’t you, reset your password now and tell your administrator. Resetting signs you out everywhere.',
      }),
    };
  const link = new URL('/reset-password#' + mail.token, staffOrigin()).href;
  return {
    Subject: 'Reset your GiddyDeal staff password',
    ...securityLayout({
      heading: 'Reset your staff password',
      first,
      paragraphs: [
        mail.requestedBy
          ? `${mail.requestedBy} sent you a link to set a new password for your staff account.`
          : 'We got a request to reset the password for your staff account.',
        `The link works once and expires at ${lagos(mail.expiresAt)}. Setting a new password signs you out on every device.`,
      ],
      action: { label: 'Set a new password', href: link },
      note: 'If you didn’t ask for this, you can ignore this email: your password stays the same.',
    }),
  };
}

/** Queue a staff security email in the same transaction as the event. */
export async function queueStaffSecurityEmail(
  tx: Tx,
  user: { id: string; emailCiphertext: Uint8Array | null },
  message: StaffSecurityMail,
  reference: string,
) {
  if (!user.emailCiphertext) return;
  await tx.notification.create({
    data: {
      userId: user.id,
      channel: 'email',
      template: STAFF_SECURITY_TEMPLATE,
      reference,
      payloadCiphertext: encryptPii(
        JSON.stringify({
          emailCiphertext: Buffer.from(user.emailCiphertext).toString('base64'),
          message: staffSecurityMailSchema.parse(message),
        }),
        'notification',
      ),
    },
  });
}
