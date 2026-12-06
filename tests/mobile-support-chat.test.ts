import { describe, expect, it } from 'vitest';
import type {
  SupportConversation,
  SupportMessage,
} from '../packages/shared/src/support-schemas';
import {
  addOlderSupportMessages,
  mergeSupportMessages,
  supportCardTarget,
  supportChatTitle,
  supportCreateRequest,
  supportLatestActions,
  supportOrderDraft,
  supportOrdinal,
  supportPreviewLine,
  supportQueueLine,
  supportReplyLine,
  supportTopicFor,
} from '../apps/mobile/lib/support-chat';

// The app's Help home and chat (support part 3b) use these pure pieces.
const message = (
  sequence: number,
  author: SupportMessage['author'] = 'assistant',
  actions: SupportMessage['actions'] = [],
): SupportMessage => ({
  id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
  author,
  authorName: author === 'staff' ? 'Tunde Adeyemi' : 'GiddyDeal assistant',
  text: 'Message ' + sequence,
  internal: false,
  createdAt: '2026-12-06T07:02:00.000Z',
  attachments: [],
  sequence,
  editedAt: null,
  deleted: false,
  cards: [],
  editableUntil: null,
  actions,
});
const conversation = (
  over: Partial<SupportConversation> = {},
): SupportConversation =>
  ({
    id: '6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b',
    mode: 'assistant',
    status: 'open',
    assigneeName: null,
    ...over,
  }) as SupportConversation;

describe('starting a chat', () => {
  it('maps starters to topics and sends the chosen topic', () => {
    expect(supportTopicFor('topup')).toBe('payments');
    expect(supportTopicFor('refund')).toBe('condition');
    expect(supportTopicFor('account')).toBe('account');
    expect(supportTopicFor(undefined)).toBe('other');
    expect(
      supportCreateRequest(
        { choice: 'topup', label: 'Top-up not showing' },
        'k',
      ),
    ).toEqual({
      subject: 'Top-up not showing',
      topic: 'payments',
      text: 'Top-up not showing',
      reference: '',
      human: false,
      choice: 'topup',
      idempotencyKey: 'k',
    });
  });
  it('asks for a person without a choice, and titles typed text', () => {
    const person = supportCreateRequest(
      { choice: 'human', label: 'Talk to a person' },
      'k',
    );
    expect(person.human).toBe(true);
    expect(person).not.toHaveProperty('choice');
    expect(supportCreateRequest({ text: '  hi ' }, 'k').subject).toBe(
      'Support request',
    );
    expect(
      supportCreateRequest({ text: 'x'.repeat(120) }, 'k').subject,
    ).toHaveLength(80);
  });
  it('writes the same order draft as the website', () => {
    expect(supportOrderDraft('INV-1042', 'abc')).toBe(
      'About my order INV-1042 (/invoices/abc): ',
    );
  });
});

describe('Help home lines', () => {
  it('says the place in line and the reply time', () => {
    expect(supportOrdinal(1)).toBe('1st');
    expect(supportOrdinal(2)).toBe('2nd');
    expect(supportOrdinal(3)).toBe('3rd');
    expect(supportOrdinal(11)).toBe('11th');
    expect(supportOrdinal(22)).toBe('22nd');
    expect(supportQueueLine({ position: 1, waitMinutes: 2 })).toBe(
      'You’re 1st in line · about 2 min',
    );
    expect(supportQueueLine({ position: 4, waitMinutes: null })).toBe(
      'You’re 4th in line',
    );
    expect(supportReplyLine({ replyMinutes: 1, closedNote: null })).toBe(
      'Usually replies in about 1 minute',
    );
    expect(
      supportReplyLine({ replyMinutes: 3, closedNote: 'We’re back at 8am' }),
    ).toBe('We’re back at 8am');
    expect(supportReplyLine(undefined)).toBe(
      'The assistant answers straight away',
    );
  });
  it('shows who wrote last and marks solved chats', () => {
    const base = {
      id: 'x',
      ticketNo: 'T-4421',
      subject: 'Top-up not showing',
      agentName: 'Tunde',
      preview: 'Yes, your bid is safe',
      unread: 1,
      updatedAt: '2026-12-06T07:25:00.000Z',
    };
    expect(
      supportPreviewLine({ ...base, state: 'pending', previewFrom: 'staff' }),
    ).toBe('Tunde: Yes, your bid is safe');
    expect(
      supportPreviewLine({ ...base, state: 'solved', previewFrom: 'you' }),
    ).toBe('Solved · You: Yes, your bid is safe');
  });
});

describe('the chat', () => {
  it('keeps older pages when the newest page refreshes', () => {
    const opened = [message(1), message(2), message(3), message(4)];
    const merged = mergeSupportMessages(opened, [
      message(5),
      message(4),
      message(3),
    ]);
    expect(merged.map((m) => m.sequence)).toEqual([1, 2, 3, 4, 5]);
    const withOlder = addOlderSupportMessages(merged.slice(2), [
      message(2),
      message(1),
    ]);
    expect(withOlder.map((m) => m.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(addOlderSupportMessages(withOlder, [message(1)])).toHaveLength(5);
  });
  it('titles the chat by who is answering', () => {
    expect(supportChatTitle(undefined)).toBe('Conversation');
    expect(supportChatTitle(conversation())).toBe('GiddyDeal assistant');
    expect(supportChatTitle(conversation({ mode: 'human' }))).toBe(
      'Waiting for a person',
    );
    expect(
      supportChatTitle(
        conversation({ mode: 'human', assigneeName: 'Tunde Adeyemi' }),
      ),
    ).toBe('Tunde · Support');
  });
  it('offers quick replies only under the latest assistant message', () => {
    const offered = [{ id: 'human', label: 'Talk to a person' }];
    const list = [message(1, 'assistant', offered)];
    expect(supportLatestActions(conversation(), list, false)).toEqual(offered);
    expect(supportLatestActions(conversation(), list, true)).toEqual([]);
    expect(
      supportLatestActions(conversation({ status: 'resolved' }), list, false),
    ).toEqual([]);
    expect(
      supportLatestActions(
        conversation(),
        [...list, message(2, 'buyer')],
        false,
      ),
    ).toEqual([]);
    expect(
      supportLatestActions(conversation({ mode: 'human' }), list, false),
    ).toEqual([]);
  });
  it('opens cards in the app when it can, otherwise on the website', () => {
    const web = 'https://giddydeal.ng';
    expect(supportCardTarget('/wallet', web)).toEqual({ app: '/wallet' });
    expect(
      supportCardTarget('/invoices/6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b', web),
    ).toEqual({ app: '/invoices/6f1c2b8a-3d4e-4f50-8a1b-2c3d4e5f6a7b' });
    expect(supportCardTarget('/help/bid-holds', web)).toEqual({
      web: 'https://giddydeal.ng/help/bid-holds',
    });
    expect(supportCardTarget('//evil.example', web)).toEqual({
      web: 'https://giddydeal.ng/help',
    });
    expect(supportCardTarget('https://evil.example', web)).toEqual({
      web: 'https://giddydeal.ng/help',
    });
  });
});
