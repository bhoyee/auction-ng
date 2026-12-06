'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import {
  SUPPORT_MAX_FILES,
  fillSavedReply,
  typingNotifier,
  unfilledPlaceholders,
  type SupportFileInput,
  type SupportLinkResult,
  type SupportSavedReply,
  type SupportTicketDetail,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import {
  compressSupportImage,
  readSupportPdf,
} from '@auction-ng/ui/web/support-files';
import {
  ChevronUp,
  FileText,
  Link2,
  Paperclip,
  Send,
  Smile,
  X,
  Zap,
} from '@auction-ng/ui/web/icons';

// The reply box of Support › Inbox (part 2b, 2026-12-06): reply or internal
// note, files, saved replies ("/"), suggested replies, insert link, emoji,
// and "Send and set Waiting on buyer".

type Tickets = ReturnType<typeof createSupportTicketsClient>;
export type OutgoingImage = { mime: 'image/jpeg'; data: string; name: string };
export type Outgoing = {
  text: string;
  mode: 'reply' | 'note';
  images: OutgoingImage[];
  files: SupportFileInput[];
  waiting: boolean;
};
const buyerUrl = process.env.NEXT_PUBLIC_BUYER_URL || 'http://localhost:3300';

// A small built-in set; no emoji package (part 2 plan).
const EMOJI = [
  '🙂',
  '😊',
  '😀',
  '😅',
  '🙏',
  '👍',
  '👌',
  '👏',
  '🎉',
  '✅',
  '❌',
  '⏳',
  '📦',
  '🚚',
  '🧾',
  '💳',
  '💰',
  '📍',
  '📞',
  '📧',
  '🔒',
  '⚠️',
  '❤️',
  '🤝',
];

/** Ticket details for saved-reply placeholders. */
function placeholderValues(detail: SupportTicketDetail) {
  const reference = detail.ticket.reference.trim();
  return {
    first_name: detail.buyer.name.trim().split(/\s+/)[0] ?? '',
    ticket: detail.ticket.ticketNo,
    invoice: /^INV-[A-Z0-9-]{3,30}$/i.test(reference)
      ? reference.toUpperCase()
      : null,
    pickup_slot: null,
  };
}

/** The "/word" being typed at the start of a line, if any. */
function slashQuery(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /(^|\n)\/([^\s/]{0,30})$/.exec(before);
  return match
    ? { query: match[2] ?? '', start: caret - (match[2]?.length ?? 0) - 1 }
    : null;
}

export function Composer({
  detail,
  tickets,
  canReply,
  compose,
  version,
  sending,
  error,
  onTyping,
  onSend,
}: {
  detail: SupportTicketDetail;
  tickets: Tickets;
  canReply: boolean;
  /** R / N from the inbox: focus the box in this mode. */
  compose: { mode: 'reply' | 'note'; n: number };
  /** Bumps when the conversation changes (new buyer message → suggestions). */
  version: number;
  sending: boolean;
  error: string;
  onTyping: (typing: boolean, note: boolean) => void;
  /** Resolves true when sent, so the box can clear. */
  onSend: (message: Outgoing) => Promise<boolean>;
}) {
  const id = detail.ticket.id;
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [images, setImages] = useState<OutgoingImage[]>([]);
  const [files, setFiles] = useState<SupportFileInput[]>([]);
  const [fileError, setFileError] = useState('');
  const [tool, setTool] = useState<'' | 'link' | 'emoji' | 'replies' | 'send'>(
    '',
  );
  const [slash, setSlash] = useState<{ query: string; start: number } | null>(
    null,
  );
  const [suggested, setSuggested] = useState<SupportSavedReply[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setText('');
    setImages([]);
    setFiles([]);
    setFileError('');
    setTool('');
    setSlash(null);
  }, [id]);
  useEffect(() => {
    setMode(canReply ? 'reply' : 'note');
  }, [canReply, id]);

  // Typing dots for the buyer (replies) and colleagues (replies and notes).
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const typingRef = useRef(onTyping);
  typingRef.current = onTyping;
  const notifier = useMemo(
    () =>
      typingNotifier((on) => typingRef.current(on, modeRef.current === 'note')),
    [id],
  );
  useEffect(() => () => notifier.stop(), [notifier]);
  useEffect(() => notifier.stop(), [mode, notifier]);
  useEffect(() => {
    if (!compose.n) return;
    setMode(compose.mode === 'reply' && canReply ? 'reply' : 'note');
    box.current?.focus();
  }, [compose.n]);

  // Up to three saved replies that fit this ticket.
  useEffect(() => {
    let active = true;
    void tickets
      .suggestReplies(id)
      .then((r) => active && setSuggested(r.items))
      .catch(() => active && setSuggested([]));
    return () => {
      active = false;
    };
  }, [tickets, id, version]);

  // Close popovers on Escape or a click elsewhere.
  useEffect(() => {
    if (!tool) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setTool('');
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTool('');
        box.current?.focus();
      }
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [tool]);

  function insert(value: string, replace?: { start: number; end: number }) {
    const el = box.current;
    const start = replace?.start ?? el?.selectionStart ?? text.length;
    const end = replace?.end ?? el?.selectionEnd ?? text.length;
    const next = (text.slice(0, start) + value + text.slice(end)).slice(
      0,
      4000,
    );
    setText(next);
    if (mode === 'note' || canReply) notifier.input(next);
    requestAnimationFrame(() => {
      el?.focus();
      const at = Math.min(start + value.length, next.length);
      el?.setSelectionRange(at, at);
    });
  }
  function applyReply(reply: SupportSavedReply) {
    const filled = fillSavedReply(reply.body, placeholderValues(detail));
    if (slash) {
      insert(filled, {
        start: slash.start,
        end: slash.start + 1 + slash.query.length,
      });
      setSlash(null);
    } else insert(filled);
    setTool('');
  }

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setFileError('');
    const room = SUPPORT_MAX_FILES - images.length - files.length;
    const chosen = [...list].slice(0, Math.max(0, room));
    if (list.length > room)
      setFileError(`Attach up to ${SUPPORT_MAX_FILES} files to one message.`);
    for (const file of chosen) {
      try {
        if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
          const pdf = await readSupportPdf(file);
          setFiles((all) => [...all, pdf]);
        } else {
          const image = await compressSupportImage(file);
          setImages((all) => [...all, { ...image, name: file.name }]);
        }
      } catch (failure) {
        setFileError(
          failure instanceof Error
            ? failure.message
            : 'This file couldn’t be added.',
        );
      }
    }
    if (picker.current) picker.current.value = '';
  }

  const left = unfilledPlaceholders(text);
  const hasContent = !!text.trim() || images.length > 0 || files.length > 0;
  const blocked =
    !hasContent ||
    sending ||
    (mode === 'reply' && (!canReply || left.length > 0));

  async function send(waiting = false) {
    if (blocked) return;
    setTool('');
    const ok = await onSend({
      text: text.trim(),
      mode,
      images,
      files,
      waiting: waiting && mode === 'reply',
    });
    if (ok) {
      notifier.stop();
      setText('');
      setImages([]);
      setFiles([]);
    }
  }

  return (
    <div className="lv-sp-composer" data-mode={mode} ref={root}>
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
      {suggested.length > 0 && !text && mode === 'reply' && canReply && (
        <div className="lv-sp-suggest" aria-label="Suggested replies">
          <span>Suggested</span>
          {suggested.map((r) => (
            <button key={r.id} type="button" onClick={() => applyReply(r)}>
              <Zap size={14} aria-hidden />
              {r.title}
            </button>
          ))}
        </div>
      )}
      <div className="lv-sp-box">
        <label className="lv-sp-sr" htmlFor={'reply-' + id}>
          {mode === 'reply' ? 'Reply to ' + detail.buyer.name : 'Internal note'}
        </label>
        <textarea
          ref={box}
          id={'reply-' + id}
          value={text}
          maxLength={4000}
          rows={2}
          aria-describedby={'reply-hint-' + id}
          placeholder={
            mode === 'reply'
              ? 'Write a reply to ' +
                detail.buyer.name.split(' ')[0] +
                ' · type / for saved replies'
              : 'Only staff see notes'
          }
          onChange={(e) => {
            setText(e.target.value);
            const found = slashQuery(
              e.target.value,
              e.target.selectionStart ?? e.target.value.length,
            );
            setSlash(found);
            setTool(found ? 'replies' : (t) => (t === 'replies' ? '' : t));
            // Only replies show to the buyer; notes only to colleagues.
            if (mode === 'note' || canReply) notifier.input(e.target.value);
          }}
          onKeyDown={(e) => {
            if (
              tool === 'replies' &&
              ['ArrowDown', 'ArrowUp'].includes(e.key)
            ) {
              e.preventDefault();
              root.current
                ?.querySelector<HTMLButtonElement>('.lv-sp-pop [role=option]')
                ?.focus();
              return;
            }
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (tool === 'replies') {
                root.current
                  ?.querySelector<HTMLButtonElement>('.lv-sp-pop [role=option]')
                  ?.click();
                return;
              }
              void send();
            }
          }}
        />
        {(images.length > 0 || files.length > 0) && (
          <ul className="lv-sp-outbox" aria-label="Files to send">
            {images.map((image, i) => (
              <li key={'i' + i}>
                <img src={`data:${image.mime};base64,${image.data}`} alt="" />
                <span>{image.name}</span>
                <button
                  type="button"
                  aria-label={'Remove ' + image.name}
                  onClick={() =>
                    setImages((all) => all.filter((_, n) => n !== i))
                  }
                >
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
            {files.map((file, i) => (
              <li key={'f' + i}>
                <FileText size={18} aria-hidden />
                <span>{file.name}</span>
                <button
                  type="button"
                  aria-label={'Remove ' + file.name}
                  onClick={() =>
                    setFiles((all) => all.filter((_, n) => n !== i))
                  }
                >
                  <X size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {tool === 'replies' && (
          <SavedReplies
            tickets={tickets}
            query={slash?.query ?? ''}
            onPick={applyReply}
            onBack={() => box.current?.focus()}
          />
        )}
        {tool === 'link' && (
          <LinkPicker
            tickets={tickets}
            ticket={id}
            onPick={(item) => {
              insert(buyerUrl + item.path + ' ');
              setTool('');
            }}
          />
        )}
        {tool === 'emoji' && (
          <div
            className="lv-sp-pop lv-sp-emoji"
            role="dialog"
            aria-label="Emoji"
          >
            {EMOJI.map((e) => (
              <button key={e} type="button" onClick={() => insert(e)}>
                {e}
              </button>
            ))}
          </div>
        )}
        <div className="lv-sp-box-foot">
          <div className="lv-sp-tools">
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(e) => void addFiles(e.target.files)}
            />
            <button
              type="button"
              aria-label="Attach a photo or PDF"
              title="Attach a photo or PDF"
              disabled={images.length + files.length >= SUPPORT_MAX_FILES}
              onClick={() => picker.current?.click()}
            >
              <Paperclip size={18} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Insert a link to a lot, invoice or wallet"
              title="Insert link"
              aria-expanded={tool === 'link'}
              onClick={() => setTool((t) => (t === 'link' ? '' : 'link'))}
            >
              <Link2 size={18} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Insert emoji"
              title="Emoji"
              aria-expanded={tool === 'emoji'}
              onClick={() => setTool((t) => (t === 'emoji' ? '' : 'emoji'))}
            >
              <Smile size={18} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Saved replies"
              title="Saved replies (/)"
              aria-expanded={tool === 'replies'}
              onClick={() => {
                setSlash(null);
                setTool((t) => (t === 'replies' ? '' : 'replies'));
              }}
            >
              <Zap size={18} aria-hidden />
            </button>
          </div>
          <div className="lv-sp-send">
            <Button size="small" onClick={() => void send()} disabled={blocked}>
              {sending ? 'Sending…' : mode === 'reply' ? 'Send' : 'Add note'}
              <Send size={16} aria-hidden />
            </Button>
            {mode === 'reply' && (
              <button
                type="button"
                className="lv-sp-send-more"
                aria-label="More ways to send"
                aria-expanded={tool === 'send'}
                disabled={blocked}
                onClick={() => setTool((t) => (t === 'send' ? '' : 'send'))}
              >
                <ChevronUp size={16} aria-hidden />
              </button>
            )}
            {tool === 'send' && (
              <div className="lv-sp-pop lv-sp-send-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void send(true)}
                >
                  Send and set Waiting on buyer
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      <small className="lv-sp-hint" id={'reply-hint-' + id}>
        Enter to send · Shift+Enter new line · / saved replies · R reply, N
        note, E resolve, J/K next or previous
      </small>
      {mode === 'reply' && left.length > 0 && (
        <p className="lv-sp-warn" role="status">
          Fill in {left.map((p) => `{${p}}`).join(', ')} before sending.
        </p>
      )}
      {(fileError || error) && (
        <p className="lv-sp-error" role="alert">
          {fileError || error}
        </p>
      )}
    </div>
  );
}

function SavedReplies({
  tickets,
  query,
  onPick,
  onBack,
}: {
  tickets: Tickets;
  query: string;
  onPick: (reply: SupportSavedReply) => void;
  onBack: () => void;
}) {
  const [items, setItems] = useState<SupportSavedReply[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const t = setTimeout(() => {
      void tickets
        .savedReplies({ q: query, limit: 8 })
        .then((page) => {
          if (!active) return;
          setItems(page.items);
          setFailed(false);
        })
        .catch(() => active && setFailed(true));
    }, 150);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [tickets, query]);
  return (
    <div
      className="lv-sp-pop lv-sp-replies"
      role="listbox"
      aria-label="Saved replies"
      onKeyDown={(e) => {
        const options = [
          ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role=option]',
          ),
        ];
        const at = options.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          options[Math.min(options.length - 1, at + 1)]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (at <= 0) onBack();
          else options[at - 1]?.focus();
        }
      }}
    >
      {failed ? (
        <p>Saved replies didn’t load. Close this and try again.</p>
      ) : !items ? (
        <p aria-busy="true">Loading saved replies…</p>
      ) : !items.length ? (
        <p>
          {query
            ? `No saved reply matches “${query}”.`
            : 'No saved replies yet. Add some in Support › Saved replies.'}
        </p>
      ) : (
        items.map((r) => (
          <button
            key={r.id}
            type="button"
            role="option"
            aria-selected={false}
            onClick={() => onPick(r)}
          >
            <b>{r.title}</b>
            <span>{r.body}</span>
            {r.shared && <small>Team</small>}
          </button>
        ))
      )}
    </div>
  );
}

function LinkPicker({
  tickets,
  ticket,
  onPick,
}: {
  tickets: Tickets;
  ticket: string;
  onPick: (item: SupportLinkResult) => void;
}) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SupportLinkResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const t = setTimeout(() => {
      void tickets
        .linkSearch(ticket, q.trim())
        .then((r) => {
          if (!active) return;
          setItems(r.items);
          setFailed(false);
        })
        .catch(() => active && setFailed(true));
    }, 200);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [tickets, ticket, q]);
  return (
    <div
      className="lv-sp-pop lv-sp-links"
      role="dialog"
      aria-label="Insert link"
    >
      <label className="lv-sp-sr" htmlFor={'link-q-' + ticket}>
        Search lots and invoices
      </label>
      <input
        id={'link-q-' + ticket}
        autoFocus
        value={q}
        maxLength={60}
        placeholder="Lot title, LOT- number or invoice number"
        onChange={(e) => setQ(e.target.value)}
      />
      {failed ? (
        <p>Search didn’t work. Check your connection.</p>
      ) : !items ? (
        <p aria-busy="true">Searching…</p>
      ) : !items.length ? (
        <p>Nothing found. Try a lot number such as LOT-2XXGQGJX.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.path}>
              <button type="button" onClick={() => onPick(item)}>
                <b>{item.label}</b>
                <small>
                  {item.type === 'lot'
                    ? 'Lot'
                    : item.type === 'invoice'
                      ? 'Invoice'
                      : item.type === 'article'
                        ? 'Help article'
                        : 'Wallet'}{' '}
                  · {item.detail}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
