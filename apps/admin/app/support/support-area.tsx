'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupportClient } from '@auction-ng/api-client/support';
import { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { createStaffAuthClient } from '@auction-ng/api-client/staff-auth';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  supportTopics,
  type SupportAgentPresence,
  type SupportMe,
  type TokenResponse,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { Toast } from '@auction-ng/ui/web/toast';
import { SupportInbox } from './support-inbox';
import { SupportTicketsPage } from './support-tickets-page';
import { SavedRepliesPage } from './saved-replies-page';
import { AssistantSettingsPage } from './assistant-settings-page';
import { HelpArticlesPage } from './help-articles-page';
import { PlaybookPage, isGuideId } from './playbook-page';
import { StatusMessagePage } from './status-message-page';
import { newKey } from './support-ui';
import { useSupportLive } from './use-support-live';

// Support (owner brief 2026-12-05): Inbox and All tickets. Live updates come
// over the support socket; a quiet refresh catches anything missed.

const api = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const realtime =
  process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001';
type View =
  | 'inbox'
  | 'tickets'
  | 'replies'
  | 'assistant'
  | 'articles'
  | 'playbook'
  | 'status';
const views: Record<View, { title: string; intro: string; button: string }> = {
  inbox: {
    title: 'Inbox',
    intro:
      'Live chats, emails and tickets in one place. The assistant answers first and hands over to a person when needed.',
    button: 'Open inbox',
  },
  tickets: {
    title: 'All tickets',
    intro:
      'Every conversation becomes a ticket, so nothing is lost when a chat ends.',
    button: 'All tickets',
  },
  replies: {
    title: 'Saved replies',
    intro: 'Answers you send often, ready to use in any conversation.',
    button: 'Saved replies',
  },
  assistant: {
    title: 'Assistant',
    intro: 'What the assistant says to buyers, and how often it solves things.',
    button: 'Assistant',
  },
  articles: {
    title: 'Help articles',
    intro: 'The answers buyers read in the help centre and in chat.',
    button: 'Help articles',
  },
  playbook: {
    title: 'Playbook',
    intro: 'What to check and what to do for common buyer problems.',
    button: 'Playbook',
  },
  status: {
    title: 'Status message',
    intro: 'A short message for every buyer when something is wrong.',
    button: 'Status message',
  },
};
const topicLabels: Record<(typeof supportTopics)[number], string> = {
  bidding: 'Bidding',
  payments: 'Top-up or payment',
  wallet: 'Wallet',
  withdrawals: 'Withdrawal',
  pickup: 'Pickup',
  condition: 'Item condition',
  account: 'Account',
  other: 'Something else',
};
const presenceLabel: Record<SupportAgentPresence, string> = {
  online: 'You’re online',
  away: 'You’re away',
  offline: 'You’re offline',
};

function readUrl(): { view: View; id: string; guide: string } {
  const p = new URLSearchParams(window.location.search);
  const id = p.get('conversation') ?? '';
  const view = p.get('view') ?? '';
  return {
    view: view in views && view !== 'inbox' ? (view as View) : 'inbox',
    id: /^[0-9a-f-]{36}$/i.test(id) ? id : '',
    guide: isGuideId(p.get('guide') ?? '') ? (p.get('guide') ?? '') : '',
  };
}

function NewTicket({
  open,
  onClose,
  chat,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  chat: ReturnType<typeof createSupportClient>;
  onCreated: (id: string) => void;
}) {
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [topic, setTopic] = useState<(typeof supportTopics)[number]>('other');
  const [text, setText] = useState('');
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (open) {
      setKey(newKey());
      setError('');
    }
  }, [open]);
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const made = await chat.create({
        buyerEmail: email.trim(),
        subject: subject.trim(),
        topic,
        text: text.trim(),
        reference: '',
        human: true,
        idempotencyKey: key,
      });
      setEmail('');
      setSubject('');
      setText('');
      onCreated(made.id);
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 400
          ? 'Check the buyer’s email: it must belong to an active buyer account.'
          : 'The ticket wasn’t created. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onClose={onClose} title="New ticket">
      <form
        className="lv-sp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>
          Start a conversation with a buyer. They get an email and see it in
          their help centre.
        </p>
        <Input
          label="Buyer’s email"
          type="email"
          required
          value={email}
          placeholder="adaeze.okafor@gmail.com"
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          label="Subject"
          required
          minLength={3}
          maxLength={120}
          value={subject}
          placeholder="Your pickup slot on Saturday"
          onChange={(e) => setSubject(e.target.value)}
        />
        <Select
          label="Topic"
          value={topic}
          onChange={(e) => setTopic(e.target.value as typeof topic)}
        >
          {supportTopics.map((t) => (
            <option key={t} value={t}>
              {topicLabels[t]}
            </option>
          ))}
        </Select>
        <Textarea
          label="First message"
          required
          maxLength={4000}
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {error && (
          <p className="lv-sp-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-sp-form-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              busy || !email.trim() || subject.trim().length < 3 || !text.trim()
            }
          >
            {busy ? 'Creating…' : 'Create ticket'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SupportArea({
  session,
  deviceId,
  onSession,
  online,
  canReviewCancellation,
}: {
  session: TokenResponse;
  deviceId: string;
  onSession: (value: TokenResponse) => void;
  online: boolean;
  canReviewCancellation: boolean;
}) {
  const [view, setView] = useState<View>('inbox');
  const [selected, setSelected] = useState('');
  const [guide, setGuide] = useState('');
  const [me, setMe] = useState<SupportMe>();
  const [now, setNow] = useState(() => new Date());
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState('');
  const [presenceError, setPresenceError] = useState('');
  const credentials = useMemo(
    () => ({ accessToken: session.accessToken, deviceId }),
    [session.accessToken, deviceId],
  );
  // 'lost' only after a live connection dropped; never-connected stays quiet
  // and the page refreshes on its own.
  const liveLayer = useSupportLive(realtime, credentials, {
    me: session.user.id,
    sound: me?.sound ?? false,
    titleCount: me?.titleCount ?? false,
  });
  const { live, signal } = liveLayer;
  const tickets = useMemo(
    () => createSupportTicketsClient(api, credentials),
    [credentials],
  );
  const chat = useMemo(
    () =>
      createSupportClient(api, credentials, true, async () => {
        const fresh = await createStaffAuthClient(api, deviceId).refresh();
        if (fresh.user.id !== session.user.id) return null;
        onSession(fresh);
        return { accessToken: fresh.accessToken, deviceId };
      }),
    [credentials, deviceId, onSession, session.user.id],
  );

  useEffect(() => {
    const read = () => {
      const url = readUrl();
      setView(url.view);
      setSelected(url.id);
      setGuide(url.guide);
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);
  const go = useCallback((next: View, id = '', guideId = '') => {
    const p = new URLSearchParams({ section: 'support' });
    if (next !== 'inbox') p.set('view', next);
    if (id) p.set('conversation', id);
    if (guideId) p.set('guide', guideId);
    history.pushState(null, '', '/?' + p.toString());
    setView(next);
    setSelected(id);
    setGuide(guideId);
  }, []);

  // SLA labels count down without a refetch.
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  // While this page is open you count as active; idle agents go away.
  useEffect(() => {
    let active = true;
    const beat = () => {
      if (document.hidden || !navigator.onLine) return;
      void tickets
        .updateMe({})
        .then((value) => active && setMe(value))
        .catch(() => undefined);
    };
    beat();
    const t = setInterval(beat, 60_000);
    document.addEventListener('visibilitychange', beat);
    return () => {
      active = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', beat);
    };
  }, [tickets]);
  useEffect(() => {
    if (signal.n)
      void tickets
        .me()
        .then(setMe)
        .catch(() => undefined);
  }, [signal.n, tickets]);

  async function setPresence(
    change: NonNullable<Parameters<typeof tickets.updateMe>[0]>,
  ) {
    setPresenceError('');
    try {
      setMe(await tickets.updateMe(change));
    } catch {
      setPresenceError(
        change.presence
          ? 'Your status didn’t change. Try again.'
          : 'That setting didn’t save. Try again.',
      );
    }
  }

  return (
    <div className="lv-sp">
      <header className="lv-sp-head">
        <div>
          <p className="lv-sp-eyebrow">Support</p>
          <h1>{views[view].title}</h1>
          <p>{views[view].intro}</p>
        </div>
        <div className="lv-sp-head-actions">
          {me && (
            <details className="lv-sp-menu lv-sp-presence">
              <summary data-presence={me.presence}>
                <span
                  className="lv-sp-dot"
                  data-presence={me.presence}
                  aria-hidden
                />
                {presenceLabel[me.presence]} · {me.load} of {me.chatLimit} chats
              </summary>
              <div role="menu">
                {(['online', 'away', 'offline'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="menuitemradio"
                    aria-checked={me.presence === p}
                    onClick={(e) => {
                      (
                        e.currentTarget.closest('details') as HTMLDetailsElement
                      ).open = false;
                      void setPresence({ presence: p });
                    }}
                  >
                    {p === 'online'
                      ? 'Online: give me new chats'
                      : p === 'away'
                        ? 'Away: no new chats for now'
                        : 'Offline'}
                  </button>
                ))}
                <hr />
                <p className="lv-sp-menu-label">
                  When the tab is in the background
                </p>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={me.sound}
                  onClick={() => void setPresence({ sound: !me.sound })}
                >
                  Play a sound for new messages
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={me.titleCount}
                  onClick={() =>
                    void setPresence({ titleCount: !me.titleCount })
                  }
                >
                  Show new messages in the tab title
                </button>
              </div>
            </details>
          )}
          {(Object.keys(views) as View[])
            .filter((v) => v !== view)
            .map((v) => (
              <Button key={v} variant="secondary" onClick={() => go(v)}>
                {views[v].button}
              </Button>
            ))}
          <Button onClick={() => setCreating(true)}>New ticket</Button>
        </div>
      </header>
      {presenceError && (
        <p className="lv-sp-error" role="alert">
          {presenceError}
        </p>
      )}
      {live === 'lost' && online && (
        <p className="lv-sp-offline" role="status">
          Reconnecting to live updates… The page keeps refreshing meanwhile.
        </p>
      )}
      {view === 'inbox' ? (
        <SupportInbox
          tickets={tickets}
          chat={chat}
          selected={selected}
          onSelect={(id) => go('inbox', id)}
          signal={signal}
          live={liveLayer}
          me={session.user.id}
          now={now}
          online={online}
          canReviewCancellation={canReviewCancellation}
          onToast={setToast}
          onGuide={(id) => go('playbook', '', id)}
        />
      ) : view === 'replies' ? (
        <SavedRepliesPage tickets={tickets} onToast={setToast} />
      ) : view === 'assistant' ? (
        <AssistantSettingsPage tickets={tickets} onToast={setToast} />
      ) : view === 'articles' ? (
        <HelpArticlesPage tickets={tickets} onToast={setToast} />
      ) : view === 'status' ? (
        <StatusMessagePage tickets={tickets} onToast={setToast} />
      ) : view === 'playbook' ? (
        <PlaybookPage guide={guide} onOpen={(id) => go('playbook', '', id)} />
      ) : (
        <SupportTicketsPage
          tickets={tickets}
          signal={signal.n}
          now={now}
          lead={me?.lead ?? false}
          online={online}
          onOpen={(id) => go('inbox', id)}
          onToast={setToast}
        />
      )}
      <NewTicket
        open={creating}
        onClose={() => setCreating(false)}
        chat={chat}
        onCreated={(id) => {
          setCreating(false);
          setToast('Ticket created. The buyer has been emailed.');
          go('inbox', id);
        }}
      />
      {toast && (
        <Toast floating onClose={() => setToast('')}>
          {toast}
        </Toast>
      )}
    </div>
  );
}
