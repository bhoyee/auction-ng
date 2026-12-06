'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createSupportClient } from '@auction-ng/api-client/support';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import {
  mergeMessages,
  newestSequence,
  type SupportConversation,
  type SupportMessage,
  type SupportSeenEvent,
  type SupportSeenMark,
  type SupportTicketDetail,
} from '@auction-ng/shared';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Bot, Lock, Pencil, Trash2 } from '@auction-ng/ui/web/icons';
import { BidCancellationApproval } from '../bid-cancellation-approval';
import { Composer, type Outgoing } from './composer';
import { Attachments, LinkCards, MessageText } from './message-parts';
import { Avatar, dayLabel, newKey, sameLagosDay, timeOf } from './support-ui';
import type { TypingEntry } from './use-support-live';

// The middle column of Support › Inbox: the conversation and the reply box,
// with typing dots, "Seen" and catch-up after a reconnect (part 2a), and
// link cards, files, saved replies and five-minute edits (part 2b).

type Client = ReturnType<typeof createSupportClient>;
type Tickets = ReturnType<typeof createSupportTicketsClient>;

// Catch-up asks for newer messages a page at a time; past this many pages
// it reloads the newest page instead.
const CATCH_UP_PAGES = 5;
const laterMark = (a: SupportSeenMark | null, b: SupportSeenMark | null) =>
  !a ? b : !b ? a : b.sequence > a.sequence ? b : a;

function TypingDots({ entries }: { entries: TypingEntry[] }) {
  if (!entries.length) return null;
  return (
    <div className="lv-sp-typing" role="status">
      {entries.map((t) => (
        <span key={t.userId} className="lv-sp-typing">
          <span className="lv-sp-typing-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          {t.by === 'buyer'
            ? `${t.name} is typing…`
            : t.note
              ? `${t.name} is writing a note…`
              : `${t.name} is typing a reply…`}
        </span>
      ))}
    </div>
  );
}

/** Edit or delete your own message while the five minutes last. */
function OwnMessageTools({
  message,
  now,
  onEdit,
  onDelete,
}: {
  message: SupportMessage;
  now: number;
  onEdit: () => void;
  onDelete: () => void;
}) {
  if (
    !message.editableUntil ||
    new Date(message.editableUntil).getTime() <= now
  )
    return null;
  return (
    <span className="lv-sp-own-tools">
      <button type="button" onClick={onEdit}>
        <Pencil size={13} aria-hidden /> Edit
      </button>
      <button type="button" onClick={onDelete}>
        <Trash2 size={13} aria-hidden /> Delete
      </button>
    </span>
  );
}

export function TicketThread({
  detail,
  client,
  tickets,
  version,
  me,
  typing,
  buyerSeenLive,
  onTyping,
  compose,
  canReviewCancellation,
  onChanged,
}: {
  detail: SupportTicketDetail;
  client: Client;
  tickets: Tickets;
  /** Bumps when the server says this conversation changed. */
  version: number;
  me: string;
  /** Who else is typing here right now. */
  typing: TypingEntry[];
  /** The buyer's latest "seen" from the socket. */
  buyerSeenLive: SupportSeenEvent | null;
  onTyping: (typing: boolean, note: boolean) => void;
  /** R / N from the inbox: focus the box in this mode. */
  compose: { mode: 'reply' | 'note'; n: number };
  canReviewCancellation: boolean;
  onChanged: () => void;
}) {
  const id = detail.ticket.id;
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [removing, setRemoving] = useState('');
  const [editError, setEditError] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const [sendError, setSendError] = useState('');
  const [conversation, setConversation] = useState<SupportConversation>();
  const [buyerSeenPage, setBuyerSeenPage] = useState<SupportSeenMark | null>(
    null,
  );
  const end = useRef<HTMLDivElement>(null);
  const pending = useRef<{ key: string; text: string } | null>(null);
  // Newest sequence held, for catch-up; and what staff have marked seen.
  const newest = useRef<number | null>(null);
  const staffSeen = useRef(-1);
  const canReply = detail.can.reply;
  const buyerSeen = laterMark(
    buyerSeenPage,
    buyerSeenLive && buyerSeenLive.conversationId === id
      ? { sequence: buyerSeenLive.sequence, at: buyerSeenLive.at }
      : null,
  );

  useEffect(() => {
    setMessages([]);
    setOlder(null);
    setEditing(null);
    setRemoving('');
    setLoading(true);
    setBuyerSeenPage(null);
    pending.current = null;
    newest.current = null;
    staffSeen.current = -1;
  }, [id]);
  // The Edit and Delete buttons go when the five minutes are up.
  const anyEditable = messages.some((m) => m.editableUntil);
  useEffect(() => {
    if (!anyEditable) return;
    const t = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [anyEditable]);

  const load = useCallback(async () => {
    try {
      let page = await client.messages(
        id,
        undefined,
        newest.current ?? undefined,
      );
      let incoming = page.items;
      // Catching up: keep asking while full pages come back.
      for (
        let n = 1;
        newest.current !== null && page.items.length === 50;
        n++
      ) {
        if (n >= CATCH_UP_PAGES) {
          page = await client.messages(id);
          incoming = page.items;
          newest.current = null;
          break;
        }
        page = await client.messages(
          id,
          undefined,
          newestSequence(incoming) ?? undefined,
        );
        incoming = [...incoming, ...page.items];
      }
      // Nothing newer, yet something changed: an edit or a delete (part
      // 2b). Those stay within the newest page, so read it again.
      if (newest.current !== null && !incoming.length) {
        const latest = await client.messages(id);
        setMessages((current) => mergeMessages(current, latest.items));
        setBuyerSeenPage((was) => laterMark(was, latest.buyerSeen));
        setError('');
        return;
      }
      const fresh = newest.current === null;
      setMessages((current) =>
        fresh
          ? // The newest page: keep earlier pages already loaded.
            mergeMessages(
              current.filter(
                (m) =>
                  !incoming[0] || m.sequence < (incoming[0]?.sequence ?? 0),
              ),
              incoming,
            )
          : mergeMessages(current, incoming),
      );
      const top = newestSequence(incoming);
      if (top !== null && (newest.current === null || top > newest.current))
        newest.current = top;
      if (fresh) setOlder((o) => o ?? page.nextCursor);
      setBuyerSeenPage((was) => laterMark(was, page.buyerSeen));
      if (page.staffSeen)
        staffSeen.current = Math.max(
          staffSeen.current,
          page.staffSeen.sequence,
        );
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
  }, [messages.length, typing.length]);
  // Tell the buyer we've seen their messages, but only while this tab shows.
  useEffect(() => {
    const mark = () => {
      const top = newestSequence(messages);
      if (top === null || top <= staffSeen.current || document.hidden) return;
      staffSeen.current = top;
      void client.seen(id, top).catch(() => {
        staffSeen.current = -1;
      });
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [messages, client, id]);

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

  async function send(out: Outgoing) {
    if (sending) return false;
    if (out.mode === 'reply' && !canReply) return false;
    // A retry after a dropped connection reuses the same key.
    const signature = JSON.stringify([
      out.text,
      out.mode,
      out.images.map((i) => i.data.length),
      out.files.map((f) => f.name + f.data.length),
    ]);
    if (!pending.current || pending.current.text !== signature)
      pending.current = { key: newKey(), text: signature };
    setSending(true);
    setSendError('');
    try {
      await client.send(id, {
        text: out.text,
        internal: out.mode === 'note',
        images: out.images.map(({ mime, data }) => ({ mime, data })),
        files: out.files,
        idempotencyKey: pending.current.key,
      });
      pending.current = null;
      await load();
      if (out.waiting)
        try {
          const fresh = await tickets.detail(id);
          await tickets.act(id, {
            action: 'state',
            state: 'waiting_buyer',
            expectedVersion: fresh.ticket.version,
            idempotencyKey: newKey(),
          });
        } catch {
          setSendError(
            'Sent, but the status didn’t change. Set Waiting on buyer from the ticket panel.',
          );
        }
      onChanged();
      return true;
    } catch (failure) {
      setSendError(
        failure instanceof ApiError && failure.status === 409
          ? out.mode === 'reply'
            ? 'Take this ticket before replying, or reopen it.'
            : 'This ticket changed. Refresh and try again.'
          : failure instanceof ApiError && failure.status === 400
            ? failure.message ||
              'This message couldn’t be sent. Check the files and try again.'
            : failure instanceof ApiError && failure.status === 413
              ? 'Files on one message must add up to less than 5 MB.'
              : 'Not sent. Check your connection and press Send again.',
      );
      return false;
    } finally {
      setSending(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    const body = editing.text.trim();
    if (!body) return;
    setEditError('');
    try {
      const saved = await client.edit(editing.id, { text: body });
      setMessages((current) => mergeMessages(current, [saved]));
      setEditing(null);
    } catch (failure) {
      setEditError(
        failure instanceof ApiError && failure.status === 409
          ? 'The 5 minutes to change this message are over. Send a new message instead.'
          : 'Not saved. Check your connection and try again.',
      );
    }
  }
  async function confirmDelete(messageId: string) {
    setEditError('');
    try {
      const saved = await client.edit(messageId, { delete: true });
      setMessages((current) => mergeMessages(current, [saved]));
      setRemoving('');
    } catch (failure) {
      setEditError(
        failure instanceof ApiError && failure.status === 409
          ? 'The 5 minutes to delete this message are over.'
          : 'Not deleted. Check your connection and try again.',
      );
    }
  }
  /** The text of a staff message, or its editor, or its delete check. */
  function ownBody(m: SupportMessage) {
    if (editing?.id === m.id)
      return (
        <div className="lv-sp-edit">
          <label className="lv-sp-sr" htmlFor={'edit-' + m.id}>
            Change your message
          </label>
          <textarea
            id={'edit-' + m.id}
            autoFocus
            value={editing.text}
            maxLength={4000}
            rows={3}
            onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(null);
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void saveEdit();
              }
            }}
          />
          <div>
            <Button size="small" onClick={() => void saveEdit()}>
              Save change
            </Button>
            <Button
              size="small"
              variant="secondary"
              onClick={() => setEditing(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      );
    if (m.deleted) return <p className="lv-sp-deleted">Message deleted</p>;
    return (
      <>
        <MessageText text={m.text} />
        {removing === m.id && (
          <div className="lv-sp-edit" role="group" aria-label="Delete message">
            <p>Delete this message for everyone?</p>
            <div>
              <Button
                size="small"
                variant="danger"
                onClick={() => void confirmDelete(m.id)}
              >
                Delete message
              </Button>
              <Button
                size="small"
                variant="secondary"
                onClick={() => setRemoving('')}
              >
                Keep it
              </Button>
            </div>
          </div>
        )}
      </>
    );
  }
  const tools = (m: SupportMessage) =>
    editing?.id === m.id || removing === m.id ? null : (
      <OwnMessageTools
        message={m}
        now={clock}
        onEdit={() => {
          setRemoving('');
          setEditing({ id: m.id, text: m.text });
        }}
        onDelete={() => {
          setEditing(null);
          setRemoving(m.id);
        }}
      />
    );

  // "Seen" or "Sent" goes under the latest public staff reply only.
  const lastOut = [...messages]
    .reverse()
    .find((m) => m.author === 'staff' && !m.internal);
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
                {ownBody(m)}
                {!m.deleted && (
                  <>
                    <LinkCards
                      client={client}
                      conversationId={id}
                      refs={m.cards}
                      version={version}
                    />
                    <Attachments client={client} files={m.attachments} />
                  </>
                )}
                <small>
                  {m.authorName} · {timeOf(m.createdAt)}
                  {m.editedAt && !m.deleted && ' · edited'}
                </small>
                {tools(m)}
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
                <div
                  className="lv-sp-bubble"
                  data-deleted={m.deleted || undefined}
                >
                  {side === 'out' ? ownBody(m) : <MessageText text={m.text} />}
                  <Attachments client={client} files={m.attachments} />
                </div>
                <LinkCards
                  client={client}
                  conversationId={id}
                  refs={m.cards}
                  version={version}
                />
                {m.actions.length > 0 && (
                  <ul
                    className="lv-sp-offered"
                    aria-label="Buttons the buyer was offered"
                  >
                    {m.actions.map((a) => (
                      <li key={a.id}>{a.label}</li>
                    ))}
                  </ul>
                )}
                <small>
                  {side === 'bot'
                    ? 'Assistant · '
                    : side === 'out'
                      ? m.authorName + ' · '
                      : ''}
                  {timeOf(m.createdAt)}
                  {m.editedAt && !m.deleted && ' · edited'}
                  {m.id === lastOut?.id &&
                    (buyerSeen && buyerSeen.sequence >= m.sequence ? (
                      <>
                        {' · '}
                        <span
                          className="lv-sp-seen"
                          title={`Seen at ${timeOf(buyerSeen.at)}`}
                        >
                          Seen {timeOf(buyerSeen.at)}
                        </span>
                      </>
                    ) : (
                      ' · Sent'
                    ))}
                </small>
                {side === 'out' && tools(m)}
              </div>
              {side === 'out' && (
                <Avatar id={m.authorName} name={m.authorName} size="sm" />
              )}
            </div>,
          ];
        })}
        <TypingDots entries={typing.filter((t) => t.userId !== me)} />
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
      {editError && (
        <p className="lv-sp-error" role="alert">
          {editError}
        </p>
      )}
      <Composer
        detail={detail}
        tickets={tickets}
        canReply={canReply}
        compose={compose}
        version={version}
        sending={sending}
        error={sendError}
        onTyping={onTyping}
        onSend={send}
      />
    </div>
  );
}
