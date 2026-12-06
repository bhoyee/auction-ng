import { parseLotPath } from './lot-path';

// Support part 2b (2026-12-06): link cards, clickable links, saved-reply
// placeholders and suggestions. No zod here, so screens can import it
// cheaply.

/** Staff may change or remove their own message for this long. */
export const SUPPORT_EDIT_WINDOW_MS = 5 * 60_000;
/** Files on one message, and on one conversation. */
export const SUPPORT_MAX_FILES = 3;
export const SUPPORT_MAX_CONVERSATION_FILES = 30;
export const SUPPORT_PDF_MAX_BYTES = 5 * 1024 * 1024;
export const SUPPORT_PDF_NAME_MAX = 120;
/** All files on one message together (the request limit is 8 MB). */
export const SUPPORT_MESSAGE_FILES_MAX_BYTES = 5 * 1024 * 1024;
/** Cards on one message. */
export const SUPPORT_MAX_CARDS = 5;

export type SupportCardRef =
  | { type: 'lot'; ref: string }
  | { type: 'invoice'; ref: string }
  | { type: 'wallet'; ref: 'me' }
  /** Part 3a: a help article (its slug), and the assistant's look-ups: a
   * transfer we received ("p-<payment id>" or "r-<reconciliation item>") and
   * an order waiting for pickup (its invoice id). */
  | { type: 'article'; ref: string }
  | { type: 'transfer'; ref: string }
  | { type: 'pickup'; ref: string };

/** A help article address: lower-case words joined by hyphens. */
export const HELP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Our own sites. Other websites are shown as a plain link, never fetched. */
export function isOwnSupportHost(host: string) {
  const h = host.toLowerCase().replace(/:\d+$/, '');
  return (
    h === 'giddydeal.ng' ||
    h.endsWith('.giddydeal.ng') ||
    h === 'localhost' ||
    h === '127.0.0.1'
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// http(s) links, and our own paths written without the site.
const LINK =
  /\bhttps?:\/\/[^\s<>"'`]+|(?<![\w/.])\/(?:lots|invoices|wallet|help)(?:[/?#][^\s<>"'`]*)?(?![\w])/gi;
const TRAILING = /[.,;:!?)\]}'"’”]+$/;

/** What an address on our site points at, if it is something we can show. */
export function supportCardForPath(path: string): SupportCardRef | null {
  const clean = path.split(/[?#]/)[0]?.replace(/\/+$/, '') ?? '';
  const parts = clean.split('/').filter(Boolean);
  if (parts[0] === 'wallet' && parts.length === 1)
    return { type: 'wallet', ref: 'me' };
  if (parts.length !== 2 || !parts[1]) return null;
  let segment = parts[1];
  try {
    segment = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (parts[0] === 'help' && HELP_SLUG.test(segment) && segment.length <= 80)
    return { type: 'article', ref: segment };
  if (parts[0] === 'invoices' && UUID.test(segment))
    return { type: 'invoice', ref: segment.toLowerCase() };
  if (parts[0] === 'lots') {
    if (UUID.test(segment)) return { type: 'lot', ref: segment.toLowerCase() };
    const number = parseLotPath(segment);
    if (number) return { type: 'lot', ref: number };
  }
  return null;
}

export type SupportTextPart =
  | { type: 'text'; text: string }
  | {
      type: 'link';
      text: string;
      href: string;
      /** The other website's name, e.g. "jumia.com.ng"; null for ours. */
      site: string | null;
      card: SupportCardRef | null;
    };

/**
 * Split a message into text and links, for rendering. Only http and https
 * links become links; our own paths (/lots/…) count as ours.
 */
export function splitSupportText(text: string): SupportTextPart[] {
  const parts: SupportTextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(LINK)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const trimmed = raw.replace(TRAILING, '');
    if (!trimmed) continue;
    let href = trimmed,
      site: string | null = null,
      card: SupportCardRef | null = null;
    if (trimmed.startsWith('/')) card = supportCardForPath(trimmed);
    else {
      let url: URL;
      try {
        url = new URL(trimmed);
      } catch {
        continue;
      }
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname)
        continue;
      href = url.href;
      if (isOwnSupportHost(url.host)) card = supportCardForPath(url.pathname);
      else site = url.hostname.replace(/^www\./, '');
    }
    if (index > at) parts.push({ type: 'text', text: text.slice(at, index) });
    parts.push({ type: 'link', text: trimmed, href, site, card });
    at = index + trimmed.length;
  }
  if (at < text.length) parts.push({ type: 'text', text: text.slice(at) });
  return parts;
}

/** The cards a message should show: our own links, once each, at most five. */
export function detectSupportLinks(text: string): SupportCardRef[] {
  const seen = new Set<string>();
  const cards: SupportCardRef[] = [];
  for (const part of splitSupportText(text)) {
    if (part.type !== 'link' || !part.card) continue;
    const key = part.card.type + ':' + part.card.ref;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(part.card);
    if (cards.length === SUPPORT_MAX_CARDS) break;
  }
  return cards;
}

export const supportCardKey = (card: SupportCardRef) =>
  `${card.type}:${card.ref}`;

// ── Saved replies ──────────────────────────────────────────────────────────
export const supportReplyPlaceholders = [
  'first_name',
  'invoice',
  'pickup_slot',
  'ticket',
] as const;
export type SupportReplyPlaceholder = (typeof supportReplyPlaceholders)[number];
export const supportReplyPlaceholderLabels: Record<
  SupportReplyPlaceholder,
  string
> = {
  first_name: 'Buyer’s first name',
  invoice: 'Invoice number',
  pickup_slot: 'Pickup slot',
  ticket: 'Ticket number',
};
const PLACEHOLDER = /\{(first_name|invoice|pickup_slot|ticket)\}/g;

/**
 * Put the ticket's details into a saved reply. A value we don't have stays
 * as {placeholder}, so the agent sees what is left to fill in.
 */
export function fillSavedReply(
  body: string,
  values: Partial<Record<SupportReplyPlaceholder, string | null | undefined>>,
) {
  return body.replace(PLACEHOLDER, (whole, key: SupportReplyPlaceholder) => {
    const value = values[key]?.trim();
    return value ? value : whole;
  });
}

/** Placeholders still in a draft, once each. */
export function unfilledPlaceholders(text: string) {
  return [
    ...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? '')),
  ].filter(Boolean) as SupportReplyPlaceholder[];
}

const STOP = new Set([
  'about',
  'after',
  'again',
  'been',
  'from',
  'have',
  'help',
  'please',
  'that',
  'there',
  'this',
  'what',
  'when',
  'where',
  'which',
  'with',
  'would',
  'your',
]);
const words = (value: string) =>
  new Set(
    value
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  );

/**
 * Up to three saved replies for this ticket: the same category counts most,
 * then words shared with the buyer's last message. Nothing that matches
 * neither.
 */
export function suggestSavedReplies<
  T extends {
    id: string;
    title: string;
    body: string;
    categoryKey: string | null;
  },
>(
  replies: readonly T[],
  context: { category: string | null; lastBuyerText: string },
  max = 3,
): T[] {
  const asked = words(context.lastBuyerText);
  return replies
    .map((reply, index) => {
      let score =
        context.category && reply.categoryKey === context.category ? 3 : 0;
      for (const w of words(reply.title + ' ' + reply.body))
        if (asked.has(w)) score += 1;
      return { reply, score, index };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, max)
    .map((r) => r.reply);
}

/** Until when a staff member may still change their own message. */
export function supportEditableUntil(createdAt: Date | string) {
  return new Date(new Date(createdAt).getTime() + SUPPORT_EDIT_WINDOW_MS);
}
