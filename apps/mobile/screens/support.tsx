import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Camera,
  Check,
  CheckCheck,
  ChevronRight,
  FileText,
  Gavel,
  Landmark,
  MessageCircle,
  PackageCheck,
  Paperclip,
  RotateCcw,
  Search,
  Send,
  Star,
  Wallet,
  X,
} from 'lucide-react-native';
import {
  createSupportClient,
  connectSupportLive,
} from '@auction-ng/api-client/support';
import { createHelpClient } from '@auction-ng/api-client/help';
import { ApiError } from '@auction-ng/api-client/auth';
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
import { mobileTheme as t } from '@auction-ng/ui';
import { Private } from '../components/ui/page';
import { n } from '../components/ui/native-styles';
import { supportStyles as st } from '../components/ui/support-styles';
import { apiUrl, realtimeUrl, webUrl } from '../lib/config';
import { useSession } from '../lib/session';
import {
  addOlderSupportMessages,
  mergeSupportMessages,
  supportCardTarget,
  supportChatTitle,
  supportCreateRequest,
  supportInitials,
  supportLatestActions,
  supportPreviewLine,
  supportQueueLine,
  supportReplyLine,
} from '../lib/support-chat';

// The buyer's Help home and chat (support part 3b), the same as the
// website's: help search and chat starters, their conversations, then the
// assistant and, when needed, a person. Mockup:
// docs/design/buyer-support-chat.png.

type Client = ReturnType<typeof createSupportClient>;
type Live = ReturnType<typeof connectSupportLive>;
type Screen =
  | { kind: 'home' }
  | { kind: 'new'; choice?: string; draft?: string }
  | { kind: 'chat'; id: string };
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
type Image64 = { mime: 'image/jpeg'; data: string };
type Pending = {
  key: string;
  text: string;
  images: Image64[];
  choice?: string;
  failed: boolean;
};
const colors = t.colors;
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
const statusOf = (failure: unknown) =>
  failure instanceof ApiError ? failure.status : 0;
const starterIcons = {
  topup: Wallet,
  pickup: PackageCheck,
  refund: RotateCcw,
  bidding: Gavel,
} as const;
const starters = [
  { id: 'topup', label: 'Top-up not showing' },
  { id: 'pickup', label: 'Pickup and collection' },
  { id: 'refund', label: 'Returns and refunds' },
  { id: 'bidding', label: 'Bids and winning' },
] as const;

export default function SupportScreen() {
  const params = useLocalSearchParams<{
    conversation?: string;
    draft?: string;
  }>();
  return (
    <SafeAreaView style={st.screenTop} edges={['top', 'left', 'right']}>
      <SafeAreaView style={st.screen} edges={['bottom']}>
        <Private>
          <BuyerHelp
            initialId={
              /^[a-f0-9-]{36}$/i.test(params.conversation ?? '')
                ? (params.conversation ?? '')
                : ''
            }
            draft={(params.draft ?? '').slice(0, 400)}
          />
        </Private>
      </SafeAreaView>
    </SafeAreaView>
  );
}

function BuyerHelp({ initialId, draft }: { initialId: string; draft: string }) {
  const { manager, session, online } = useSession();
  const deviceId = manager.identity?.deviceId ?? '';
  // Every call goes through the session, which renews the token.
  const client = useMemo<Client>(() => {
    const run = <T,>(work: (c: Client) => Promise<T>) =>
      manager.run((c) => work(createSupportClient(apiUrl, c)));
    return new Proxy({} as Client, {
      get:
        (_, key: keyof Client) =>
        (...args: unknown[]) =>
          run((c) =>
            (c[key] as (...a: unknown[]) => Promise<unknown>)(...args),
          ),
    });
  }, [manager, session?.user.id]);
  const [screen, setScreen] = useState<Screen>(
    initialId
      ? { kind: 'chat', id: initialId }
      : draft
        ? { kind: 'new', draft }
        : { kind: 'home' },
  );
  useEffect(() => {
    if (initialId) setScreen({ kind: 'chat', id: initialId });
    else if (draft) setScreen({ kind: 'new', draft });
  }, [initialId, draft]);
  const [live, setLive] = useState<Live | null>(null);
  const [connected, setConnected] = useState(false);
  const [lost, setLost] = useState(false);
  const everConnected = useRef(false);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());
  useEffect(() => {
    if (!session || !deviceId) return;
    const socket = connectSupportLive(
      realtimeUrl,
      { accessToken: session.accessToken, deviceId },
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
  }, [session?.accessToken, deviceId]);
  const subscribe = useCallback((listener: (e: LiveEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const firstName = session?.user.name.split(/\s+/)[0] ?? '';
  const attachmentHeaders = {
    Authorization: 'Bearer ' + (session?.accessToken ?? ''),
    'X-Device-Id': deviceId,
  };
  return (
    <KeyboardAvoidingView
      style={n.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {!online && (
        <View style={n.warning}>
          <Text style={st.quiet}>
            You’re offline. Messages will send when you reconnect.
          </Text>
        </View>
      )}
      {screen.kind === 'home' ? (
        <HelpHome
          client={client}
          firstName={firstName}
          onStart={(choice) => setScreen({ kind: 'new', choice })}
          onOpen={(id) => setScreen({ kind: 'chat', id })}
        />
      ) : screen.kind === 'new' ? (
        <NewChat
          client={client}
          choice={screen.choice}
          draft={screen.draft}
          onBack={() => setScreen({ kind: 'home' })}
          onCreated={(id) => setScreen({ kind: 'chat', id })}
        />
      ) : (
        <Chat
          key={screen.id}
          id={screen.id}
          client={client}
          live={live}
          connected={connected}
          lost={lost}
          online={online}
          subscribe={subscribe}
          attachmentHeaders={attachmentHeaders}
          onBack={() => setScreen({ kind: 'home' })}
        />
      )}
    </KeyboardAvoidingView>
  );
}

function Header({
  title,
  sub,
  avatar,
  onBack,
}: {
  title: string;
  sub?: string;
  avatar?: ReactNode;
  onBack?: () => void;
}) {
  const router = useRouter();
  return (
    <View style={st.head}>
      <Pressable
        style={st.iconButton}
        accessibilityRole="button"
        accessibilityLabel={onBack ? 'Back to help' : 'Go back'}
        onPress={() =>
          onBack
            ? onBack()
            : router.canGoBack()
              ? router.back()
              : router.replace('/')
        }
      >
        <ArrowLeft color={colors.surface} size={22} />
      </Pressable>
      {avatar}
      <View style={st.headText}>
        <Text style={st.headTitle} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={st.headSub} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
const BotAvatar = () => (
  <View style={[st.avatar, st.avatarBot]} accessibilityElementsHidden>
    <Bot color={colors.surface} size={16} />
  </View>
);
const PersonAvatar = ({ name }: { name: string }) => (
  <View style={st.avatar} accessibilityElementsHidden>
    <Text style={st.avatarText}>{supportInitials(name)}</Text>
  </View>
);
const Chip = ({ text, joined = false }: { text: string; joined?: boolean }) => (
  <View style={[st.chip, joined && st.chipJoined]}>
    <Text style={[st.chipText, joined && st.chipJoinedText]}>{text}</Text>
  </View>
);
function openPath(path: string, router: ReturnType<typeof useRouter>) {
  const target = supportCardTarget(path, webUrl);
  if ('app' in target) router.push(target.app as never);
  else void Linking.openURL(target.web);
}

// ── Help home ──────────────────────────────────────────────────────────
function HelpHome({
  client,
  firstName,
  onStart,
  onOpen,
}: {
  client: Client;
  firstName: string;
  onStart: (choice?: string) => void;
  onOpen: (id: string) => void;
}) {
  const router = useRouter();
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
  useEffect(() => load(), [load]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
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
      clearTimeout(timer);
    };
  }, [q, help]);
  return (
    <View style={n.grow}>
      <Header title="Help" sub="GiddyDeal support" />
      <ScrollView
        style={n.grow}
        contentContainerStyle={[st.home, st.homeScrollEnd]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={st.hello}>
          <Text style={st.helloTitle} accessibilityRole="header">
            {firstName ? `Hi ${firstName}` : 'Hi there'}
          </Text>
          <Text style={st.helloSub}>How can we help today?</Text>
          <View style={st.searchBox}>
            <Search color={colors['slate-600']} size={18} />
            <TextInput
              style={st.searchInput}
              value={q}
              maxLength={80}
              placeholder="Search help articles"
              placeholderTextColor={colors['slate-600']}
              accessibilityLabel="Search help articles"
              returnKeyType="search"
              onChangeText={setQ}
            />
          </View>
        </View>
        {results !== null || searchFailed ? (
          <View style={st.section} accessibilityLabel="Help articles found">
            <Text style={st.label}>Articles</Text>
            {searchFailed ? (
              <Text style={st.quiet}>
                Search didn’t work. Check your connection and try again.
              </Text>
            ) : results?.length ? (
              results.map((a) => (
                <Pressable
                  key={a.slug}
                  style={st.item}
                  accessibilityRole="link"
                  onPress={() => openPath(`/help/${a.slug}`, router)}
                >
                  <View style={st.itemIcon}>
                    <BookOpen color={colors['indigo-900']} size={18} />
                  </View>
                  <View style={st.itemMain}>
                    <Text style={st.itemTitle}>{a.title}</Text>
                    {a.summary ? (
                      <Text style={st.itemSub} numberOfLines={2}>
                        {a.summary}
                      </Text>
                    ) : null}
                  </View>
                  <ChevronRight color={colors['slate-600']} size={18} />
                </Pressable>
              ))
            ) : (
              <Text style={st.quiet}>
                No article matches “{q.trim()}”. Chat with us and we’ll help.
              </Text>
            )}
          </View>
        ) : (
          <View style={st.section}>
            <Text style={st.label} accessibilityRole="header">
              Popular
            </Text>
            {starters.map((s) => {
              const Icon = starterIcons[s.id];
              return (
                <Pressable
                  key={s.id}
                  style={st.item}
                  accessibilityRole="button"
                  onPress={() => onStart(s.id)}
                >
                  <View style={st.itemIcon}>
                    <Icon color={colors['indigo-900']} size={18} />
                  </View>
                  <View style={st.itemMain}>
                    <Text style={st.itemTitle}>{s.label}</Text>
                  </View>
                  <ChevronRight color={colors['slate-600']} size={18} />
                </Pressable>
              );
            })}
            <Pressable
              accessibilityRole="link"
              style={n.link}
              onPress={() => openPath('/help', router)}
            >
              <Text style={st.link}>Browse all help articles</Text>
            </Pressable>
          </View>
        )}
        <View style={st.section}>
          <Text style={st.label} accessibilityRole="header">
            Your conversations
          </Text>
          {failed ? (
            <View style={n.row}>
              <Text style={st.quiet}>
                Your conversations couldn’t be loaded.
              </Text>
              <Pressable accessibilityRole="button" onPress={load}>
                <Text style={st.link}>Try again</Text>
              </Pressable>
            </View>
          ) : !home ? (
            <View
              style={st.skeleton}
              accessibilityLabel="Loading your conversations"
            />
          ) : !home.conversations.length ? (
            <Text style={st.quiet}>
              No conversations yet. Start one below whenever you need us.
            </Text>
          ) : (
            home.conversations.map((c) => (
              <Pressable
                key={c.id}
                style={st.item}
                accessibilityRole="button"
                accessibilityLabel={`${c.subject}, ${c.ticketNo}${c.unread ? `, ${c.unread} new ${c.unread === 1 ? 'reply' : 'replies'}` : ''}`}
                onPress={() => onOpen(c.id)}
              >
                {c.agentName ? (
                  <PersonAvatar name={c.agentName} />
                ) : (
                  <BotAvatar />
                )}
                <View style={st.itemMain}>
                  <Text style={st.itemTitle} numberOfLines={1}>
                    {c.subject} · {c.ticketNo}
                  </Text>
                  <Text style={st.itemSub} numberOfLines={1}>
                    {supportPreviewLine(c)}
                  </Text>
                </View>
                {c.unread > 0 && (
                  <View style={st.unread}>
                    <Text style={st.unreadText}>{c.unread}</Text>
                  </View>
                )}
              </Pressable>
            ))
          )}
        </View>
      </ScrollView>
      <View style={st.homeFoot}>
        <Pressable
          style={st.cta}
          accessibilityRole="button"
          onPress={() => onStart()}
        >
          <MessageCircle color={colors.surface} size={20} />
          <Text style={st.ctaText}>Chat with us</Text>
        </Pressable>
        <Text style={st.quiet}>{supportReplyLine(home)}</Text>
      </View>
    </View>
  );
}

// ── Starting a chat ────────────────────────────────────────────────────
function NewChat({
  client,
  choice,
  draft = '',
  onBack,
  onCreated,
}: {
  client: Client;
  choice?: string;
  draft?: string;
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
      if (input)
        attempt.current = supportCreateRequest(input, Crypto.randomUUID());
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
    <View style={n.grow}>
      <Header
        title="GiddyDeal assistant"
        sub="Answers straight away"
        avatar={<BotAvatar />}
        onBack={onBack}
      />
      <ScrollView
        style={n.grow}
        contentContainerStyle={st.thread}
        keyboardShouldPersistTaps="handled"
      >
        {failed ? (
          <Bubble
            side="bot"
            text="Hi, how can we help? Type your question below."
          />
        ) : !greeting ? (
          <View style={st.skeleton} accessibilityLabel="Loading" />
        ) : (
          <>
            {greeting.closedNote ? <Chip text={greeting.closedNote} /> : null}
            <Bubble side="bot" text={greeting.text} />
            <QuickReplies
              actions={greeting.actions}
              disabled={busy}
              onPick={(a) => void start({ choice: a.id, label: a.label })}
            />
          </>
        )}
        {busy && <Text style={st.meta}>Sending…</Text>}
        {error ? (
          <View style={n.row} accessibilityLiveRegion="polite">
            <Text style={st.error}>{error}</Text>
            {attempt.current && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void start()}
              >
                <Text style={st.link}>Retry</Text>
              </Pressable>
            )}
          </View>
        ) : null}
      </ScrollView>
      <Composer
        initial={draft}
        disabled={busy}
        attachments={false}
        onSend={(text) => void start({ text })}
      />
    </View>
  );
}
function Bubble({
  side,
  text,
  name,
}: {
  side: 'bot' | 'staff' | 'me';
  text: string;
  name?: string;
}) {
  return (
    <View style={[st.msg, side === 'me' && st.msgMine]}>
      {side === 'bot' ? (
        <BotAvatar />
      ) : side === 'staff' ? (
        <PersonAvatar name={name ?? ''} />
      ) : null}
      <View
        style={[
          st.bubble,
          side === 'bot' && st.bubbleBot,
          side === 'me' && st.bubbleMine,
        ]}
      >
        <Text style={[st.bubbleText, side === 'me' && st.bubbleTextMine]}>
          {text}
        </Text>
      </View>
    </View>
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
    <View style={st.replies} accessibilityLabel="Choose an answer">
      {actions.map((a) => {
        const person = a.id === 'human';
        return (
          <Pressable
            key={a.id}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            style={[st.reply, person && st.replyPerson, disabled && st.off]}
            onPress={() => onPick(a)}
          >
            <Text style={[st.replyText, person && st.replyPersonText]}>
              {a.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ── The chat ───────────────────────────────────────────────────────────
type Row =
  | { kind: 'older'; key: string }
  | { kind: 'chip'; key: string; text: string; joined?: boolean }
  | { kind: 'message'; key: string; message: SupportMessage }
  | { kind: 'pending'; key: string; item: Pending }
  | { kind: 'replies'; key: string; actions: { id: string; label: string }[] }
  | { kind: 'typing'; key: string; name: string }
  | { kind: 'rating'; key: string }
  | { kind: 'notice'; key: string; text: string };

function Chat({
  id,
  client,
  live,
  connected,
  lost,
  online,
  subscribe,
  attachmentHeaders,
  onBack,
}: {
  id: string;
  client: Client;
  live: Live | null;
  connected: boolean;
  lost: boolean;
  online: boolean;
  subscribe: (listener: (e: LiveEvent) => void) => () => void;
  attachmentHeaders: Record<string, string>;
  onBack: () => void;
}) {
  const router = useRouter();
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
  const seenSent = useRef(-1);

  const refresh = useCallback(async () => {
    if (!online) return;
    try {
      const [detail, page, chat] = await Promise.all([
        client.get(id),
        client.messages(id),
        client.status(id),
      ]);
      setRow(detail);
      setMessages((current) => mergeSupportMessages(current, page.items));
      setOlder((value) => value ?? page.nextCursor);
      setStaffSeen(page.staffSeen?.sequence ?? -1);
      setStatus(chat);
      setFailed(false);
    } catch (failure) {
      if ([403, 404].includes(statusOf(failure))) setGone(true);
      else setFailed(true);
    }
  }, [client, id, online]);
  useEffect(() => {
    void refresh();
    client
      .availability()
      .then((a) => setImagesEnabled(a.attachmentsEnabled === true))
      .catch(() => undefined);
  }, [refresh, client]);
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
  // Without a socket, check every 5 s.
  useEffect(() => {
    if (connected) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [connected, refresh]);
  useEffect(() => {
    if (!typing) return;
    const timer = setTimeout(() => setTyping(''), 6000);
    return () => clearTimeout(timer);
  }, [typing]);
  const last = messages.at(-1);
  useEffect(() => {
    if (last && last.author !== 'buyer') setTyping('');
  }, [last?.id]);
  useEffect(() => {
    if (!last || last.sequence <= seenSent.current) return;
    seenSent.current = last.sequence;
    void client.seen(id, last.sequence).catch(() => {
      seenSent.current = -1;
    });
  }, [last?.sequence, client, id]);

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
  function queue(text: string, images: Image64[] = [], choice?: string) {
    const item: Pending = {
      key: Crypto.randomUUID(),
      text,
      images,
      choice,
      failed: false,
    };
    setNotice('');
    setPending((list) => [...list, item]);
    live?.typing(id, false);
    void deliver(item);
  }
  async function reopen() {
    if (!row) return;
    try {
      await client.action(id, {
        action: 'reopen',
        expectedVersion: row.version,
        idempotencyKey: Crypto.randomUUID(),
      });
      await refresh();
    } catch {
      setNotice('That didn’t work. Check your connection and try again.');
      void refresh();
    }
  }

  const solved = row?.status === 'resolved';
  const agent = row?.mode === 'human' ? row.assigneeName : null;
  const withAssistant = row?.mode === 'assistant';
  const lastMine = [...messages].reverse().find((m) => m.author === 'buyer');
  const rows = useMemo(() => {
    const list: Row[] = [];
    if (older) list.push({ kind: 'older', key: 'older' });
    let day = '';
    for (const m of messages) {
      const label = dayLabel(m.createdAt);
      if (label !== day)
        list.push({
          kind: 'chip',
          key: 'd' + m.id,
          text: `${label} ${lagosTime.format(new Date(m.createdAt))}`,
        });
      day = label;
      if (m.author === 'system')
        list.push({
          kind: 'chip',
          key: m.id,
          text: m.text,
          joined: /joined/.test(m.text),
        });
      else list.push({ kind: 'message', key: m.id, message: m });
    }
    for (const p of pending)
      list.push({ kind: 'pending', key: p.key, item: p });
    const actions = supportLatestActions(row, messages, pending.length > 0);
    if (actions.length) list.push({ kind: 'replies', key: 'replies', actions });
    if (status?.queue)
      list.push({
        kind: 'chip',
        key: 'queue',
        text: supportQueueLine(status.queue),
      });
    if (status?.closedNote)
      list.push({ kind: 'chip', key: 'closed', text: status.closedNote });
    if (typing) list.push({ kind: 'typing', key: 'typing', name: typing });
    if (solved && status) list.push({ kind: 'rating', key: 'rating' });
    if (notice) list.push({ kind: 'notice', key: 'notice', text: notice });
    return list;
  }, [messages, pending, older, row, status, typing, solved, notice]);

  if (gone)
    return (
      <View style={n.grow}>
        <Header title="Conversation" onBack={onBack} />
        <View style={st.home}>
          <Text style={st.quiet}>
            This conversation isn’t available. Go back to see your
            conversations.
          </Text>
        </View>
      </View>
    );
  const renderRow = ({ item }: { item: Row }) => {
    switch (item.kind) {
      case 'older':
        return (
          <Pressable
            accessibilityRole="button"
            style={[n.link, st.center]}
            onPress={() =>
              older &&
              void client
                .messages(id, older)
                .then((page) => {
                  setMessages((m) => addOlderSupportMessages(m, page.items));
                  setOlder(page.nextCursor);
                })
                .catch(() =>
                  setNotice('Older messages didn’t load. Try again.'),
                )
            }
          >
            <Text style={st.link}>Show earlier messages</Text>
          </Pressable>
        );
      case 'chip':
        return <Chip text={item.text} joined={item.joined} />;
      case 'message':
        return (
          <MessageRow
            message={item.message}
            conversationId={id}
            client={client}
            mine={item.message.id === lastMine?.id}
            seen={staffSeen >= item.message.sequence}
            headers={attachmentHeaders}
            onOpen={(path) => openPath(path, router)}
          />
        );
      case 'pending':
        return (
          <View style={[st.msg, st.msgMine, st.pending]}>
            <View style={[st.msgBody, st.msgBodyMine]}>
              {item.item.text ? (
                <View style={[st.bubble, st.bubbleMine]}>
                  <Text style={[st.bubbleText, st.bubbleTextMine]}>
                    {item.item.text}
                  </Text>
                </View>
              ) : null}
              {item.item.images.map((img, i) => (
                <Image
                  key={i}
                  style={st.photo}
                  source={{ uri: `data:${img.mime};base64,${img.data}` }}
                  accessibilityLabel="Picture you’re sending"
                />
              ))}
              {item.item.failed ? (
                <View style={n.row}>
                  <Text style={st.meta}>Not sent.</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void deliver(item.item)}
                  >
                    <Text style={st.link}>Retry</Text>
                  </Pressable>
                </View>
              ) : (
                <Text style={st.meta}>Sending…</Text>
              )}
            </View>
          </View>
        );
      case 'replies':
        return (
          <QuickReplies
            actions={item.actions}
            disabled={false}
            onPick={(a) => queue(a.label, [], a.id)}
          />
        );
      case 'typing':
        return (
          <View style={st.msg} accessibilityLiveRegion="polite">
            <PersonAvatar name={item.name} />
            <View style={st.msgBody}>
              <View style={[st.bubble, st.dots]}>
                <View style={st.dot} />
                <View style={st.dot} />
                <View style={st.dot} />
              </View>
              <Text style={st.meta}>{item.name} is typing…</Text>
            </View>
          </View>
        );
      case 'rating':
        return status ? (
          <Rating client={client} id={id} status={status} onRated={setStatus} />
        ) : null;
      case 'notice':
        return (
          <Text style={st.error} accessibilityLiveRegion="polite">
            {item.text}
          </Text>
        );
    }
  };
  return (
    <View style={n.grow}>
      <Header
        title={supportChatTitle(row)}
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
      />
      {!row && !failed ? (
        <View style={st.home}>
          <View
            style={st.skeleton}
            accessibilityLabel="Loading your conversation"
          />
        </View>
      ) : failed && !row ? (
        <View style={[st.home, n.row]}>
          <Text style={st.error}>Your conversation couldn’t be loaded.</Text>
          <Pressable accessibilityRole="button" onPress={() => void refresh()}>
            <Text style={st.link}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(r) => r.key}
          getItemType={(r) => r.kind}
          renderItem={renderRow}
          contentContainerStyle={st.thread}
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={{
            startRenderingFromBottom: true,
            autoscrollToBottomThreshold: 0.2,
          }}
        />
      )}
      {solved ? (
        <View style={st.solved}>
          <Text style={st.quiet}>This conversation is solved.</Text>
          <Pressable accessibilityRole="button" onPress={() => void reopen()}>
            <Text style={st.link}>Reopen it</Text>
          </Pressable>
        </View>
      ) : (
        <Composer
          disabled={!row}
          attachments={imagesEnabled}
          onTyping={(on) => live?.typing(id, on)}
          onSend={(text, images) => queue(text, images)}
        />
      )}
    </View>
  );
}

function MessageRow({
  message: m,
  conversationId,
  client,
  mine,
  seen,
  headers,
  onOpen,
}: {
  message: SupportMessage;
  conversationId: string;
  client: Client;
  mine: boolean;
  seen: boolean;
  headers: Record<string, string>;
  onOpen: (path: string) => void;
}) {
  const side =
    m.author === 'buyer' ? 'me' : m.author === 'assistant' ? 'bot' : 'staff';
  const time = lagosTime.format(new Date(m.createdAt));
  return (
    <View style={[st.msg, side === 'me' && st.msgMine]}>
      {side === 'bot' ? (
        <BotAvatar />
      ) : side === 'staff' ? (
        <PersonAvatar name={m.authorName} />
      ) : null}
      <View style={[st.msgBody, side === 'me' && st.msgBodyMine]}>
        {m.text || m.deleted ? (
          <View
            style={[
              st.bubble,
              side === 'bot' && st.bubbleBot,
              side === 'me' && st.bubbleMine,
            ]}
          >
            <Text style={[st.bubbleText, side === 'me' && st.bubbleTextMine]}>
              {m.deleted ? 'Message deleted' : m.text}
            </Text>
          </View>
        ) : null}
        {!m.deleted &&
          m.attachments.map((f) =>
            f.mime === 'application/pdf' ? (
              <View key={f.id} style={[st.card, st.cardRow]}>
                <FileText color={colors['indigo-900']} size={18} />
                <Text style={st.cardTitle}>{f.name ?? 'document.pdf'}</Text>
              </View>
            ) : (
              <Image
                key={f.id}
                style={st.photo}
                contentFit="cover"
                cachePolicy="none"
                accessibilityLabel="Picture in the chat"
                source={{
                  uri: `${apiUrl}/support/attachments/${f.id}${f.thumb ? '?size=thumb' : ''}`,
                  headers,
                }}
              />
            ),
          )}
        {!m.deleted && m.cards.length > 0 && (
          <Cards
            client={client}
            conversationId={conversationId}
            refs={m.cards}
            onOpen={onOpen}
          />
        )}
        <View style={n.row}>
          <Text style={st.meta}>
            {side === 'staff' ? `${m.authorName.split(/\s+/)[0]} · ` : ''}
            {time}
            {m.editedAt && !m.deleted ? ' · edited' : ''}
          </Text>
          {mine &&
            (seen ? (
              <CheckCheck color={colors['win-600']} size={14} />
            ) : (
              <Check color={colors['slate-600']} size={14} />
            ))}
          {mine && <Text style={st.meta}>{seen ? 'Seen' : 'Sent'}</Text>}
        </View>
      </View>
    </View>
  );
}

function Cards({
  client,
  conversationId,
  refs,
  onOpen,
}: {
  client: Client;
  conversationId: string;
  refs: SupportCardRef[];
  onOpen: (path: string) => void;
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
  if (!cards) return <View style={[st.card, st.skeleton]} />;
  return (
    <>
      {cards.map((card, i) => (
        <CardView key={card.ref + i} card={card} onOpen={onOpen} />
      ))}
    </>
  );
}
function LinkCard({
  icon,
  title,
  sub,
  path,
  onOpen,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  path: string;
  onOpen: (path: string) => void;
}) {
  return (
    <Pressable
      style={[st.card, st.cardRow]}
      accessibilityRole="link"
      onPress={() => onOpen(path)}
    >
      {icon}
      <View style={st.itemMain}>
        <Text style={st.cardTitle}>{title}</Text>
        <Text style={st.cardKey}>{sub}</Text>
      </View>
    </Pressable>
  );
}
function CardView({
  card,
  onOpen,
}: {
  card: SupportCard;
  onOpen: (path: string) => void;
}) {
  const icon = (I: typeof Wallet) => (
    <I color={colors['indigo-900']} size={18} />
  );
  switch (card.type) {
    case 'missing':
      return (
        <View style={st.card}>
          <Text style={st.cardKey}>This link can’t be shown.</Text>
        </View>
      );
    case 'transfer':
      return (
        <View style={st.card}>
          <Text style={st.cardTitle}>Transfer found</Text>
          <View style={st.cardLine}>
            <Text style={st.cardKey}>Amount</Text>
            <Text style={st.cardValue}>{formatNaira(card.amountKobo)}</Text>
          </View>
          <View style={st.cardLine}>
            <Text style={st.cardKey}>Received</Text>
            <Text style={st.cardValue}>
              {lagosWhen.format(new Date(card.receivedAt))}
            </Text>
          </View>
          <View style={st.cardLine}>
            <Text style={st.cardKey}>Wallet</Text>
            <Text style={[st.cardValue, card.credited ? st.good : st.warn]}>
              {card.credited ? 'Credited' : 'Not credited yet'}
            </Text>
          </View>
        </View>
      );
    case 'article':
      return (
        <LinkCard
          icon={icon(BookOpen)}
          title={card.title}
          sub="Help article"
          path={card.path}
          onOpen={onOpen}
        />
      );
    case 'pickup':
      return (
        <LinkCard
          icon={icon(PackageCheck)}
          title={`Pickup for ${card.invoiceNumber}`}
          sub={`${card.hub} · ${card.slotAt ? lagosWhen.format(new Date(card.slotAt)) : 'Choose a pickup time'}`}
          path={card.path}
          onOpen={onOpen}
        />
      );
    case 'wallet':
      return (
        <LinkCard
          icon={icon(Wallet)}
          title="Your wallet"
          sub={`${formatNaira(card.availableKobo)} available`}
          path={card.path}
          onOpen={onOpen}
        />
      );
    case 'invoice':
      return (
        <LinkCard
          icon={icon(Landmark)}
          title={`Invoice ${card.number}`}
          sub={`${formatNaira(card.totalKobo)} · ${card.status.replace(/_/g, ' ')}`}
          path={card.path}
          onOpen={onOpen}
        />
      );
    case 'lot':
      return (
        <Pressable
          style={[st.card, st.cardRow]}
          accessibilityRole="link"
          onPress={() => onOpen(card.path)}
        >
          {card.imageUrl ? (
            <Image style={st.cardImage} source={{ uri: card.imageUrl }} />
          ) : (
            <View style={st.cardImage} />
          )}
          <View style={st.itemMain}>
            <Text style={st.cardTitle} numberOfLines={2}>
              {card.title}
            </Text>
            <Text style={st.cardKey}>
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
            </Text>
          </View>
        </Pressable>
      );
  }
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
  onSend: (text: string, images: Image64[]) => void;
}) {
  const [text, setText] = useState(initial);
  const [images, setImages] = useState<Image64[]>([]);
  const [error, setError] = useState('');
  const lastPing = useRef(0);
  const full = images.length >= supportRules.maxImages;
  const send = () => {
    const value = text.trim();
    if ((!value && !images.length) || disabled) return;
    onSend(value, images);
    setText('');
    setImages([]);
    onTyping?.(false);
    lastPing.current = 0;
  };
  async function pick(camera: boolean) {
    setError('');
    const permission = camera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setError(
        camera
          ? 'Allow camera access in Settings to take a picture.'
          : 'Allow photo access in Settings to add a picture.',
      );
      return;
    }
    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ['images'],
      base64: true,
      quality: 0.3,
      allowsEditing: true,
    };
    const picked = camera
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
    if (picked.canceled) return;
    const image = picked.assets[0];
    if (!image?.base64 || image.base64.length > 400_000) {
      setError('That picture is too large. Crop it smaller and try again.');
      return;
    }
    const data = image.base64;
    setImages((list) =>
      list.length < supportRules.maxImages
        ? [...list, { mime: 'image/jpeg', data }]
        : list,
    );
  }
  const canSend = !disabled && (text.trim().length > 0 || images.length > 0);
  return (
    <View style={st.composer}>
      {images.length > 0 && (
        <View style={st.thumbs}>
          {images.map((img, i) => (
            <View key={i}>
              <Image
                style={st.thumb}
                source={{ uri: `data:${img.mime};base64,${img.data}` }}
                accessibilityLabel={`Picture ${i + 1}`}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove picture ${i + 1}`}
                hitSlop={12}
                onPress={() =>
                  setImages((list) => list.filter((_, j) => j !== i))
                }
              >
                <X color={colors['outbid-600']} size={16} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      {error ? <Text style={st.error}>{error}</Text> : null}
      <View style={st.composerRow}>
        {attachments && (
          <>
            <Pressable
              style={st.iconButton}
              accessibilityRole="button"
              accessibilityLabel="Add a picture from your gallery"
              disabled={disabled || full}
              onPress={() => void pick(false)}
            >
              <Paperclip color={colors['slate-600']} size={20} />
            </Pressable>
            <Pressable
              style={st.iconButton}
              accessibilityRole="button"
              accessibilityLabel="Take a picture"
              disabled={disabled || full}
              onPress={() => void pick(true)}
            >
              <Camera color={colors['slate-600']} size={20} />
            </Pressable>
          </>
        )}
        <TextInput
          style={st.input}
          multiline
          value={text}
          maxLength={supportRules.maxText}
          placeholder="Type a message…"
          placeholderTextColor={colors['slate-600']}
          accessibilityLabel="Your message"
          editable={!disabled}
          onChangeText={(value) => {
            setText(value);
            const now = Date.now();
            if (onTyping && value && now - lastPing.current > 2000) {
              lastPing.current = now;
              onTyping(true);
            }
          }}
        />
        <Pressable
          style={[st.send, !canSend && st.sendOff]}
          accessibilityRole="button"
          accessibilityLabel="Send message"
          accessibilityState={{ disabled: !canSend }}
          disabled={!canSend}
          onPress={send}
        >
          <Send color={colors.surface} size={18} />
        </Pressable>
      </View>
      <Text style={st.safety}>
        Never share passwords, codes, BVN or full card details.
      </Text>
    </View>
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
  const key = useRef(Crypto.randomUUID());
  if (status.rating.stars)
    return (
      <Chip
        joined
        text={`Thanks for rating us ${status.rating.stars} out of 5.`}
      />
    );
  if (!status.rating.canRate) return null;
  const submit = () => {
    if (!stars || busy) return;
    setBusy(true);
    setError('');
    client
      .rate(id, { stars, comment: comment.trim(), idempotencyKey: key.current })
      .then(onRated)
      .catch(() => setError('Your rating wasn’t sent. Try again.'))
      .finally(() => setBusy(false));
  };
  return (
    <View style={st.rate}>
      <Text style={st.cardTitle}>How did we do?</Text>
      <View
        style={st.stars}
        accessibilityRole="radiogroup"
        accessibilityLabel="Your rating"
      >
        {[1, 2, 3, 4, 5].map((value) => (
          <Pressable
            key={value}
            style={st.star}
            accessibilityRole="radio"
            accessibilityState={{ checked: stars === value }}
            accessibilityLabel={`${value} out of 5`}
            onPress={() => setStars(value)}
          >
            <Star
              size={28}
              color={value <= stars ? colors['danfo-400'] : colors['slate-600']}
              fill={value <= stars ? colors['danfo-400'] : 'transparent'}
            />
          </Pressable>
        ))}
      </View>
      <TextInput
        style={st.rateInput}
        multiline
        maxLength={500}
        value={comment}
        placeholder="Anything to add? (optional)"
        placeholderTextColor={colors['slate-600']}
        accessibilityLabel="Anything to add? (optional)"
        onChangeText={setComment}
      />
      {error ? <Text style={st.error}>{error}</Text> : null}
      <Pressable
        style={[st.cta, (!stars || busy) && st.sendOff]}
        accessibilityRole="button"
        accessibilityState={{ disabled: !stars || busy }}
        disabled={!stars || busy}
        onPress={submit}
      >
        <Text style={st.ctaText}>{busy ? 'Sending…' : 'Send rating'}</Text>
      </Pressable>
    </View>
  );
}
