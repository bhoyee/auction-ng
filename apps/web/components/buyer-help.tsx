'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createSupportClient,
  connectSupportLive,
} from '@auction-ng/api-client/support';
import { createHelpClient } from '@auction-ng/api-client/help';
import {
  formatNaira,
  supportCardKey,
  supportRules,
  type HelpArticleSummary,
  type SupportAssistantGreeting,
  type SupportCard,
  type SupportCardRef,
  type SupportChatStatus,
  type SupportConversation,
  type SupportCreate,
  type SupportHome,
  type SupportMessage,
} from '@auction-ng/shared';
import {
  compressSupportImage,
  saveSupportFile,
} from '@auction-ng/ui/web/support-files';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Check,
  CheckCheck,
  ChevronRight,
  FileText,
  Gavel,
  Landmark,
  MessageCircle,
  Minus,
  PackageCheck,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  Star,
  Wallet,
  X,
} from '@auction-ng/ui/web/icons';
import { apiUrl, realtimeUrl, useBuyer } from '../lib/session';
import { SUPPORT_READ } from '../lib/support-unread';

// The buyer's Help home and chat (support part 3b, mockup
// docs/design/buyer-support-chat.png): help search and chat starters, their
// conversations, then a chat with the assistant and, when needed, a person.

type Client = ReturnType<typeof createSupportClient>;
type Live = ReturnType<typeof connectSupportLive>;
type View =
  | { kind: 'home' }
  | { kind: 'new'; choice?: string; draft?: string }
  | { kind: 'chat'; id: string };

const lagosTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const lagosDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const lagosWhen = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const dayLabel = (iso: string) => {
  const day = lagosDay.format(new Date(iso));
  return day === lagosDay.format(new Date()) ? 'Today' : day;
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join('') || 'GD';
const ordinal = (n: number) =>
  n +
  (n % 100 >= 11 && n % 100 <= 13
    ? 'th'
    : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'));
const statusOf = (failure: unknown) =>
  failure && typeof failure === 'object' && 'status' in failure
    ? Number(failure.status)
    : 0;

// Chat starters on the Help home; the ids are the assistant's topics.
const starters = [
  { id: 'topup', label: 'Top-up not showing', icon: Wallet, topic: 'payments' },
  {
    id: 'pickup',
    label: 'Pickup and collection',
    icon: PackageCheck,
    topic: 'pickup',
  },
  {
    id: 'refund',
    label: 'Returns and refunds',
    icon: RotateCcw,
    topic: 'condition',
  },
  { id: 'bidding', label: 'Bids and winning', icon: Gavel, topic: 'bidding' },
] as const;
const topicFor = (choice?: string): SupportCreate['topic'] =>
  choice === 'account'
    ? 'account'
    : (starters.find((s) => s.id === choice)?.topic ?? 'other');

function useClients() {
  const { tokens, deviceId, renewSession } = useBuyer();
  const client = useMemo(
    () =>
      tokens
        ? createSupportClient(
            apiUrl,
            { accessToken: tokens.accessToken, deviceId },
            false,
            async (failed) => {
              const fresh = await renewSession(failed);
              return fresh?.user.id === tokens.user.id
                ? { accessToken: fresh.accessToken, deviceId }
                : null;
            },
          )
        : null,
    // The client renews its own token; recreate only for another buyer.
    [tokens?.user.id, deviceId, renewSession],
  );
  return {
    client,
    tokens,
    deviceId,
    firstName: tokens?.user.name.split(/\s+/)[0] ?? '',
  };
}

export function BuyerHelp({
  popup = false,
  initialId = '',
  startNew = false,
  draft = '',
  onClose,
}: {
  popup?: boolean;
  initialId?: string;
  startNew?: boolean;
  /** Text to start a new chat with, such as an order link. */
  draft?: string;
  onClose?: () => void;
}) {
  const { client, tokens, deviceId, firstName } = useClients();
  const [view, setView] = useState<View>(
    initialId
      ? { kind: 'chat', id: initialId }
      : startNew || draft
        ? { kind: 'new', draft }
        : { kind: 'home' },
  );
  // One socket for the whole panel: changes, typing and "Seen".
  const [live, setLive] = useState<Live | null>(null);
  const [connected, setConnected] = useState(false);
  // "Reconnecting" only after a live connection dropped, not before the
  // first one.
  const [lost, setLost] = useState(false);
  const everConnected = useRef(false);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());
  useEffect(() => {
    if (!tokens) return;
    const socket = connectSupportLive(
      realtimeUrl,
      { accessToken: tokens.accessToken, deviceId },
      {
        onChange: (id) =>
          listeners.current.forEach((l) => l({ type: 'change', id })),
        onStatus: (on) => {
          setConnected(on);
          if (on) everConnected.current = true;
          setLost(!on && everConnected.current);
        },
        onTyping: (event) =>
          listeners.current.forEach((l) => l({ type: 'typing', event })),
        onSeen: (event) =>
          listeners.current.forEach((l) =>
            l({ type: 'seen', id: event.conversationId }),
          ),
      },
    );
    setLive(socket);
    return () => socket.close();
    // A new token reconnects; the socket itself retries quietly.
  }, [tokens?.accessToken, deviceId]);
  const subscribe = useCallback((listener: (e: LiveEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  if (!client || !tokens) return <p role="status">Opening help…</p>;
  const close = onClose && (
    <div className="agn-help-chat-window">
      <button type="button" aria-label="Minimise chat" onClick={onClose}>
        <Minus size={20} aria-hidden />
      </button>
      <button type="button" aria-label="Close chat" onClick={onClose}>
        <X size={20} aria-hidden />
      </button>
    </div>
  );
  return (
    <div className={`agn-help-chat${popup ? ' agn-help-chat--popup' : ''}`}>
      {view.kind === 'home' ? (
        <HelpHome
          client={client}
          firstName={firstName}
          windowButtons={close}
          onStart={(choice) => setView({ kind: 'new', choice })}
          onOpen={(id) => setView({ kind: 'chat', id })}
        />
      ) : view.kind === 'new' ? (
        <NewChat
          client={client}
          choice={view.choice}
          draft={view.draft}
          windowButtons={close}
          onBack={() => setView({ kind: 'home' })}
          onCreated={(id) => setView({ kind: 'chat', id })}
        />
      ) : (
        <Chat
          key={view.id}
          id={view.id}
          client={client}
          live={live}
          connected={connected}
          lost={lost}
          subscribe={subscribe}
          windowButtons={close}
          onBack={() => setView({ kind: 'home' })}
        />
      )}
    </div>
  );
}
type LiveEvent =
  | { type: 'change'; id: string }
  | { type: 'seen'; id: string }
  | {
      type: 'typing';
      event: {
        conversationId: string;
        by: string;
        name: string;
        typing: boolean;
        note: boolean;
      };
    };

function Header({
  title,
  sub,
  avatar,
  onBack,
  windowButtons,
}: {
  title: string;
  sub?: ReactNode;
  avatar?: ReactNode;
  onBack?: () => void;
  windowButtons?: ReactNode;
}) {
  return (
    <header className="agn-help-chat-head">
      {onBack && (
        <button type="button" aria-label="Back to help" onClick={onBack}>
          <ArrowLeft size={20} aria-hidden />
        </button>
      )}
      {avatar}
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {windowButtons}
    </header>
  );
}
const BotAvatar = () => (
  <span className="agn-help-avatar agn-help-avatar--bot" aria-hidden>
    <Bot size={16} />
  </span>
);
const PersonAvatar = ({ name }: { name: string }) => (
  <span className="agn-help-avatar" aria-hidden>
    {initials(name)}
  </span>
);

// ── Help home ──────────────────────────────────────────────────────────
function HelpHome({
  client,
  firstName,
  windowButtons,
  onStart,
  onOpen,
}: {
  client: Client;
  firstName: string;
  windowButtons?: ReactNode;
  onStart: (choice?: string) => void;
  onOpen: (id: string) => void;
}) {
  const [home, setHome] = useState<SupportHome>();
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<HelpArticleSummary[] | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const help = useMemo(() => createHelpClient(apiUrl), []);
  const load = useCallback(() => {
    setFailed(false);
    client
      .home()
      .then(setHome)
      .catch(() => setFailed(true));
  }, [client]);
  useEffect(() => {
    load();
    const resume = () => load();
    window.addEventListener('online', resume);
    return () => window.removeEventListener('online', resume);
  }, [load]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults(null);
      return;
    }
    let active = true;
    const t = setTimeout(() => {
      help
        .list({ q: term, limit: 5 })
        .then((page) => {
          if (!active) return;
          setSearchFailed(false);
          setResults(page.items);
        })
        .catch(() => active && setSearchFailed(true));
    }, 250);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [q, help]);
  return (
    <>
      <Header
        title="Help"
        sub="GiddyDeal support"
        windowButtons={windowButtons}
      />
      <div className="agn-help-home">
        <section className="agn-help-hello">
          <h3>{firstName ? `Hi ${firstName}` : 'Hi there'}</h3>
          <p>How can we help today?</p>
          <label className="agn-help-search-box">
            <Search size={18} aria-hidden />
            <span className="agn-sr-only">Search help articles</span>
            <input
              type="search"
              value={q}
              maxLength={80}
              placeholder="Search help articles"
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </section>
        {results !== null || searchFailed ? (
          <section aria-label="Help articles found">
            <h4 className="agn-help-label">Articles</h4>
            {searchFailed ? (
              <p className="agn-help-quiet">
                Search didn’t work. Check your connection and try again.
              </p>
            ) : results?.length ? (
              <ul className="agn-help-list">
                {results.map((a) => (
                  <li key={a.slug}>
                    <a href={`/help/${a.slug}`}>
                      <span className="agn-help-list-icon" aria-hidden>
                        <BookOpen size={18} />
                      </span>
                      <span className="agn-help-list-main">
                        <b>{a.title}</b>
                        {a.summary && <small>{a.summary}</small>}
                      </span>
                      <ChevronRight size={18} aria-hidden />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="agn-help-quiet">
                No article matches “{q.trim()}”. Chat with us and we’ll help.
              </p>
            )}
          </section>
        ) : (
          <section aria-label="Popular">
            <h4 className="agn-help-label">Popular</h4>
            <ul className="agn-help-list">
              {starters.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => onStart(s.id)}>
                    <span className="agn-help-list-icon" aria-hidden>
                      <s.icon size={18} />
                    </span>
                    <span className="agn-help-list-main">
                      <b>{s.label}</b>
                    </span>
                    <ChevronRight size={18} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <a className="agn-help-all" href="/help">
              Browse all help articles
            </a>
          </section>
        )}
        <section aria-label="Your conversations">
          <h4 className="agn-help-label">Your conversations</h4>
          {failed ? (
            <p className="agn-help-quiet">
              Your conversations couldn’t be loaded.{' '}
              <button type="button" className="agn-help-link" onClick={load}>
                Try again
              </button>
            </p>
          ) : !home ? (
            <div
              className="agn-help-skeleton"
              aria-busy="true"
              aria-label="Loading your conversations"
            />
          ) : !home.conversations.length ? (
            <p className="agn-help-quiet">
              No conversations yet. Start one below whenever you need us.
            </p>
          ) : (
            <ul className="agn-help-list">
              {home.conversations.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onOpen(c.id)}>
                    {c.agentName ? (
                      <PersonAvatar name={c.agentName} />
                    ) : (
                      <BotAvatar />
                    )}
                    <span className="agn-help-list-main">
                      <b>
                        {c.subject} · {c.ticketNo}
                      </b>
                      <small>
                        {c.state === 'solved' || c.state === 'closed'
                          ? 'Solved · '
                          : ''}
                        {c.previewFrom === 'you'
                          ? 'You: '
                          : c.previewFrom === 'staff' && c.agentName
                            ? `${c.agentName}: `
                            : ''}
                        {c.preview}
                      </small>
                    </span>
                    {c.unread > 0 && (
                      <span
                        className="agn-help-unread"
                        aria-label={`${c.unread} new ${c.unread === 1 ? 'reply' : 'replies'}`}
                      >
                        {c.unread}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <footer className="agn-help-home-foot">
        <button
          type="button"
          className="agn-help-cta"
          onClick={() => onStart()}
        >
          <MessageCircle size={20} aria-hidden /> Chat with us
        </button>
        <p>
          {home?.closedNote ??
            (home?.replyMinutes
              ? `Usually replies in about ${home.replyMinutes} ${home.replyMinutes === 1 ? 'minute' : 'minutes'}`
              : 'The assistant answers straight away')}
        </p>
      </footer>
    </>
  );
}

// ── Starting a chat ────────────────────────────────────────────────────
function NewChat({
  client,
  choice,
  draft = '',
  windowButtons,
  onBack,
  onCreated,
}: {
  client: Client;
  choice?: string;
  draft?: string;
  windowButtons?: ReactNode;
  onBack: () => void;
  onCreated: (id: string) => void;
}) {
  const [greeting, setGreeting] = useState<SupportAssistantGreeting>();
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The same key on a retry, so a slow network never opens two chats.
  const attempt = useRef<SupportCreate | null>(null);
  useEffect(() => {
    client
      .greeting()
      .then(setGreeting)
      .catch(() => setFailed(true));
  }, [client]);
  const start = useCallback(
    async (input?: { choice?: string; label?: string; text?: string }) => {
      if (busy) return;
      if (input) {
        const text = (input.text ?? input.label ?? '').trim();
        const subject =
          input.label ??
          (text.length >= 3 ? text.slice(0, 80) : 'Support request');
        attempt.current = {
          subject,
          topic: topicFor(input.choice),
          text,
          reference: '',
          human: input.choice === 'human',
          ...(input.choice && input.choice !== 'human'
            ? { choice: input.choice }
            : {}),
          idempotencyKey: crypto.randomUUID(),
        };
      }
      const request = attempt.current;
      if (!request) return;
      setBusy(true);
      setError('');
      try {
        const row = await client.create(request);
        attempt.current = null;
        onCreated(row.id);
      } catch (failure) {
        const status = statusOf(failure);
        if ([400, 409, 422, 429].includes(status)) attempt.current = null;
        setError(
          status === 400
            ? 'You can start up to a few chats a day. Reply in an existing conversation instead.'
            : status === 429
              ? 'Too many messages at once. Wait a moment and try again.'
              : 'Not sent. Check your connection and try again.',
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, client, onCreated],
  );
  // A chat started from a Help home topic sends that topic straight away.
  const auto = useRef(false);
  useEffect(() => {
    if (!choice || auto.current || !greeting) return;
    const label = greeting.actions.find((a) => a.id === choice)?.label;
    if (!label) return;
    auto.current = true;
    void start({ choice, label });
  }, [choice, greeting, start]);
  return (
    <>
      <Header
        title="GiddyDeal assistant"
        sub="Answers straight away"
        avatar={<BotAvatar />}
        onBack={onBack}
        windowButtons={windowButtons}
      />
      <div className="agn-help-thread" aria-live="polite">
        {failed ? (
          <div className="agn-help-msg" data-side="bot">
            <BotAvatar />
            <div className="agn-help-bubble">
              Hi, how can we help? Type your question below.
            </div>
          </div>
        ) : !greeting ? (
          <div
            className="agn-help-skeleton"
            aria-busy="true"
            aria-label="Loading"
          />
        ) : (
          <>
            {greeting.closedNote && (
              <p className="agn-help-chip">{greeting.closedNote}</p>
            )}
            <div className="agn-help-msg" data-side="bot">
              <BotAvatar />
              <div className="agn-help-bubble">{greeting.text}</div>
            </div>
            <QuickReplies
              actions={greeting.actions}
              disabled={busy}
              onPick={(a) => void start({ choice: a.id, label: a.label })}
            />
          </>
        )}
        {busy && <p className="agn-help-sending">Sending…</p>}
        {error && (
          <p className="agn-help-error" role="alert">
            {error}{' '}
            {attempt.current && (
              <button
                type="button"
                className="agn-help-link"
                onClick={() => void start()}
              >
                Retry
              </button>
            )}
          </p>
        )}
      </div>
      <Composer
        initial={draft}
        disabled={busy}
        attachments={false}
        onSend={(text) => start({ text })}
      />
    </>
  );
}
function QuickReplies({
  actions,
  disabled,
  onPick,
}: {
  actions: { id: string; label: string }[];
  disabled: boolean;
  onPick: (action: { id: string; label: string }) => void;
}) {
  if (!actions.length) return null;
  return (
    <div
      className="agn-help-replies"
      role="group"
      aria-label="Choose an answer"
    >
      {actions.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={disabled}
          data-person={a.id === 'human' || undefined}
          onClick={() => onPick(a)}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}

// ── The chat ───────────────────────────────────────────────────────────
type Pending = {
  key: string;
  text: string;
  images: { mime: 'image/jpeg'; data: string }[];
  choice?: string;
  failed: boolean;
};
function Chat({
  id,
  client,
  live,
  connected,
  lost,
  subscribe,
  windowButtons,
  onBack,
}: {
  id: string;
  client: Client;
  live: Live | null;
  connected: boolean;
  lost: boolean;
  subscribe: (listener: (e: LiveEvent) => void) => () => void;
  windowButtons?: ReactNode;
  onBack: () => void;
}) {
  const [row, setRow] = useState<SupportConversation>();
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const [staffSeen, setStaffSeen] = useState(-1);
  const [status, setStatus] = useState<SupportChatStatus>();
  const [failed, setFailed] = useState(false);
  const [gone, setGone] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [notice, setNotice] = useState('');
  const [typing, setTyping] = useState('');
  const [imagesEnabled, setImagesEnabled] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const seenSent = useRef(-1);

  const refresh = useCallback(async () => {
    if (!navigator.onLine) return;
    try {
      const [detail, page, chat] = await Promise.all([
        client.get(id),
        client.messages(id),
        client.status(id),
      ]);
      setRow(detail);
      // Keep older pages the buyer already opened.
      setMessages((current) => {
        const latest = new Map(page.items.map((m) => [m.id, m]));
        const kept = current.filter(
          (m) =>
            !latest.has(m.id) &&
            m.sequence < (page.items.at(-1)?.sequence ?? 0),
        );
        return [...kept, ...[...page.items].reverse()].sort(
          (a, b) => a.sequence - b.sequence,
        );
      });
      setOlder((value) => value ?? page.nextCursor);
      setStaffSeen(page.staffSeen?.sequence ?? -1);
      setStatus(chat);
      setFailed(false);
    } catch (failure) {
      if ([403, 404].includes(statusOf(failure))) setGone(true);
      else setFailed(true);
    }
  }, [client, id]);
  useEffect(() => {
    void refresh();
    client
      .availability()
      .then((a) => setImagesEnabled(a.attachmentsEnabled === true))
      .catch(() => undefined);
  }, [refresh, client]);
  // Live changes refresh at once; without a socket, check every 5 s.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribe((e) => {
      if (e.type === 'typing') {
        if (
          e.event.conversationId !== id ||
          e.event.by !== 'staff' ||
          e.event.note
        )
          return;
        setTyping(e.event.typing ? (e.event.name.split(/\s+/)[0] ?? '') : '');
        return;
      }
      if (e.id && e.id !== id) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 150);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [subscribe, id, refresh]);
  useEffect(() => {
    if (connected) return;
    const t = setInterval(() => !document.hidden && void refresh(), 5000);
    const resume = () => void refresh();
    window.addEventListener('online', resume);
    window.addEventListener('focus', resume);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', resume);
      window.removeEventListener('focus', resume);
    };
  }, [connected, refresh]);
  // Typing stops by itself if a "stopped" ping goes missing.
  useEffect(() => {
    if (!typing) return;
    const t = setTimeout(() => setTyping(''), 6000);
    return () => clearTimeout(t);
  }, [typing]);
  // A new reply hides the typing dots.
  const last = messages.at(-1);
  useEffect(() => {
    if (last && last.author !== 'buyer') setTyping('');
  }, [last?.id]);
  // Tell staff what the buyer has seen.
  useEffect(() => {
    if (!last || document.hidden || last.sequence <= seenSent.current) return;
    seenSent.current = last.sequence;
    void client
      .seen(id, last.sequence)
      .then(() => window.dispatchEvent(new Event(SUPPORT_READ)))
      .catch(() => {
        seenSent.current = -1;
      });
  }, [last?.sequence, client, id]);
  useEffect(() => {
    if (atBottom.current && box.current)
      box.current.scrollTop = box.current.scrollHeight;
  }, [messages.length, pending.length, typing, status?.rating.canRate]);

  async function deliver(item: Pending) {
    setPending((list) =>
      list.map((p) => (p.key === item.key ? { ...p, failed: false } : p)),
    );
    try {
      await client.send(id, {
        text: item.text,
        images: item.images,
        ...(item.choice ? { choice: item.choice } : {}),
        idempotencyKey: item.key,
      });
      setPending((list) => list.filter((p) => p.key !== item.key));
      atBottom.current = true;
      await refresh();
    } catch (failure) {
      const code = statusOf(failure);
      if (code === 409 || code === 400 || code === 413) {
        setPending((list) => list.filter((p) => p.key !== item.key));
        setNotice(
          code === 409
            ? item.choice
              ? 'That option is no longer available. Choose again.'
              : 'This conversation changed. Here are the latest messages.'
            : 'That message couldn’t be sent. Check the text and pictures.',
        );
        void refresh();
      } else
        setPending((list) =>
          list.map((p) => (p.key === item.key ? { ...p, failed: true } : p)),
        );
    }
  }
  function queue(
    text: string,
    images: Pending['images'] = [],
    choice?: string,
  ) {
    const item: Pending = {
      key: crypto.randomUUID(),
      text,
      images,
      choice,
      failed: false,
    };
    // Sending always brings the newest messages into view.
    atBottom.current = true;
    setNotice('');
    setPending((list) => [...list, item]);
    live?.typing(id, false);
    void deliver(item);
  }
  async function act(action: 'reopen') {
    if (!row) return;
    try {
      await client.action(id, {
        action,
        expectedVersion: row.version,
        idempotencyKey: crypto.randomUUID(),
      });
      await refresh();
    } catch {
      setNotice('That didn’t work. Check your connection and try again.');
      void refresh();
    }
  }

  if (gone)
    return (
      <>
        <Header
          title="Conversation"
          onBack={onBack}
          windowButtons={windowButtons}
        />
        <p className="agn-help-empty">
          This conversation isn’t available. Go back to see your conversations.
        </p>
      </>
    );
  const solved = row?.status === 'resolved';
  const agent = row?.mode === 'human' ? row.assigneeName : null;
  const withAssistant = row?.mode === 'assistant';
  const latestActions =
    withAssistant && !solved && last?.author === 'assistant' && !pending.length
      ? last.actions
      : [];
  const lastMine = [...messages].reverse().find((m) => m.author === 'buyer');
  let day = '';
  return (
    <>
      <Header
        title={
          withAssistant
            ? 'GiddyDeal assistant'
            : agent
              ? `${agent.split(/\s+/)[0]} · Support`
              : row
                ? 'Waiting for a person'
                : 'Conversation'
        }
        sub={
          withAssistant
            ? 'Answers straight away'
            : status
              ? `Ticket ${status.ticketNo}${lost ? ' · Reconnecting…' : ''}`
              : undefined
        }
        avatar={
          withAssistant ? (
            <BotAvatar />
          ) : agent ? (
            <PersonAvatar name={agent} />
          ) : null
        }
        onBack={onBack}
        windowButtons={windowButtons}
      />
      <div
        className="agn-help-thread"
        ref={box}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {!row && !failed && (
          <div
            className="agn-help-skeleton"
            aria-busy="true"
            aria-label="Loading your conversation"
          />
        )}
        {failed && !row && (
          <p className="agn-help-error" role="alert">
            Your conversation couldn’t be loaded.{' '}
            <button
              type="button"
              className="agn-help-link"
              onClick={() => void refresh()}
            >
              Try again
            </button>
          </p>
        )}
        {older && (
          <button
            type="button"
            className="agn-help-older"
            onClick={() => {
              atBottom.current = false;
              void client
                .messages(id, older)
                .then((page) => {
                  setMessages((m) => [...[...page.items].reverse(), ...m]);
                  setOlder(page.nextCursor);
                })
                .catch(() =>
                  setNotice('Older messages didn’t load. Try again.'),
                );
            }}
          >
            Show earlier messages
          </button>
        )}
        {messages.map((m) => {
          const label = dayLabel(m.createdAt);
          const chip =
            label !== day ? (
              <p className="agn-help-chip" key={'d' + m.id}>
                {label} {lagosTime.format(new Date(m.createdAt))}
              </p>
            ) : null;
          day = label;
          if (m.author === 'system')
            return [
              chip,
              <p
                key={m.id}
                className="agn-help-chip"
                data-tone={/joined/.test(m.text) ? 'joined' : undefined}
              >
                {m.text}
              </p>,
            ];
          const side =
            m.author === 'buyer'
              ? 'me'
              : m.author === 'assistant'
                ? 'bot'
                : 'staff';
          return [
            chip,
            <div key={m.id} className="agn-help-msg" data-side={side}>
              {side === 'bot' ? (
                <BotAvatar />
              ) : side === 'staff' ? (
                <PersonAvatar name={m.authorName} />
              ) : null}
              <div className="agn-help-msg-body">
                {(m.text || m.deleted) && (
                  <div className="agn-help-bubble">
                    {m.deleted ? <em>Message deleted</em> : m.text}
                  </div>
                )}
                {!m.deleted && m.attachments.length > 0 && (
                  <Files client={client} files={m.attachments} />
                )}
                {!m.deleted && m.cards.length > 0 && (
                  <Cards client={client} conversationId={id} refs={m.cards} />
                )}
                <small>
                  {side === 'staff' && `${m.authorName.split(/\s+/)[0]} · `}
                  {lagosTime.format(new Date(m.createdAt))}
                  {m.editedAt && !m.deleted && ' · edited'}
                  {m.id === lastMine?.id &&
                    (staffSeen >= m.sequence ? (
                      <span className="agn-help-tick">
                        <CheckCheck size={14} aria-hidden /> Seen
                      </span>
                    ) : (
                      <span className="agn-help-tick">
                        <Check size={14} aria-hidden /> Sent
                      </span>
                    ))}
                </small>
              </div>
            </div>,
          ];
        })}
        {pending.map((p) => (
          <div key={p.key} className="agn-help-msg" data-side="me" data-pending>
            <div className="agn-help-msg-body">
              {p.text && <div className="agn-help-bubble">{p.text}</div>}
              {p.images.map((img, i) => (
                <img
                  key={i}
                  className="agn-help-photo"
                  src={`data:${img.mime};base64,${img.data}`}
                  alt="Picture you’re sending"
                />
              ))}
              <small>
                {p.failed ? (
                  <>
                    Not sent.{' '}
                    <button
                      type="button"
                      className="agn-help-link"
                      onClick={() => void deliver(p)}
                    >
                      Retry
                    </button>
                  </>
                ) : (
                  'Sending…'
                )}
              </small>
            </div>
          </div>
        ))}
        <QuickReplies
          actions={latestActions}
          disabled={false}
          onPick={(a) => queue(a.label, [], a.id)}
        />
        {status?.queue && (
          <p className="agn-help-chip">
            You’re {ordinal(status.queue.position)} in line
            {status.queue.waitMinutes
              ? ` · about ${status.queue.waitMinutes} min`
              : ''}
          </p>
        )}
        {status?.closedNote && (
          <p className="agn-help-chip">{status.closedNote}</p>
        )}
        {typing && (
          <div className="agn-help-msg" data-side="staff" role="status">
            <PersonAvatar name={typing} />
            <div className="agn-help-msg-body">
              <div className="agn-help-bubble agn-help-dots" aria-hidden>
                <i />
                <i />
                <i />
              </div>
              <small>{typing} is typing…</small>
            </div>
          </div>
        )}
        {solved && status && (
          <Rating client={client} id={id} status={status} onRated={setStatus} />
        )}
        {notice && (
          <p className="agn-help-error" role="alert">
            {notice}
          </p>
        )}
      </div>
      {solved ? (
        <div className="agn-help-solved">
          <p>This conversation is solved.</p>
          <button
            type="button"
            className="agn-help-link"
            onClick={() => void act('reopen')}
          >
            Reopen it
          </button>
        </div>
      ) : (
        <Composer
          disabled={!row}
          attachments={imagesEnabled}
          onTyping={(on) => live?.typing(id, on)}
          onSend={async (text, images) => queue(text, images)}
        />
      )}
    </>
  );
}

function Composer({
  initial = '',
  disabled,
  attachments,
  onTyping,
  onSend,
}: {
  initial?: string;
  disabled: boolean;
  attachments: boolean;
  onTyping?: (typing: boolean) => void;
  onSend: (text: string, images: Pending['images']) => Promise<void> | void;
}) {
  const [text, setText] = useState(initial);
  const [images, setImages] = useState<Pending['images']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lastPing = useRef(0);
  const send = () => {
    const value = text.trim();
    if ((!value && !images.length) || disabled) return;
    void onSend(value, images);
    setText('');
    setImages([]);
    onTyping?.(false);
    lastPing.current = 0;
  };
  return (
    <form
      className="agn-help-composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {images.length > 0 && (
        <div className="agn-help-pending-files">
          {images.map((img, i) => (
            <span key={i}>
              <img
                src={`data:${img.mime};base64,${img.data}`}
                alt={`Picture ${i + 1}`}
              />
              <button
                type="button"
                aria-label={`Remove picture ${i + 1}`}
                onClick={() =>
                  setImages((list) => list.filter((_, j) => j !== i))
                }
              >
                <X size={14} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      {error && (
        <p className="agn-help-error" role="alert">
          {error}
        </p>
      )}
      <div className="agn-help-composer-row">
        {attachments && (
          <label
            className="agn-help-attach"
            aria-disabled={busy || images.length >= supportRules.maxImages}
          >
            <Paperclip size={20} aria-hidden />
            <span className="agn-sr-only">Add a picture</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={
                disabled || busy || images.length >= supportRules.maxImages
              }
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setBusy(true);
                setError('');
                compressSupportImage(file)
                  .then((img) =>
                    setImages((list) =>
                      list.length < supportRules.maxImages
                        ? [...list, img]
                        : list,
                    ),
                  )
                  .catch((cause: unknown) =>
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : 'That picture couldn’t be added.',
                    ),
                  )
                  .finally(() => setBusy(false));
              }}
            />
          </label>
        )}
        <label className="agn-help-input">
          <span className="agn-sr-only">Your message</span>
          <textarea
            rows={1}
            value={text}
            maxLength={supportRules.maxText}
            placeholder="Type a message…"
            disabled={disabled}
            onChange={(e) => {
              setText(e.target.value);
              const now = Date.now();
              if (onTyping && e.target.value && now - lastPing.current > 2000) {
                lastPing.current = now;
                onTyping(true);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
        </label>
        <button
          type="submit"
          className="agn-help-send"
          aria-label="Send message"
          disabled={disabled || busy || (!text.trim() && !images.length)}
        >
          <Send size={18} aria-hidden />
        </button>
      </div>
      <small className="agn-help-safety">
        Never share passwords, codes, BVN or full card details.
      </small>
    </form>
  );
}

function Files({
  client,
  files,
}: {
  client: Client;
  files: SupportMessage['attachments'];
}) {
  return (
    <div className="agn-help-files">
      {files.map((f) =>
        f.mime === 'application/pdf' ? (
          <PdfFile
            key={f.id}
            client={client}
            id={f.id}
            name={f.name ?? 'document.pdf'}
          />
        ) : (
          <Photo key={f.id} client={client} id={f.id} />
        ),
      )}
    </div>
  );
}
function PdfFile({
  client,
  id,
  name,
}: {
  client: Client;
  id: string;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="agn-help-file"
      onClick={() =>
        void client
          .attachment(id)
          .then((blob) => saveSupportFile(blob, name))
          .catch(() => setFailed(true))
      }
    >
      <FileText size={18} aria-hidden />
      {failed ? 'Download failed. Try again.' : name}
    </button>
  );
}
function Photo({ client, id }: { client: Client; id: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = '';
    let active = true;
    client
      .attachment(id, 'thumb')
      .then((blob) => {
        url = URL.createObjectURL(blob);
        if (active) setSrc(url);
        else URL.revokeObjectURL(url);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, id]);
  if (failed)
    return <span className="agn-help-quiet">Picture unavailable.</span>;
  if (!src)
    return (
      <span
        className="agn-help-photo is-loading"
        aria-label="Loading picture"
      />
    );
  return (
    <button
      type="button"
      className="agn-help-photo-button"
      aria-label="Open the full picture"
      onClick={() =>
        void client
          .attachment(id)
          .then((blob) =>
            window.open(URL.createObjectURL(blob), '_blank', 'noopener'),
          )
          .catch(() => setFailed(true))
      }
    >
      <img className="agn-help-photo" src={src} alt="" />
    </button>
  );
}

function Cards({
  client,
  conversationId,
  refs,
}: {
  client: Client;
  conversationId: string;
  refs: SupportCardRef[];
}) {
  const [cards, setCards] = useState<SupportCard[]>();
  const key = refs.map(supportCardKey).join(',');
  useEffect(() => {
    let active = true;
    client
      .cards(conversationId, refs)
      .then((r) => active && setCards(r.items))
      .catch(() => active && setCards([]));
    return () => {
      active = false;
    };
  }, [client, conversationId, key]);
  if (!cards)
    return <span className="agn-help-card is-loading" aria-label="Loading" />;
  return (
    <div className="agn-help-cards">
      {cards.map((card, i) => (
        <CardView key={card.ref + i} card={card} />
      ))}
    </div>
  );
}
function CardView({ card }: { card: SupportCard }) {
  if (card.type === 'missing')
    return (
      <div className="agn-help-card is-missing">This link can’t be shown.</div>
    );
  if (card.type === 'transfer')
    return (
      <div className="agn-help-card agn-help-card--transfer">
        <b>Transfer found</b>
        <dl>
          <div>
            <dt>Amount</dt>
            <dd>{formatNaira(card.amountKobo)}</dd>
          </div>
          <div>
            <dt>Received</dt>
            <dd>{lagosWhen.format(new Date(card.receivedAt))}</dd>
          </div>
          <div>
            <dt>Wallet</dt>
            <dd data-tone={card.credited ? 'good' : 'warn'}>
              {card.credited ? 'Credited' : 'Not credited yet'}
            </dd>
          </div>
        </dl>
      </div>
    );
  if (card.type === 'article')
    return (
      <a className="agn-help-card agn-help-card--link" href={card.path}>
        <BookOpen size={18} aria-hidden />
        <span>
          <b>{card.title}</b>
          <small>Help article</small>
        </span>
      </a>
    );
  if (card.type === 'pickup')
    return (
      <a className="agn-help-card agn-help-card--link" href={card.path}>
        <PackageCheck size={18} aria-hidden />
        <span>
          <b>Pickup for {card.invoiceNumber}</b>
          <small>
            {card.hub} ·{' '}
            {card.slotAt
              ? lagosWhen.format(new Date(card.slotAt))
              : 'Choose a pickup time'}
          </small>
        </span>
      </a>
    );
  if (card.type === 'wallet')
    return (
      <a className="agn-help-card agn-help-card--link" href={card.path}>
        <Wallet size={18} aria-hidden />
        <span>
          <b>Your wallet</b>
          <small>{formatNaira(card.availableKobo)} available</small>
        </span>
      </a>
    );
  if (card.type === 'invoice')
    return (
      <a className="agn-help-card agn-help-card--link" href={card.path}>
        <Landmark size={18} aria-hidden />
        <span>
          <b>Invoice {card.number}</b>
          <small>
            {formatNaira(card.totalKobo)} · {card.status.replace(/_/g, ' ')}
          </small>
        </span>
      </a>
    );
  return (
    <a className="agn-help-card agn-help-card--lot" href={card.path}>
      {card.imageUrl ? (
        <img src={card.imageUrl} alt="" loading="lazy" />
      ) : (
        <span aria-hidden />
      )}
      <span>
        <b>{card.title}</b>
        <small>
          {formatNaira(card.priceKobo)}
          {card.position === 'winning'
            ? ' · you’re winning'
            : card.position === 'outbid'
              ? ' · you were outbid'
              : card.position === 'won'
                ? ' · you won'
                : ''}
          {card.state === 'live'
            ? ` · ends ${lagosTime.format(new Date(card.endAt))}`
            : card.state === 'ended'
              ? ' · ended'
              : ''}
        </small>
      </span>
    </a>
  );
}

function Rating({
  client,
  id,
  status,
  onRated,
}: {
  client: Client;
  id: string;
  status: SupportChatStatus;
  onRated: (status: SupportChatStatus) => void;
}) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  if (status.rating.stars)
    return (
      <p className="agn-help-chip" data-tone="joined">
        Thanks for rating us {status.rating.stars} out of 5.
      </p>
    );
  if (!status.rating.canRate) return null;
  return (
    <form
      className="agn-help-rate"
      onSubmit={(e) => {
        e.preventDefault();
        if (!stars) return;
        setBusy(true);
        setError('');
        client
          .rate(id, {
            stars,
            comment: comment.trim(),
            idempotencyKey: key.current,
          })
          .then(onRated)
          .catch(() => setError('Your rating wasn’t sent. Try again.'))
          .finally(() => setBusy(false));
      }}
    >
      <b>How did we do?</b>
      <div
        className="agn-help-stars"
        role="radiogroup"
        aria-label="Your rating"
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={stars === n}
            aria-label={`${n} out of 5`}
            data-on={n <= stars || undefined}
            onClick={() => setStars(n)}
          >
            <Star size={26} aria-hidden />
          </button>
        ))}
      </div>
      <label className="agn-help-input">
        <span className="agn-sr-only">Anything to add? (optional)</span>
        <textarea
          rows={2}
          maxLength={500}
          value={comment}
          placeholder="Anything to add? (optional)"
          onChange={(e) => setComment(e.target.value)}
        />
      </label>
      {error && (
        <p className="agn-help-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="agn-help-cta" disabled={!stars || busy}>
        {busy ? 'Sending…' : 'Send rating'}
      </button>
    </form>
  );
}
