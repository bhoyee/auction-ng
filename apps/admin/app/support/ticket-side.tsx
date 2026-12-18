'use client';
import { useState, type ReactNode } from 'react';
import {
  canMoveTicket,
  formatNaira,
  supportCategories,
  supportCategoryLabels,
  supportPriorities,
  supportPriorityLabels,
  supportSlaView,
  formatSupportMinutes,
  supportTicketStateLabels,
  type SupportTicketAction,
  type SupportTicketDetail,
  type SupportTicketState,
} from '@auction-ng/shared';
import { X } from '@auction-ng/ui/web/icons';
import { Avatar, shortWhen } from './support-ui';

// The right column of Support › Inbox: who the buyer is and the ticket's
// status, priority, category, assignee and tags.

type Act = (action: SupportTicketAction) => Promise<boolean>;
type ActInput = SupportTicketAction extends infer A
  ? A extends SupportTicketAction
    ? Omit<A, 'expectedVersion' | 'idempotencyKey'>
    : never
  : never;

export function TicketSide({
  detail,
  now,
  busy,
  onAct,
  check,
}: {
  detail: SupportTicketDetail;
  now: Date;
  busy: boolean;
  onAct: (action: ActInput) => Promise<boolean>;
  /** Ticket check, shown under the buyer details. */
  check?: ReactNode;
}) {
  const { ticket: t, buyer: b } = detail;
  const [tag, setTag] = useState('');
  const [tagError, setTagError] = useState('');
  const sla = supportSlaView({
    state: t.state,
    channel: t.channel,
    dueAt: t.slaDueAt ? new Date(t.slaDueAt) : null,
    now,
  });
  const editable =
    t.state !== 'closed' &&
    (detail.can.resolve || detail.can.assign || !t.assigneeId);
  const statusChoices: SupportTicketState[] = (
    ['open', 'waiting_buyer', 'solved'] as const
  ).filter((s) => s === t.state || canMoveTicket(t.state, s));

  async function addTag() {
    const value = tag.trim().toLowerCase();
    if (!value) return;
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(value)) {
      setTagError('Use letters, numbers and dashes.');
      return;
    }
    setTagError('');
    if (await onAct({ action: 'tags', tags: [...t.tags, value] })) setTag('');
  }

  return (
    <aside className="lv-sp-side" aria-label="Buyer and ticket">
      <section className="lv-sp-side-block">
        <div className="lv-sp-buyer">
          <Avatar
            id={b.id}
            name={b.name}
            size="lg"
            presence={b.online ? 'online' : 'offline'}
          />
          <div>
            <h3>{b.name}</h3>
            <p>
              {b.online ? 'Online' : 'Offline'} · {b.email}
            </p>
          </div>
        </div>
        <div className="lv-sp-tags">
          {b.reseller && (
            <span className="lv-sp-chip" data-tone="indigo">
              Reseller
            </span>
          )}
          <span className="lv-sp-chip" data-tone={b.verified ? 'win' : 'grey'}>
            {b.verified ? 'Email verified' : 'Email not verified'}
          </span>
          <span className="lv-sp-chip" data-tone={b.strikes ? 'red' : 'grey'}>
            {b.strikes} {b.strikes === 1 ? 'strike' : 'strikes'}
          </span>
        </div>
        <dl className="lv-sp-facts">
          <dt>Wallet</dt>
          <dd>
            {formatNaira(b.walletAvailableKobo)} ·{' '}
            {formatNaira(b.walletHeldKobo)} held
          </dd>
          <dt>Spent</dt>
          <dd>
            {formatNaira(b.spentKobo)} · {b.wins}{' '}
            {b.wins === 1 ? 'win' : 'wins'}
          </dd>
          <dt>Last top-up</dt>
          <dd>
            {b.lastTopUp ? (
              <>
                {b.lastTopUp.reference}
                {' · '}
                <span data-tone={b.lastTopUp.credited ? 'win' : 'red'}>
                  {b.lastTopUp.credited ? 'credited' : 'not credited'}
                </span>
              </>
            ) : (
              'None yet'
            )}
          </dd>
        </dl>
        <a className="lv-sp-link" href={'/buyers/' + b.id}>
          Open buyer profile
        </a>
      </section>

      {check}

      {detail.dispute && (
        <DisputeBlock dispute={detail.dispute} ticketNo={t.ticketNo} />
      )}

      <section className="lv-sp-side-block lv-sp-side-ticket">
        <div className="lv-sp-side-head">
          <h3>Ticket {t.ticketNo}</h3>
          {sla.tone !== 'none' && (
            <span className="lv-sp-sla-pill" data-tone={sla.tone}>
              {sla.tone === 'paused'
                ? 'SLA paused'
                : sla.tone === 'breached'
                  ? `Past SLA by ${formatSupportMinutes(sla.minutes)}`
                  : `SLA ${formatSupportMinutes(sla.minutes)} left`}
            </span>
          )}
        </div>
        <label className="lv-sp-field">
          <span>Status</span>
          {statusChoices.length > 1 && editable ? (
            <select
              value={t.state}
              disabled={busy}
              onChange={(e) =>
                void onAct({
                  action: 'state',
                  state: e.target.value as 'open' | 'waiting_buyer' | 'solved',
                })
              }
            >
              {!statusChoices.includes(t.state) && (
                <option value={t.state}>
                  {supportTicketStateLabels[t.state]}
                </option>
              )}
              {statusChoices.map((s) => (
                <option key={s} value={s}>
                  {supportTicketStateLabels[s]}
                </option>
              ))}
            </select>
          ) : (
            <output>{supportTicketStateLabels[t.state]}</output>
          )}
        </label>
        <div className="lv-sp-field-row">
          <label className="lv-sp-field">
            <span>Priority</span>
            <select
              value={t.priority}
              data-priority={t.priority}
              disabled={busy || !editable}
              onChange={(e) =>
                void onAct({
                  action: 'priority',
                  priority: e.target
                    .value as (typeof supportPriorities)[number],
                })
              }
            >
              {supportPriorities.map((p) => (
                <option key={p} value={p}>
                  {supportPriorityLabels[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="lv-sp-field">
            <span>Category</span>
            <select
              value={t.category ?? 'other'}
              disabled={busy || !editable}
              onChange={(e) =>
                void onAct({
                  action: 'category',
                  category: e.target
                    .value as (typeof supportCategories)[number],
                })
              }
            >
              {supportCategories.map((c) => (
                <option key={c} value={c}>
                  {supportCategoryLabels[c]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="lv-sp-field">
          <span>Assigned to</span>
          {detail.can.assign ? (
            <select
              value={t.assigneeId ?? ''}
              disabled={busy}
              onChange={(e) =>
                void onAct({
                  action: 'assign',
                  assigneeId: e.target.value || null,
                })
              }
            >
              <option value="">Nobody yet</option>
              {detail.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          ) : (
            <output>{t.assigneeName ?? 'Nobody yet'}</output>
          )}
        </label>
        <div className="lv-sp-tags">
          {t.tags.map((x) => (
            <span key={x} className="lv-sp-chip" data-tone="grey">
              {x}
              {editable && (
                <button
                  type="button"
                  aria-label={'Remove tag ' + x}
                  disabled={busy}
                  onClick={() =>
                    void onAct({
                      action: 'tags',
                      tags: t.tags.filter((y) => y !== x),
                    })
                  }
                >
                  <X size={12} aria-hidden />
                </button>
              )}
            </span>
          ))}
          {editable && t.tags.length < 10 && (
            <form
              className="lv-sp-tag-add"
              onSubmit={(e) => {
                e.preventDefault();
                void addTag();
              }}
            >
              <label className="lv-sp-sr" htmlFor={'tag-' + t.id}>
                Add a tag
              </label>
              <input
                id={'tag-' + t.id}
                value={tag}
                maxLength={32}
                placeholder="+ tag"
                onChange={(e) => setTag(e.target.value)}
              />
            </form>
          )}
        </div>
        {tagError && (
          <p className="lv-sp-error" role="alert">
            {tagError}
          </p>
        )}
      </section>

      {b.earlier.length > 0 && (
        <section className="lv-sp-side-block">
          <h3>Earlier conversations</h3>
          <ul className="lv-sp-earlier">
            {b.earlier.map((e) => (
              <li key={e.id}>
                <a href={'/?section=support&conversation=' + e.id}>
                  {e.subject}
                </a>
                <small>
                  {' · '}
                  {supportTicketStateLabels[e.state].toLowerCase()}{' '}
                  {shortWhen(e.updatedAt, now)}
                </small>
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.events.length > 0 && (
        <details className="lv-sp-side-block lv-sp-history">
          <summary>History</summary>
          <ul>
            {detail.events.map((e, i) => (
              <li key={i}>
                <span>{e.text}</span>
                <small>
                  {e.actorName ? e.actorName + ' · ' : ''}
                  {shortWhen(e.createdAt, now)}
                </small>
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}

const refundStates = {
  requested: ['Waiting for approval', 'grey'],
  approved: ['Approved, paid to wallet', 'win'],
  rejected: ['Rejected', 'red'],
  sent_back: ['Sent back', 'grey'],
} as const;
const invoiceStates: Record<string, string> = {
  pending: 'Not paid yet',
  paid: 'Paid',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
};

/**
 * The order behind a dispute (2026-12-07). A dispute ends in a refund
 * request that finance approves, never a direct refund, or the ticket is
 * solved without one.
 */
function DisputeBlock({
  dispute: d,
  ticketNo,
}: {
  dispute: NonNullable<SupportTicketDetail['dispute']>;
  ticketNo: string;
}) {
  const invoice = '/orders/invoices/' + encodeURIComponent(d.invoiceNumber);
  const waiting = d.refunds.some((r) => r.status === 'requested');
  return (
    <section className="lv-sp-side-block lv-sp-dispute">
      <h3>
        {d.disputed ? 'Dispute' : 'Refund'} · {d.invoiceNumber}
      </h3>
      <p>Invoice: {invoiceStates[d.invoiceStatus] ?? d.invoiceStatus}</p>
      {d.refunds.length > 0 ? (
        <ul className="lv-sp-refunds">
          {d.refunds.map((r) => (
            <li key={r.ref}>
              <span>
                {r.ref} · {formatNaira(r.amountKobo)}
              </span>
              <span
                className="lv-sp-chip"
                data-tone={refundStates[r.status][1]}
              >
                {refundStates[r.status][0]}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-sp-muted">
          No refund requested yet. Request one if the buyer is owed money, or
          solve the ticket if not.
        </p>
      )}
      <div className="lv-sp-dispute-links">
        <a className="lv-sp-link" href={invoice}>
          Open invoice
        </a>
        {d.canRequestRefund && !waiting && d.invoiceStatus === 'paid' && (
          <a
            className="lv-sp-link"
            href={invoice + '?refund=' + encodeURIComponent(ticketNo)}
          >
            Request refund
          </a>
        )}
      </div>
    </section>
  );
}
export type { Act, ActInput };
