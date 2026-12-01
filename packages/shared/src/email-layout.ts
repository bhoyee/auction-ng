import { z } from 'zod';

// The one email layout for staff-written and new automatic emails
// (2026-12-01). It lives here so the API and the admin's live preview
// render exactly the same HTML. Gmail ignores <style> blocks in some
// clients, so everything is inline and built from tables.

export const emailKinds = ['service', 'news'] as const;
export type EmailKind = (typeof emailKinds)[number];

/** Placeholders staff can use in subjects and messages. */
export const emailPlaceholders = [
  'firstName',
  'invoiceNumber',
  'pickupSlot',
  'pickupCode',
  'hub',
  'amount',
] as const;
export type EmailPlaceholder = (typeof emailPlaceholders)[number];
export const emailPlaceholderLabels: Record<EmailPlaceholder, string> = {
  firstName: 'First name',
  invoiceNumber: 'Invoice number',
  pickupSlot: 'Pickup slot',
  pickupCode: 'Pickup code',
  hub: 'Hub',
  amount: 'Amount',
};

export type EmailTheme = {
  colors: {
    'indigo-900': string;
    'danfo-400': string;
    ink: string;
    'slate-600': string;
    line: string;
    surface: string;
    canvas: string;
  };
  radius: { control: number; card: number };
  /** Image source for the logo: a cid: reference in sent mail, a URL in previews. */
  logoSrc: string;
};

export type EmailLotCard = {
  title: string;
  /** Already formatted, for example "Starting price ₦4,500". */
  priceLabel: string;
  url: string;
  imageUrl?: string;
};

export type BuyerEmailInput = {
  kind: EmailKind;
  subject: string;
  firstName?: string;
  /** Message in the editor's simple markup (see renderMessageMarkup). */
  message: string;
  lots?: EmailLotCard[];
  button?: { label: string; url: string };
  unsubscribeUrl?: string;
  /** Footer line from Settings › Company details: name · RC · address. */
  companyAddress?: string;
};

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const safeUrl = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  });
export function isSafeEmailUrl(value: string) {
  return safeUrl.safeParse(value).success;
}

/**
 * Fills {{placeholder}} values. Returns the names that had no value so the
 * sender can be told before anything goes out.
 */
export function fillPlaceholders(
  text: string,
  values: Partial<Record<EmailPlaceholder, string>>,
) {
  const missing = new Set<EmailPlaceholder>();
  const filled = text.replace(
    /\{\{\s*([a-zA-Z]+)\s*\}\}/g,
    (whole, name: string) => {
      if (!(emailPlaceholders as readonly string[]).includes(name))
        return whole;
      const key = name as EmailPlaceholder;
      const value = values[key]?.trim();
      if (!value) {
        missing.add(key);
        return whole;
      }
      return value;
    },
  );
  return { text: filled, missing: [...missing] };
}

function inlineMarkup(line: string, linkColor: string) {
  // Escape first, then add the few tags the editor offers.
  let html = escapeHtml(line);
  html = html.replace(
    /\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)/g,
    (whole, label: string, href: string) => {
      const raw = href.replaceAll('&amp;', '&');
      return isSafeEmailUrl(raw)
        ? `<a href="${escapeHtml(raw)}" style="color:${linkColor};text-decoration:underline">${label}</a>`
        : whole;
    },
  );
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return html;
}
function inlineText(line: string) {
  return line
    .replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)/g, '$1 ($2)')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
}

/**
 * The editor's markup: blank lines separate paragraphs, lines starting with
 * "- " make a bulleted list, **bold**, *italic* and [label](https://link).
 */
export function renderMessageMarkup(
  markup: string,
  style: { color: string; linkColor: string },
) {
  const blocks = markup
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  const html: string[] = [];
  const text: string[] = [];
  const p = `margin:0 0 16px;font-size:16px;line-height:24px;color:${style.color}`;
  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.every((line) => /^\s*-\s+/.test(line))) {
      const items = lines.map((line) => line.replace(/^\s*-\s+/, ''));
      html.push(
        `<ul style="margin:0 0 16px;padding:0 0 0 22px;font-size:16px;line-height:24px;color:${style.color}">` +
          items
            .map(
              (item) =>
                `<li style="margin:0 0 4px">${inlineMarkup(item, style.linkColor)}</li>`,
            )
            .join('') +
          '</ul>',
      );
      text.push(items.map((item) => '- ' + inlineText(item)).join('\n'));
    } else {
      html.push(
        `<p style="${p}">${lines
          .map((line) => inlineMarkup(line, style.linkColor))
          .join('<br>')}</p>`,
      );
      text.push(lines.map(inlineText).join('\n'));
    }
  }
  return { html: html.join(''), text: text.join('\n\n') };
}

export function emailFooterReason(kind: EmailKind) {
  return kind === 'news'
    ? 'You get this because you said yes to news and offers from GiddyDeal.'
    : 'You get this because you have a GiddyDeal account. This is about your account or orders, so it is always sent.';
}

/** Renders a buyer email: subject, HTML and a plain-text version. */
export function renderBuyerEmail(input: BuyerEmailInput, theme: EmailTheme) {
  const c = theme.colors;
  const body = renderMessageMarkup(input.message, {
    color: c.ink,
    linkColor: c['indigo-900'],
  });
  const greeting = input.firstName?.trim()
    ? `Hi ${input.firstName.trim()},`
    : 'Hello,';
  const lots = (input.lots ?? []).filter((lot) => isSafeEmailUrl(lot.url));
  const button =
    input.button && isSafeEmailUrl(input.button.url) ? input.button : undefined;
  const unsubscribe =
    input.kind === 'news' &&
    input.unsubscribeUrl &&
    isSafeEmailUrl(input.unsubscribeUrl)
      ? input.unsubscribeUrl
      : undefined;
  const fine = `margin:0 0 4px;font-size:12px;line-height:18px;color:${c['slate-600']}`;

  const lotHtml = lots.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px">${lots
        .map(
          (lot) =>
            `<tr><td style="padding:0 0 12px"><a href="${escapeHtml(lot.url)}" style="display:block;text-decoration:none;color:${c.ink}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${c.line};border-radius:${theme.radius.control}px"><tr>${
              lot.imageUrl && isSafeEmailUrl(lot.imageUrl)
                ? `<td width="96" style="padding:12px 0 12px 12px;vertical-align:top"><img src="${escapeHtml(lot.imageUrl)}" alt="" width="84" height="84" style="display:block;width:84px;height:84px;object-fit:cover;border-radius:${theme.radius.control}px;border:0"></td>`
                : ''
            }<td style="padding:12px;vertical-align:top"><p style="margin:0 0 6px;font-size:15px;line-height:21px;font-weight:700;color:${c.ink}">${escapeHtml(lot.title)}</p><p style="margin:0;font-size:14px;line-height:20px;color:${c['slate-600']}">${escapeHtml(lot.priceLabel)}</p></td></tr></table></a></td></tr>`,
        )
        .join('')}</table>`
    : '';
  const buttonHtml = button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 8px"><tr><td style="background:${c['indigo-900']};border-radius:${theme.radius.control}px"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:13px 20px;font-size:16px;line-height:20px;font-weight:700;color:${c.surface};text-decoration:none">${escapeHtml(button.label)}</a></td></tr></table>`
    : '';

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title></head><body style="margin:0;padding:0;background:${c.canvas};font-family:'Schibsted Grotesk',Arial,sans-serif;color:${c.ink};-webkit-text-size-adjust:100%"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${c.canvas}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${c.surface};border:1px solid ${c.line};border-radius:${theme.radius.card}px;border-collapse:separate;overflow:hidden"><tr><td style="height:6px;line-height:6px;font-size:0;background:${c['indigo-900']}">&nbsp;</td></tr><tr><td style="padding:28px 28px 8px"><img src="${escapeHtml(theme.logoSrc)}" alt="GiddyDeal" width="148" style="display:block;width:148px;max-width:100%;height:auto;border:0;color:${c['indigo-900']};font-size:20px;font-weight:700"></td></tr><tr><td style="padding:16px 28px 12px"><p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${c.ink}">${escapeHtml(greeting)}</p>${body.html}${lotHtml}${buttonHtml}</td></tr><tr><td style="padding:16px 28px 22px;border-top:1px solid ${c.line}"><p style="${fine}">${escapeHtml(emailFooterReason(input.kind))}${
    unsubscribe
      ? ` <a href="${escapeHtml(unsubscribe)}" style="color:${c['slate-600']};text-decoration:underline">Unsubscribe</a>`
      : ''
  }</p>${
    input.companyAddress?.trim()
      ? `<p style="${fine}">${escapeHtml(input.companyAddress.trim())}</p>`
      : ''
  }</td></tr></table></td></tr></table></body></html>`;

  const text = [
    greeting,
    '',
    body.text,
    ...(lots.length
      ? [
          '',
          ...lots.map((lot) => `${lot.title} - ${lot.priceLabel}\n${lot.url}`),
        ]
      : []),
    ...(button ? ['', `${button.label}: ${button.url}`] : []),
    '',
    '--',
    emailFooterReason(input.kind),
    ...(unsubscribe ? ['Unsubscribe: ' + unsubscribe] : []),
    ...(input.companyAddress?.trim() ? [input.companyAddress.trim()] : []),
  ].join('\n');

  return { Subject: input.subject, HTML: html, Text: text };
}
