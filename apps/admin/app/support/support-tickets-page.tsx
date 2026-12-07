'use client';
import { useEffect, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import {
  formatSupportMinutes,
  supportCategories,
  supportCategoryLabels,
  supportChannelLabels,
  supportChannels,
  supportPriorities,
  supportPriorityLabels,
  type SupportKpis,
  type SupportTeam,
  type SupportTicketPage,
  type SupportTicketTab,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Bot, Search } from '@auction-ng/ui/web/icons';
import { useBatchLoad, useCursor } from '../batches/batch-ui';
import {
  Avatar,
  ChannelBadge,
  PriorityText,
  SlaText,
  StateBadge,
  categoryLabel,
  hoursSentence,
  isPastSla,
  newKey,
  shortWhen,
} from './support-ui';

// Support › All tickets (owner mockup admin-tickets.png, 2026-12-05).

type Tickets = ReturnType<typeof createSupportTicketsClient>;
const tabs: { id: SupportTicketTab; label: string }[] = [
  { id: 'open', label: 'All open' },
  { id: 'mine', label: 'Mine' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'past_sla', label: 'Past SLA' },
  { id: 'waiting_buyer', label: 'Waiting on buyer' },
  { id: 'solved', label: 'Solved' },
];
const attention: SupportTicketTab[] = [
  'unassigned',
  'past_sla',
  'waiting_buyer',
];
const seconds = (s: number | null) => {
  if (s === null) return '—';
  if (s < 3600)
    return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return formatSupportMinutes(s / 60);
};

function Kpis({ k }: { k?: SupportKpis }) {
  const cards = k
    ? [
        {
          label: 'Open tickets',
          value: String(k.open),
          note: `${k.withAssistant} with the assistant`,
        },
        {
          label: 'Waiting for a person',
          value: String(k.waiting),
          note: k.waiting
            ? `longest ${formatSupportMinutes(k.longestWaitMinutes)}`
            : 'nobody waiting',
          tone: k.longestWaitMinutes >= 5 ? 'red' : undefined,
        },
        {
          label: 'Past SLA',
          value: String(k.pastSla),
          note: k.pastSla ? k.pastSlaCategories.join(', ') : 'all on time',
          tone: k.pastSla ? 'red' : undefined,
        },
        {
          label: 'First reply, median',
          value: seconds(k.firstReplyChatSeconds),
          note: `live chat today · email ${k.firstReplyEmailSeconds === null ? '—' : formatSupportMinutes(k.firstReplyEmailSeconds / 60)}`,
        },
        {
          label: 'Solved by assistant',
          value:
            k.solvedByAssistantPercent === null
              ? '—'
              : `${k.solvedByAssistantPercent}%`,
          note: 'no person needed, 7 days',
        },
        {
          label: 'Satisfaction',
          value: k.rating === null ? '—' : `${k.rating.toFixed(1)} / 5`,
          note: `${k.ratings} ${k.ratings === 1 ? 'rating' : 'ratings'}, 30 days`,
        },
      ]
    : [];
  return (
    <div className="lv-sp-kpis" aria-busy={!k}>
      {k
        ? cards.map((c) => (
            <div className="lv-sp-kpi" key={c.label} data-tone={c.tone}>
              <span>{c.label}</span>
              <b>{c.value}</b>
              <small>{c.note}</small>
            </div>
          ))
        : Array.from({ length: 6 }, (_, i) => (
            <div className="lv-sp-kpi is-loading" key={i} />
          ))}
    </div>
  );
}

function Team({ team }: { team?: SupportTeam }) {
  return (
    <aside className="lv-sp-team" aria-label="Team right now">
      <h3>Team right now</h3>
      <p>Chats each person has / their limit</p>
      {!team ? (
        <div className="lv-sp-skeleton" aria-busy="true" aria-label="Loading" />
      ) : (
        <ul>
          {team.members.length === 0 && (
            <li className="lv-sp-team-empty">
              Nobody has opened the Inbox yet. Agents appear here when they do.
            </li>
          )}
          {team.members.map((m) => (
            <li key={m.userId}>
              <Avatar id={m.userId} name={m.name} presence={m.presence} />
              <span>
                <b>{m.name}</b>
                <small>
                  {m.presence === 'online'
                    ? 'Online'
                    : m.presence === 'away'
                      ? 'Away'
                      : 'Offline'}
                </small>
              </span>
              <b className="lv-sp-load">
                {m.load} / {m.chatLimit}
              </b>
            </li>
          ))}
          <li>
            <span className="lv-sp-bot" aria-hidden>
              <Bot size={16} />
            </span>
            <span>
              <b>Assistant</b>
              <small>Always on</small>
            </span>
            <b className="lv-sp-load">
              {team.assistantChats}{' '}
              {team.assistantChats === 1 ? 'chat' : 'chats'}
            </b>
          </li>
        </ul>
      )}
      {team && (
        <p className="lv-sp-hours">
          {hoursSentence(team.hours)} Outside hours the assistant answers and
          says when a person will reply. Chats are deleted 2 years after they
          close; the figures keep their numbers.
        </p>
      )}
    </aside>
  );
}

export function SupportTicketsPage({
  tickets,
  signal,
  now,
  lead,
  online,
  onOpen,
  onToast,
}: {
  tickets: Tickets;
  signal: number;
  now: Date;
  lead: boolean;
  online: boolean;
  onOpen: (id: string) => void;
  onToast: (message: string) => void;
}) {
  const [tab, setTab] = useState<SupportTicketTab>('open');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [channel, setChannel] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState('');
  const [assignee, setAssignee] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  const pages = useCursor();
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    pages.reset();
    setPicked([]);
  }, [tab, query, channel, category, priority, assignee]);
  const list = useBatchLoad<SupportTicketPage>(
    () =>
      tickets.list({
        tab,
        q: query,
        channel: (channel || undefined) as never,
        category: (category || undefined) as never,
        priority: (priority || undefined) as never,
        assignee: assignee || undefined,
        cursor: pages.cursor,
        limit: 50,
      }),
    [
      tickets,
      tab,
      query,
      channel,
      category,
      priority,
      assignee,
      pages.cursor,
      signal,
    ],
    30_000,
  );
  const kpis = useBatchLoad(() => tickets.kpis(), [tickets, signal], 60_000);
  const team = useBatchLoad(() => tickets.team(), [tickets, signal], 30_000);
  const page = list.data;
  const rows = page?.items ?? [];

  async function bulk(action: 'assign' | 'solve' | 'priority', value?: string) {
    if (!picked.length) return;
    setBulkBusy(true);
    setBulkError('');
    try {
      const result = await tickets.bulk({
        ids: picked,
        action,
        ...(action === 'assign' ? { assigneeId: value || null } : {}),
        ...(action === 'priority' ? { priority: value as never } : {}),
        idempotencyKey: newKey(),
      });
      onToast(
        `${result.changed} ${result.changed === 1 ? 'ticket' : 'tickets'} updated` +
          (result.skipped
            ? `, ${result.skipped} skipped because they changed or can’t move`
            : '') +
          '.',
      );
      setPicked([]);
      list.reload();
      team.reload();
    } catch {
      setBulkError('That didn’t save. Check your connection and try again.');
    } finally {
      setBulkBusy(false);
    }
  }
  const agents = team.data?.members ?? [];

  return (
    <div className="lv-sp-tickets">
      <Kpis k={kpis.data} />
      <div className="lv-sp-tickets-grid">
        <section className="lv-sp-card" aria-label="Tickets">
          <div className="lv-sp-tabs" role="tablist" aria-label="Tickets">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                {t.label}
                <span
                  className="lv-sp-count"
                  data-attention={
                    attention.includes(t.id) && (page?.counts[t.id] ?? 0) > 0
                  }
                >
                  {page ? page.counts[t.id].toLocaleString('en-NG') : '·'}
                </span>
              </button>
            ))}
          </div>
          <div className="lv-sp-filters">
            <label className="lv-sp-search">
              <Search size={16} aria-hidden />
              <span className="lv-sp-sr">Search tickets</span>
              <input
                type="search"
                value={q}
                maxLength={80}
                placeholder="Ticket, buyer name or email"
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <label className="lv-sp-filter">
              <span className="lv-sp-sr">Channel</span>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
              >
                <option value="">Channel</option>
                {supportChannels.map((c) => (
                  <option key={c} value={c}>
                    {supportChannelLabels[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="lv-sp-filter">
              <span className="lv-sp-sr">Category</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">Category</option>
                {supportCategories.map((c) => (
                  <option key={c} value={c}>
                    {supportCategoryLabels[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="lv-sp-filter">
              <span className="lv-sp-sr">Priority</span>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="">Priority</option>
                {supportPriorities.map((p) => (
                  <option key={p} value={p}>
                    {supportPriorityLabels[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="lv-sp-filter">
              <span className="lv-sp-sr">Assignee</span>
              <select
                value={assignee}
                onChange={(e) => setAssignee(e.target.value)}
              >
                <option value="">Assignee</option>
                <option value="none">Nobody yet</option>
                {agents.map((a) => (
                  <option key={a.userId} value={a.userId}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {lead && picked.length > 0 && (
            <div
              className="lv-sp-bulk"
              role="region"
              aria-label="Selected tickets"
            >
              <b>{picked.length} selected</b>
              <label className="lv-sp-filter">
                <span className="lv-sp-sr">Assign selected to</span>
                <select
                  value=""
                  disabled={bulkBusy}
                  onChange={(e) =>
                    e.target.value &&
                    void bulk(
                      'assign',
                      e.target.value === 'none' ? '' : e.target.value,
                    )
                  }
                >
                  <option value="">Assign to…</option>
                  <option value="none">Nobody (back to queue)</option>
                  {agents.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="lv-sp-filter">
                <span className="lv-sp-sr">Set priority</span>
                <select
                  value=""
                  disabled={bulkBusy}
                  onChange={(e) =>
                    e.target.value && void bulk('priority', e.target.value)
                  }
                >
                  <option value="">Set priority…</option>
                  {supportPriorities.map((p) => (
                    <option key={p} value={p}>
                      {supportPriorityLabels[p]}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                size="small"
                variant="secondary"
                disabled={bulkBusy}
                onClick={() => void bulk('solve')}
              >
                Solve {picked.length}
              </Button>
              <button
                type="button"
                className="lv-sp-linkbtn"
                onClick={() => setPicked([])}
              >
                Clear
              </button>
              {bulkError && (
                <p className="lv-sp-error" role="alert">
                  {bulkError}
                </p>
              )}
            </div>
          )}
          {!online && (
            <p className="lv-sp-offline" role="status">
              You’re offline. Figures will refresh when you reconnect.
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
              className="lv-sp-skeleton is-tall"
              aria-busy="true"
              aria-label="Loading"
            />
          ) : rows.length === 0 ? (
            <div className="lv-sp-empty">
              <p>
                {query || channel || category || priority || assignee
                  ? 'No tickets match these filters. Clear a filter to see more.'
                  : tab === 'past_sla'
                    ? 'Every ticket is inside its reply time.'
                    : tab === 'solved'
                      ? 'No solved tickets yet.'
                      : 'No tickets here right now.'}
              </p>
            </div>
          ) : (
            <table className="lv-sp-table">
              <thead>
                <tr>
                  {lead && (
                    <th scope="col" className="lv-sp-pick-col">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={picked.length === rows.length}
                        onChange={(e) =>
                          setPicked(
                            e.target.checked ? rows.map((r) => r.id) : [],
                          )
                        }
                      />
                    </th>
                  )}
                  <th scope="col">Ticket</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Channel</th>
                  <th scope="col">Priority</th>
                  <th scope="col">Status</th>
                  <th scope="col">Assignee</th>
                  <th scope="col">SLA</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    {lead && (
                      <td className="lv-sp-pick-col">
                        <input
                          type="checkbox"
                          aria-label={'Select ' + r.ticketNo}
                          checked={picked.includes(r.id)}
                          onChange={(e) =>
                            setPicked((p) =>
                              e.target.checked
                                ? [...p, r.id]
                                : p.filter((x) => x !== r.id),
                            )
                          }
                        />
                      </td>
                    )}
                    <td data-label="Ticket">
                      <a
                        className="lv-sp-ticket-link"
                        href={'/?section=support&conversation=' + r.id}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey) return;
                          e.preventDefault();
                          onOpen(r.id);
                        }}
                      >
                        {r.ticketNo}
                      </a>
                    </td>
                    <td data-label="Subject" className="lv-sp-subject">
                      <b>{r.subject}</b>
                      <small>
                        {r.buyerName} · {categoryLabel(r.category)}
                      </small>
                    </td>
                    <td data-label="Channel">
                      <ChannelBadge channel={r.channel} />
                    </td>
                    <td data-label="Priority">
                      <PriorityText priority={r.priority} />
                    </td>
                    <td data-label="Status">
                      <StateBadge
                        state={r.state}
                        pastSla={isPastSla(r, now)}
                        assistantSolved={r.byAssistant}
                      />
                    </td>
                    <td data-label="Assignee">
                      {r.assigneeName
                        ? r.assigneeName.split(' ')[0] +
                          (r.assigneeName.split(' ')[1]
                            ? ' ' + r.assigneeName.split(' ')[1]?.[0] + '.'
                            : '')
                        : r.state === 'assistant' ||
                            (r.byAssistant &&
                              (r.state === 'solved' || r.state === 'closed'))
                          ? 'Assistant'
                          : '—'}
                    </td>
                    <td data-label="SLA" className="lv-sp-sla-cell">
                      <SlaText row={r} now={now} />
                      <small>updated {shortWhen(r.updatedAt, now)}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {page && rows.length > 0 && (
            <footer className="lv-sp-table-foot">
              <span>
                Showing {rows.length} of {page.total.toLocaleString('en-NG')}
                {tab === 'open' ? ' open' : ''}
              </span>
              <span className="lv-sp-pager">
                <Button
                  variant="secondary"
                  size="small"
                  disabled={pages.page === 1}
                  onClick={pages.previous}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="small"
                  disabled={!page.nextCursor}
                  onClick={() => pages.next(page.nextCursor)}
                >
                  Next
                </Button>
              </span>
            </footer>
          )}
        </section>
        <Team team={team.data} />
      </div>
    </div>
  );
}
