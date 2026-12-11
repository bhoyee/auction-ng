import type { EmailAttachment, EmailMessage } from '../../email/mail-delivery';
import { EMAIL_BRAND_HEADER } from '../../email/branding';

// The scheduled report email (Reports part 4, 2026-12-11): the headline
// numbers in the body, the files attached, and a link to the live report for
// admins. Added addresses get no staff link, only a way to stop the emails.

export type ReportEmailInput = {
  title: string;
  period: string;
  description: string;
  kpis: { label: string; value: string; change: string; note: string | null }[];
  attachments: EmailAttachment[];
  /** Files left out because they were too big to attach. */
  tooBig: string[];
  /** Admin recipients: the report path in the staff portal. */
  reportPath: string | null;
  /** Added addresses: the one-click stop link. */
  unsubscribeUrl: string | null;
  isTest: boolean;
};

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c] ?? c,
  );

export function staffOrigin() {
  const origin = new URL(
    (process.env.STAFF_WEB_ORIGINS ?? 'http://localhost:3301')
      .split(',')[0]
      ?.trim() ?? '',
  );
  if (
    origin.username ||
    origin.password ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(origin.hostname))
    )
  )
    throw Error('Configure the staff website origin.');
  return origin;
}

export function reportEmail(v: ReportEmailInput): EmailMessage {
  const href = v.reportPath ? new URL(v.reportPath, staffOrigin()).href : null;
  const subject = `${v.isTest ? 'Test: ' : ''}${v.title} · ${v.period}`;
  const files = v.attachments.map((a) => a.filename);
  const fileLine = files.length
    ? `Attached: ${files.join(', ')}.`
    : 'No file is attached to this email.';
  const bigLine = v.tooBig.length
    ? `${v.tooBig.join(', ')} ${v.tooBig.length === 1 ? 'was' : 'were'} too large to attach.${href ? ' Open the report in GiddyDeal to see it.' : ''}`
    : '';
  const kpiText = v.kpis
    .map(
      (k) =>
        `${k.label}: ${k.value}${k.change ? ` (${k.change} vs the period before)` : ''}`,
    )
    .join('\n');
  const text = [
    v.isTest ? 'This is a test send.' : '',
    `${v.title}`,
    `${v.period} · ${v.description}`,
    '',
    kpiText,
    '',
    fileLine,
    bigLine,
    href ? `Open the report in GiddyDeal:\n${href}` : '',
    v.unsubscribeUrl
      ? `An admin added this address. To stop getting this report:\n${v.unsubscribeUrl}`
      : 'You get this report because you are a GiddyDeal admin.',
    'GiddyDeal',
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');

  const rows = v.kpis
    .map(
      (k) =>
        `<tr><td style="padding:12px 0;border-bottom:1px solid #e3e6ec;font-size:15px;color:#556074">${escape(k.label)}</td><td style="padding:12px 0;border-bottom:1px solid #e3e6ec;font-size:18px;font-weight:bold;text-align:right;font-variant-numeric:tabular-nums">${escape(k.value)}</td><td style="padding:12px 0 12px 12px;border-bottom:1px solid #e3e6ec;font-size:13px;color:#556074;text-align:right;white-space:nowrap">${escape(k.change)}</td></tr>`,
    )
    .join('');
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#f5f6f8;color:#151a30;font-family:Arial,sans-serif"><table role="presentation" style="width:100%;padding:32px 16px"><tr><td align="center"><table role="presentation" style="max-width:560px;width:100%;background:white;border:1px solid #e3e6ec;border-radius:12px"><tr><td>${EMAIL_BRAND_HEADER.replace('Bid. Win. Save.', 'Reports')}</td></tr><tr><td style="padding:32px">${v.isTest ? '<p style="margin:0 0 12px;font-size:13px;color:#556074">This is a test send.</p>' : ''}<h1 style="font-size:24px;line-height:1.3;margin:0 0 6px">${escape(v.title)}</h1><p style="font-size:15px;line-height:1.6;margin:0 0 20px;color:#556074">${escape(v.period)} · ${escape(v.description)}</p><table role="presentation" style="width:100%;border-collapse:collapse">${rows}</table><p style="font-size:13px;line-height:1.6;color:#556074;margin:12px 0 0">Changes are against the period before.</p><p style="font-size:15px;line-height:1.7;margin:24px 0 0">${escape(fileLine)}${bigLine ? ' ' + escape(bigLine) : ''}</p>${href ? `<p style="margin:24px 0 0"><a href="${escape(href)}" style="display:inline-block;background:#1c2a6b;color:white;text-decoration:none;border-radius:8px;padding:15px 24px;font-weight:bold">Open the report in GiddyDeal</a></p>` : ''}</td></tr><tr><td style="padding:20px 32px;border-top:1px solid #e3e6ec;color:#556074;font-size:12px;line-height:1.6">${v.unsubscribeUrl ? `An admin added this address to a scheduled report. <a href="${escape(v.unsubscribeUrl)}" style="color:#1c2a6b">Stop sending me this report</a>.` : 'You get this report because you are a GiddyDeal admin.'}<br>GiddyDeal · Scheduled reports</td></tr></table></td></tr></table></body></html>`;
  return {
    Subject: subject,
    Text: text,
    HTML: html,
    Attachments: v.attachments,
  };
}
