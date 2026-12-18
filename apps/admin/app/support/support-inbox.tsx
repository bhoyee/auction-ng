'use client';
import { useEffect, useRef, useState } from 'react';
import type { createSupportClient } from '@auction-ng/api-client/support';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  formatSupportMinutes,
  type SupportTicketDetail,
  type SupportTicketPage,
  type SupportTicketRow,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { ArrowLeft, Inbox, Search } from '@auction-ng/ui/web/icons';
import { useBatchLoad } from '../batches/batch-ui';
import { TicketSide, type ActInput } from './ticket-side';
import { TicketThread } from './ticket-thread';
import { TicketCheckBlock } from './ticket-check';
import type { SupportGuideId } from '@auction-ng/shared/support-playbook';
import type { SupportLive, TypingEntry } from './use-support-live';
import {
  Avatar,
  ChannelBadge,
  categoryLabel,
  newKey,
  shortWhen,
} from './support-ui';

// Support › Inbox (owner mockup admin-support-inbox.png, 2026-12-05): the
// queue on the left, the conversation in the middle, the buyer and ticket
// on the right. One column at a time on phones.

type Tickets = ReturnType<typeof createSupportTicketsClient>;
type Chat = ReturnType<typeof createSupportClient>;
type Chip = 'mine' | 'waiting' | 'assistant' | 'open';
// Each queue has its own colour so agents can tell them apart at a glance.
const chips: { id: Chip; label: string }[] = [
  { id: 'mine', label: 'Mine' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'assistant', label: 'With assistant' },
  { id: 'open', label: 'All open' },
];

/** "Tunde is typing…" from the buyer or a colleague, else null. */
function typingLabel(list: TypingEntry[] | undefined) {
  const first = list?.[0];
  if (!first) return null;
  return first.by === 'buyer'
    ? 'typing…'
    : `${first.name} is ${first.note ? 'writing a note' : 'typing'}…`;
}

function Row({
  row,
  current,
  now,
  typing,
  online,
  onOpen,
}: {
  row: SupportTicketRow;
  current: boolean;
  now: Date;
  typing: string | null;
  online: boolean | undefined;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="lv-sp-row"
        aria-current={current}
        onClick={onOpen}
      >
        <Avatar
          id={row.buyerId}
          name={row.buyerName}
          presence={
            online === undefined ? undefined : online ? 'online' : 'offline'
          }
        />
        <span className="lv-sp-row-main">
          <span className="lv-sp-row-top">
            <b>{row.buyerName}</b>
            <time dateTime={row.lastMessageAt}>
              {shortWhen(row.lastMessageAt, now)}
            </time>
          </span>
          {typing ? (
            <span className="lv-sp-row-preview is-typing">{typing}</span>
          ) : (
            <span className="lv-sp-row-preview">
              {row.state === 'waiting_buyer'
                ? 'Waiting on buyer · ' + (row.preview || row.subject)
                : row.preview || row.subject}
            </span>
          )}
          <span className="lv-sp-row-meta">
            <ChannelBadge channel={row.channel} />
            <small>{categoryLabel(row.category)}</small>
            {row.unread > 0 && (
              <span
                className="lv-sp-unread"
                aria-label={`${row.unread} unread`}
              >
                {row.unread}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

export function SupportInbox({
  tickets,
  chat,
  selected,
  onSelect,
  signal,
  live,
  me,
  now,
  online,
  canReviewCancellation,
  onToast,
  onGuide,
}: {
  tickets: Tickets;
  chat: Chat;
  selected: string;
  onSelect: (id: string) => void;
  /** Bumps with the id that changed whenever the socket says so. */
  signal: { id: string; n: number };
  live: SupportLive;
  /** The signed-in agent's user id. */
  me: string;
  now: Date;
  online: boolean;
  canReviewCancellation: boolean;
  onToast: (message: string) => void;
  onGuide: (id: SupportGuideId) => void;
}) {
  const [chip, setChip] = useState<Chip>('open');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [actError, setActError] = useState('');
  const [threadVersion, setThreadVersion] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const list = useBatchLoad<SupportTicketPage>(
    () => tickets.list({ tab: chip, q: query, limit: 50 }),
    [tickets, chip, query, signal.n],
    30_000,
  );
  const detail = useBatchLoad<SupportTicketDetail | null>(
    () => (selected ? tickets.detail(selected) : Promise.resolve(null)),
    [tickets, selected],
    30_000,
  );
  useEffect(() => {
    // '' means the socket (re)connected: catch up on whatever was missed.
    if (selected && (!signal.id || signal.id === selected)) {
      detail.reload();
      setThreadVersion((v) => v + 1);
    }
  }, [signal.n]);
  // Open the first ticket on wide screens so the page is never empty.
  useEffect(() => {
    const first = list.data?.items[0];
    if (!selected && first && window.matchMedia('(min-width: 1100px)').matches)
      onSelect(first.id);
  }, [list.data, selected, onSelect]);

  async function act(action: ActInput) {
    const d = detail.data;
    if (!d) return false;
    setBusy(true);
    setActError('');
    try {
      await tickets.act(d.ticket.id, {
        ...action,
        expectedVersion: d.ticket.version,
        idempotencyKey: newKey(),
      } as Parameters<Tickets['act']>[1]);
      detail.reload();
      list.reload();
      setThreadVersion((v) => v + 1);
      return true;
    } catch (failure) {
      setActError(
        failure instanceof ApiError && failure.status === 409
          ? 'This ticket changed while you were looking. It has been refreshed; try again.'
          : failure instanceof ApiError && failure.status === 403
            ? 'Only the assignee or a team lead can do that.'
            : failure instanceof ApiError && failure.status === 400
              ? failure.message || 'Check the value and try again.'
              : 'That didn’t save. Check your connection and try again.',
      );
      detail.reload();
      return false;
    } finally {
      setBusy(false);
    }
  }

  const page = list.data;
  const rows = page?.items ?? [];
  const waiting = rows.filter((r) => r.state === 'waiting');
  const rest =
    chip === 'open' ? rows.filter((r) => r.state !== 'waiting') : rows;
  const longest = waiting.reduce(
    (max, r) =>
      Math.max(
        max,
        r.waitingSince
          ? Math.floor(
              (now.getTime() - new Date(r.waitingSince).getTime()) / 60_000,
            )
          : 0,
      ),
    0,
  );
  const d = detail.data;
  // J/K follow the order on screen: the waiting group first on All open.
  const ordered = chip === 'open' ? [...waiting, ...rest] : rows;
  const watchIds = rows.map((r) => r.buyerId).join(',');
  const { watch } = live;
  useEffect(() => {
    const ids = watchIds ? watchIds.split(',') : [];
    if (d && !ids.includes(d.buyer.id)) ids.push(d.buyer.id);
    watch(ids);
  }, [watchIds, d?.buyer.id, watch]);
  const liveUp = live.live === 'up';
  const [compose, setCompose] = useState({
    mode: 'reply' as 'reply' | 'note',
    n: 0,
  });
  async function resolve() {
    if (!d) return;
    if (await act({ action: 'state', state: 'solved' }))
      onToast(`${d.ticket.ticketNo} solved. The buyer has been told.`);
  }
  // The key handler reads the latest screen through a ref, so it is added
  // once.
  const keys = useRef({ ordered, selected, d, busy, onSelect, resolve });
  keys.current = { ordered, selected, d, busy, onSelect, resolve };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { ordered, selected, d, busy, onSelect, resolve } = keys.current;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      )
        return;
      // Leave keys alone while a menu or dialog is open.
      if (document.querySelector('dialog[open], details.lv-sp-menu[open]'))
        return;
      const key = e.key.toLowerCase();
      if (key === 'j' || key === 'k') {
        if (!ordered.length) return;
        const at = ordered.findIndex((r) => r.id === selected);
        const next =
          at === -1
            ? ordered[0]
            : ordered[
                key === 'j'
                  ? Math.min(at + 1, ordered.length - 1)
                  : Math.max(at - 1, 0)
              ];
        if (next) {
          e.preventDefault();
          onSelect(next.id);
        }
      } else if ((key === 'r' || key === 'n') && d) {
        e.preventDefault();
        setCompose((c) => ({
          mode: key === 'r' ? 'reply' : 'note',
          n: c.n + 1,
        }));
      } else if (key === 'e' && d?.can.resolve && !d.can.take && !busy) {
        e.preventDefault();
        void resolve();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const snoozeTimes = [
    { label: '1 hour', at: () => new Date(now.getTime() + 3_600_000) },
    { label: '4 hours', at: () => new Date(now.getTime() + 4 * 3_600_000) },
    {
      label: 'Tomorrow 8am',
      at: () => {
        // 8am Lagos tomorrow = 07:00 UTC.
        const lagos = new Date(now.getTime() + 3_600_000);
        return new Date(
          Date.UTC(
            lagos.getUTCFullYear(),
            lagos.getUTCMonth(),
            lagos.getUTCDate() + 1,
            7,
          ),
        );
      },
    },
  ];

  return (
    <div className="lv-sp-inbox" data-open={selected ? 'thread' : 'list'}>
      <section className="lv-sp-col lv-sp-list" aria-label="Tickets">
        <div className="lv-sp-list-head">
          <label className="lv-sp-search">
            <Search size={16} aria-hidden />
            <span className="lv-sp-sr">Search tickets</span>
            <input
              type="search"
              value={q}
              maxLength={80}
              placeholder="Search people or T-number"
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <div className="lv-sp-chips" role="tablist" aria-label="Show">
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={chip === c.id}
                data-chip={c.id}
                onClick={() => setChip(c.id)}
              >
                {c.label} {page ? page.counts[c.id] : ''}
              </button>
            ))}
          </div>
        </div>
        {!online && (
          <p className="lv-sp-offline" role="status">
            You’re offline. The list will refresh when you reconnect.
          </p>
        )}
        {list.error && !page ? (
          <div className="lv-sp-empty" role="alert">
            <p>{list.error}</p>
            <Button variant="secondary" size="small" onClick={list.reload}>
              Try again
            </Button>
          </div>
        ) : !page ? (
          <div
            className="lv-sp-skeleton"
            aria-busy="true"
            aria-label="Loading"
          />
        ) : rows.length === 0 ? (
          <div className="lv-sp-empty">
            <Inbox size={28} aria-hidden />
            <p>
              {query
                ? 'No tickets match that search.'
                : chip === 'mine'
                  ? 'Nothing assigned to you right now.'
                  : chip === 'waiting'
                    ? 'Nobody is waiting for a person.'
                    : 'No open tickets. Well done.'}
            </p>
          </div>
        ) : (
          <div className="lv-sp-list-scroll">
            {chip === 'open' && waiting.length > 0 && (
              <>
                <h3 className="lv-sp-group">
                  <span>Waiting for a person · {waiting.length}</span>
                  {longest > 0 && (
                    <b>longest {formatSupportMinutes(longest)}</b>
                  )}
                </h3>
                <ul className="lv-sp-rows">
                  {waiting.map((r) => (
                    <Row
                      key={r.id}
                      row={r}
                      now={now}
                      current={r.id === selected}
                      typing={typingLabel(live.typing[r.id])}
                      online={liveUp ? live.online.has(r.buyerId) : undefined}
                      onOpen={() => onSelect(r.id)}
                    />
                  ))}
                </ul>
                {rest.length > 0 && (
                  <h3 className="lv-sp-group">Everything else</h3>
                )}
              </>
            )}
            <ul className="lv-sp-rows">
              {rest.map((r) => (
                <Row
                  key={r.id}
                  row={r}
                  now={now}
                  current={r.id === selected}
                  typing={typingLabel(live.typing[r.id])}
                  online={liveUp ? live.online.has(r.buyerId) : undefined}
                  onOpen={() => onSelect(r.id)}
                />
              ))}
            </ul>
            {page.total > rows.length && (
              <p className="lv-sp-more">
                Showing the latest {rows.length} of {page.total}. Search or use
                All tickets to find older ones.
              </p>
            )}
          </div>
        )}
      </section>

      <section className="lv-sp-col lv-sp-main" aria-label="Conversation">
        {!selected ? (
          <div className="lv-sp-empty lv-sp-pick">
            <Inbox size={32} aria-hidden />
            <p>Choose a ticket to read the conversation.</p>
          </div>
        ) : detail.error && !d ? (
          <div className="lv-sp-empty" role="alert">
            <p>{detail.error}</p>
            <Button variant="secondary" size="small" onClick={detail.reload}>
              Try again
            </Button>
          </div>
        ) : !d || d.ticket.id !== selected ? (
          <div
            className="lv-sp-skeleton is-tall"
            aria-busy="true"
            aria-label="Loading"
          />
        ) : (
          <>
            <header className="lv-sp-main-head">
              <button
                type="button"
                className="lv-sp-back"
                onClick={() => onSelect('')}
              >
                <ArrowLeft size={16} aria-hidden /> Tickets
              </button>
              <Avatar
                id={d.buyer.id}
                name={d.buyer.name}
                presence={
                  (liveUp ? live.online.has(d.buyer.id) : d.buyer.online)
                    ? 'online'
                    : 'offline'
                }
              />
              <div className="lv-sp-main-title">
                <h2>
                  {d.buyer.name} <small>· {d.ticket.ticketNo}</small>
                </h2>
                <p>
                  {(live.typing[d.ticket.id] ?? []).some(
                    (t) => t.by === 'buyer',
                  ) ? (
                    <span className="lv-sp-seen">typing…</span>
                  ) : (
                    d.ticket.subject
                  )}
                </p>
              </div>
              <div className="lv-sp-main-actions">
                {d.can.take && (
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => void act({ action: 'take' })}
                  >
                    {d.ticket.assigneeId ? 'Take over' : 'Take ticket'}
                  </Button>
                )}
                {d.can.resolve && !d.can.take && (
                  <>
                    {(d.ticket.state === 'open' ||
                      d.ticket.state === 'waiting_buyer') && (
                      <details className="lv-sp-menu">
                        <summary className="lv-sp-btn">Snooze</summary>
                        <div role="menu">
                          {snoozeTimes.map((s) => (
                            <button
                              key={s.label}
                              type="button"
                              role="menuitem"
                              disabled={busy}
                              onClick={(e) => {
                                (
                                  e.currentTarget.closest(
                                    'details',
                                  ) as HTMLDetailsElement
                                ).open = false;
                                void act({
                                  action: 'snooze',
                                  until: s.at().toISOString(),
                                });
                              }}
                            >
                              {s.label}
                            </button>
                          ))}
                        </div>
                      </details>
                    )}
                    <Button
                      size="small"
                      disabled={busy}
                      aria-keyshortcuts="E"
                      onClick={() => void resolve()}
                    >
                      Resolve
                    </Button>
                  </>
                )}
                {d.can.reopen && (
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void act({ action: 'reopen' })}
                  >
                    Reopen
                  </Button>
                )}
              </div>
            </header>
            {actError && (
              <p className="lv-sp-error lv-sp-act-error" role="alert">
                {actError}
              </p>
            )}
            <TicketThread
              detail={d}
              client={chat}
              tickets={tickets}
              version={threadVersion}
              me={me}
              typing={live.typing[d.ticket.id] ?? []}
              buyerSeenLive={live.seen[d.ticket.id + ':buyer'] ?? null}
              onTyping={(on, note) => live.sendTyping(d.ticket.id, on, note)}
              compose={compose}
              canReviewCancellation={canReviewCancellation}
              onChanged={() => {
                detail.reload();
                list.reload();
              }}
            />
          </>
        )}
      </section>
      {d && d.ticket.id === selected && (
        <TicketSide
          detail={d}
          now={now}
          busy={busy}
          onAct={act}
          check={
            <TicketCheckBlock
              ticketId={d.ticket.id}
              tickets={tickets}
              chat={chat}
              onGuide={onGuide}
              onNoted={() => {
                setThreadVersion((v) => v + 1);
                onToast('Ticket check added as a staff note.');
              }}
            />
          }
        />
      )}
    </div>
  );
}
