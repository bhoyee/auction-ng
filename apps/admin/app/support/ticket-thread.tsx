'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createSupportClient } from '@auction-ng/api-client/support';
import type {
  SupportConversation,
  SupportMessage,
  SupportTicketDetail,
} from '@auction-ng/shared';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Bot, Lock, Send } from '@auction-ng/ui/web/icons';
import { BidCancellationApproval } from '../bid-cancellation-approval';
import { Avatar, dayLabel, newKey, sameLagosDay, timeOf } from './support-ui';

// The middle column of Support › Inbox: the conversation and the reply box.
// Typing, seen ticks, link cards and saved replies come in the live layer.

type Client = ReturnType<typeof createSupportClient>;

function PrivateImage({ id, client }: { id: string; client: Client }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    let active = true;
    void client
      .attachment(id)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, client]);
  return src ? (
    <img className="lv-sp-image" src={src} alt="Attachment from the chat" />
  ) : (
    <span className="lv-sp-image is-loading" aria-label="Loading image" />
  );
}

export function TicketThread({
  detail,
  client,
  version,
  canReviewCancellation,
  onChanged,
}: {
  detail: SupportTicketDetail;
  client: Client;
  /** Bumps when the server says this conversation changed. */
  version: number;
  canReviewCancellation: boolean;
  onChanged: () => void;
}) {
  const id = detail.ticket.id;
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [conversation, setConversation] = useState<SupportConversation>();
  const end = useRef<HTMLDivElement>(null);
  const pending = useRef<{ key: string; text: string } | null>(null);
  const canReply = detail.can.reply;

  useEffect(() => {
    setMessages([]);
    setOlder(null);
    setText('');
    setLoading(true);
    pending.current = null;
  }, [id]);
  // Reply when you may; otherwise only notes.
  useEffect(() => {
    setMode(canReply ? 'reply' : 'note');
  }, [canReply, id]);

  const load = useCallback(async () => {
    try {
      const page = await client.messages(id);
      setMessages((current) => {
        // Keep earlier pages already loaded; replace the newest page.
        const fresh = new Set(page.items.map((m) => m.id));
        const first = page.items[0];
        const kept = first
          ? current.filter(
              (m) => !fresh.has(m.id) && m.createdAt < first.createdAt,
            )
          : current;
        return [...kept, ...page.items];
      });
      setOlder((o) => o ?? page.nextCursor);
      setError('');
    } catch {
      setError('Messages couldn’t be loaded. Check your connection.');
    } finally {
      setLoading(false);
    }
  }, [client, id]);
  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);
  useEffect(() => {
    if (!canReviewCancellation) return;
    void client
      .get(id)
      .then(setConversation)
      .catch(() => undefined);
  }, [client, id, canReviewCancellation, version]);

  async function loadOlder() {
    if (!older) return;
    try {
      const page = await client.messages(id, older);
      setMessages((current) => [
        ...page.items.filter((m) => !current.some((c) => c.id === m.id)),
        ...current,
      ]);
      setOlder(page.nextCursor);
    } catch {
      setError('Earlier messages couldn’t be loaded.');
    }
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    if (mode === 'reply' && !canReply) return;
    // A retry after a dropped connection reuses the same key.
    if (!pending.current || pending.current.text !== body + mode)
      pending.current = { key: newKey(), text: body + mode };
    setSending(true);
    setSendError('');
    try {
      await client.send(id, {
        text: body,
        internal: mode === 'note',
        idempotencyKey: pending.current.key,
      });
      pending.current = null;
      // Only clear what was sent; the box may hold a new draft by now.
      setText((current) => (current.trim() === body ? '' : current));
      await load();
      onChanged();
    } catch (failure) {
      setSendError(
        failure instanceof ApiError && failure.status === 409
          ? mode === 'reply'
            ? 'Take this ticket before replying, or reopen it.'
            : 'This ticket changed. Refresh and try again.'
          : 'Not sent. Check your connection and press Send again.',
      );
    } finally {
      setSending(false);
    }
  }

  const isCancellation =
    conversation?.topic === 'bidding' &&
    conversation.subject.startsWith('Bid cancellation request');

  return (
    <div className="lv-sp-thread">
      <div className="lv-sp-messages" aria-live="polite">
        {older && (
          <button type="button" className="lv-sp-older" onClick={loadOlder}>
            Load earlier messages
          </button>
        )}
        {loading && !messages.length && (
          <div className="lv-sp-thread-state" aria-busy="true">
            Loading messages…
          </div>
        )}
        {error && (
          <div className="lv-sp-thread-state" role="alert">
            {error}{' '}
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const day =
            !prev || !sameLagosDay(prev.createdAt, m.createdAt) ? (
              <div className="lv-sp-day" key={m.id + '-day'}>
                <span>{dayLabel(m.createdAt)}</span>
              </div>
            ) : null;
          if (m.author === 'system')
            return [
              day,
              <div className="lv-sp-system" key={m.id}>
                <span>
                  {m.text} · {timeOf(m.createdAt)}
                </span>
              </div>,
            ];
          if (m.internal)
            return [
              day,
              <div className="lv-sp-note" key={m.id}>
                <b>
                  <Lock size={14} aria-hidden /> Internal note · only staff see
                  this
                </b>
                <p>{m.text}</p>
                <small>
                  {m.authorName} · {timeOf(m.createdAt)}
                </small>
              </div>,
            ];
          const side =
            m.author === 'staff'
              ? 'out'
              : m.author === 'assistant'
                ? 'bot'
                : 'in';
          return [
            day,
            <div className="lv-sp-msg" data-side={side} key={m.id}>
              {side !== 'out' &&
                (side === 'bot' ? (
                  <span className="lv-sp-bot" aria-hidden>
                    <Bot size={16} />
                  </span>
                ) : (
                  <Avatar
                    id={detail.buyer.id}
                    name={detail.buyer.name}
                    size="sm"
                  />
                ))}
              <div className="lv-sp-bubble-wrap">
                <div className="lv-sp-bubble">
                  {m.text.split('\n').map((line, n) => (
                    <p key={n}>{line}</p>
                  ))}
                  {m.attachments.map((a) => (
                    <PrivateImage key={a.id} id={a.id} client={client} />
                  ))}
                </div>
                <small>
                  {side === 'bot'
                    ? 'Assistant · '
                    : side === 'out'
                      ? m.authorName + ' · '
                      : ''}
                  {timeOf(m.createdAt)}
                </small>
              </div>
              {side === 'out' && (
                <Avatar id={m.authorName} name={m.authorName} size="sm" />
              )}
            </div>,
          ];
        })}
        <div ref={end} />
      </div>
      {isCancellation && conversation && (
        <div className="lv-sp-review">
          <BidCancellationApproval
            key={conversation.id}
            conversation={conversation}
            client={client}
          />
        </div>
      )}
      <div className="lv-sp-composer" data-mode={mode}>
        <div className="lv-sp-modes" role="tablist" aria-label="Message type">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'reply'}
            disabled={!canReply}
            onClick={() => setMode('reply')}
          >
            Reply
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'note'}
            onClick={() => setMode('note')}
          >
            Internal note
          </button>
          {!canReply && (
            <span className="lv-sp-modes-hint">
              {detail.ticket.state === 'solved' ||
              detail.ticket.state === 'closed'
                ? 'Reopen this ticket to reply to the buyer.'
                : 'Take this ticket to reply to the buyer.'}
            </span>
          )}
        </div>
        <div className="lv-sp-box">
          <label className="lv-sp-sr" htmlFor={'reply-' + id}>
            {mode === 'reply'
              ? 'Reply to ' + detail.buyer.name
              : 'Internal note'}
          </label>
          <textarea
            id={'reply-' + id}
            value={text}
            maxLength={4000}
            rows={2}
            placeholder={
              mode === 'reply'
                ? 'Write a reply to ' + detail.buyer.name.split(' ')[0]
                : 'Only staff see notes'
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="lv-sp-box-foot">
            <small>Enter to send · Shift+Enter new line</small>
            <Button
              size="small"
              onClick={() => void send()}
              disabled={
                !text.trim() || sending || (mode === 'reply' && !canReply)
              }
            >
              {sending ? 'Sending…' : mode === 'reply' ? 'Send' : 'Add note'}
              <Send size={16} aria-hidden />
            </Button>
          </div>
        </div>
        {sendError && (
          <p className="lv-sp-error" role="alert">
            {sendError}
          </p>
        )}
      </div>
    </div>
  );
}
