import type {
  SupportConversation,
  SupportCreate,
  SupportHomeConversation,
  SupportMessage,
} from '@auction-ng/shared';
import { safeMobilePath } from './mobile-path';

// Pure pieces of the buyer's Help home and chat (support part 3b), shared
// in spirit with the web's buyer-help.tsx and unit tested.

/** Chat starters on the Help home; the ids are the assistant's topics. */
export const supportStarters = [
  { id: 'topup', label: 'Top-up not showing', topic: 'payments' },
  { id: 'pickup', label: 'Pickup and collection', topic: 'pickup' },
  { id: 'refund', label: 'Returns and refunds', topic: 'condition' },
  { id: 'bidding', label: 'Bids and winning', topic: 'bidding' },
] as const;

export function supportTopicFor(choice?: string): SupportCreate['topic'] {
  if (choice === 'account') return 'account';
  return supportStarters.find((s) => s.id === choice)?.topic ?? 'other';
}

/** The create request for a starter, a quick reply or typed text. */
export function supportCreateRequest(
  input: { choice?: string; label?: string; text?: string },
  idempotencyKey: string,
): SupportCreate {
  const text = (input.text ?? input.label ?? '').trim();
  return {
    subject:
      input.label ?? (text.length >= 3 ? text.slice(0, 80) : 'Support request'),
    topic: supportTopicFor(input.choice),
    text,
    reference: '',
    human: input.choice === 'human',
    ...(input.choice && input.choice !== 'human'
      ? { choice: input.choice }
      : {}),
    idempotencyKey,
  };
}

export function supportInitials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('') || 'GD'
  );
}

export function supportOrdinal(n: number) {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return n + 'th';
  return n + (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
}

export function supportQueueLine(queue: {
  position: number;
  waitMinutes: number | null;
}) {
  return (
    `You’re ${supportOrdinal(queue.position)} in line` +
    (queue.waitMinutes ? ` · about ${queue.waitMinutes} min` : '')
  );
}

export function supportReplyLine(home?: {
  replyMinutes: number | null;
  closedNote: string | null;
}) {
  if (home?.closedNote) return home.closedNote;
  if (home?.replyMinutes)
    return `Usually replies in about ${home.replyMinutes} ${home.replyMinutes === 1 ? 'minute' : 'minutes'}`;
  return 'The assistant answers straight away';
}

/** The second line of a conversation on the Help home. */
export function supportPreviewLine(c: SupportHomeConversation) {
  const solved =
    c.state === 'solved' || c.state === 'closed' ? 'Solved · ' : '';
  const from =
    c.previewFrom === 'you'
      ? 'You: '
      : c.previewFrom === 'staff' && c.agentName
        ? `${c.agentName}: `
        : '';
  return solved + from + c.preview;
}

/** Newest page merged with older pages the buyer already opened. */
export function mergeSupportMessages(
  current: SupportMessage[],
  newestFirst: SupportMessage[],
) {
  const latest = new Map(newestFirst.map((m) => [m.id, m]));
  const oldest = newestFirst.at(-1)?.sequence ?? 0;
  const kept = current.filter((m) => !latest.has(m.id) && m.sequence < oldest);
  return [...kept, ...newestFirst].sort((a, b) => a.sequence - b.sequence);
}

/** An older page added in front, without repeats. */
export function addOlderSupportMessages(
  current: SupportMessage[],
  olderPage: SupportMessage[],
) {
  const have = new Set(current.map((m) => m.id));
  return [...olderPage.filter((m) => !have.has(m.id)), ...current].sort(
    (a, b) => a.sequence - b.sequence,
  );
}

export function supportChatTitle(row?: SupportConversation) {
  if (!row) return 'Conversation';
  if (row.mode === 'assistant') return 'GiddyDeal assistant';
  if (row.assigneeName) return `${row.assigneeName.split(/\s+/)[0]} · Support`;
  return 'Waiting for a person';
}

/** Quick replies show only under the latest assistant message. */
export function supportLatestActions(
  row: SupportConversation | undefined,
  messages: SupportMessage[],
  sending: boolean,
) {
  const last = messages.at(-1);
  if (
    !row ||
    row.mode !== 'assistant' ||
    row.status === 'resolved' ||
    sending ||
    last?.author !== 'assistant'
  )
    return [];
  return last.actions;
}

/** Where a card opens: an app screen when there is one, else the website. */
export function supportCardTarget(path: string, webUrl: string) {
  const inApp = safeMobilePath(path);
  if (inApp !== '/') return { app: inApp } as const;
  if (!path.startsWith('/') || path.startsWith('//'))
    return { web: webUrl + '/help' } as const;
  return { web: webUrl + path } as const;
}

/** The order-help draft, the same words as the website's button. */
export function supportOrderDraft(number: string, invoiceId: string) {
  return `About my order ${number} (/invoices/${invoiceId}): `;
}
