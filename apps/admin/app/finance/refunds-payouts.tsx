'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatNaira,
  queueStatusTone,
  queueTabLabels,
  queueTabs,
  withdrawalReviewReasonLabels,
  payoutLevyLabels,
  type PayoutDetail,
  type QueueItem,
  type QueueQuery,
  type QueueTab,
  type RefundDetail,
} from '@auction-ng/shared';
import {
  createRefundsPayoutsClient,
  type QueueAction,
} from '@auction-ng/api-client/refunds-payouts';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Search,
  TriangleAlert,
} from '@auction-ng/ui/web/icons';
import { LoadState, Pager, useBatchLoad, useCursor } from '../batches/batch-ui';
import { useChange } from '../expenses/expense-ui';
import { QUEUE_CHANGED_EVENT } from '../nav-counts';

// Finance › Refunds and payouts (owner mockups admin-refunds.png and
// admin-payout.png, 2026-12-04). One queue of refund requests and buyer
// withdrawals. Refunds: one approval by someone with refunds.manage who
// didn't ask. Withdrawals above the admin-set amount wait for one finance
// approval. Nobody decides their own request; the server enforces all of it.

type Client = ReturnType<typeof createRefundsPayoutsClient>;
type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
const BASE = '/finance/refunds-payouts';
/** Refreshes quietly this often, and straight away on staff updates. */
const LIVE_MS = 15_000;

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dayFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});
const lagosDate = (iso: string) =>
  new Date(new Date(iso).getTime() + 3_600_000).toISOString().slice(0, 10);
/** "today 07:20", "yesterday 18:02" or "3 Dec 09:15", Lagos time. */
export function whenText(iso: string, now = Date.now()) {
  const day = lagosDate(iso);
  const today = lagosDate(new Date(now).toISOString());
  const yesterday = lagosDate(new Date(now - 86_400_000).toISOString());
  const time = timeFormat.format(new Date(iso));
  return day === today
    ? 'today ' + time
    : day === yesterday
      ? 'yesterday ' + time
      : dayFormat.format(new Date(iso)) + ' ' + time;
}
/** "12 min", "2 h", "1 day". */
export function ageText(iso: string, now = Date.now()) {
  const minutes = Math.max(
    0,
    Math.floor((now - new Date(iso).getTime()) / 60_000),
  );
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' h';
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? ' day' : ' days');
}
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const possessive = (name: string) => name + (name.endsWith('s') ? '’' : '’s');
const tones = {
  waiting: 'amber',
  progress: 'indigo',
  done: 'green',
  bad: 'red',
  neutral: 'grey',
} as const;
function StatusPill({
  kind,
  status,
  label,
}: {
  kind: 'refund' | 'payout';
  status: string;
  label: string;
}) {
  return (
    <span
      className="lv-setup-pill"
      data-tone={tones[queueStatusTone(kind, status)]}
    >
      {label}
    </span>
  );
}

/** The ref in the address: /finance/refunds-payouts/REF-2291, or ?ref= from bell links. */
function readAddress() {
  const url = new URL(window.location.href);
  const fromPath = url.pathname.startsWith(BASE + '/')
    ? decodeURIComponent(url.pathname.slice(BASE.length + 1))
    : '';
  const ref = (fromPath || url.searchParams.get('ref') || '').toUpperCase();
  const tab = url.searchParams.get('view');
  return {
    ref: /^(REF|PAY)-\d{1,15}$/.test(ref) ? ref : undefined,
    tab: (queueTabs as readonly string[]).includes(tab ?? '')
      ? (tab as QueueTab)
      : undefined,
  };
}
function writeAddress(ref: string | undefined, tab: QueueTab, push: boolean) {
  const path = BASE + (ref ? '/' + ref : '');
  const query = tab === 'waiting' ? '' : '?view=' + tab;
  if (window.location.pathname + window.location.search === path + query)
    return;
  history[push ? 'pushState' : 'replaceState'](null, '', path + query);
}

export function RefundsPayoutsArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: Credentials & { online: boolean }) {
  const client = useMemo(
    () => createRefundsPayoutsClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [tab, setTab] = useState<QueueTab>('waiting');
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState('');
  const [filters, setFilters] = useState<QueueQuery>({});
  const [search, setSearch] = useState('');
  const cursor = useCursor();
  const resetCursor = cursor.reset;
  // Search while typing, like the other staff lists.
  useEffect(() => {
    const q = search.trim() || undefined;
    if (q === filters.q) return;
    const timer = setTimeout(() => {
      resetCursor();
      setFilters((f) => ({ ...f, q }));
    }, 250);
    return () => clearTimeout(timer);
  }, [search, filters.q, resetCursor]);
  useEffect(() => {
    const sync = () => {
      const a = readAddress();
      setSelected(a.ref);
      setTab(a.tab ?? 'waiting');
      // Bell links (/?section=finance&tab=withdrawals&ref=…) become the
      // page's own address.
      writeAddress(a.ref, a.tab ?? 'waiting', false);
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const query: QueueQuery = {
    ...filters,
    tab,
    q: filters.q,
    cursor: cursor.cursor,
  };
  const page = useBatchLoad(
    () => client.list(query),
    [client, JSON.stringify(query)],
    LIVE_MS,
  );
  const open = (ref: string | undefined) => {
    setNotice('');
    setSelected(ref);
    writeAddress(ref, tab, true);
  };
  const choose = (next: QueueTab) => {
    setTab(next);
    cursor.reset();
    writeAddress(selected, next, false);
  };
  const limit = page.data?.approvalAboveKobo;
  return (
    <section className="lv-rp" aria-labelledby="rp-title">
      <header className="lv-rp-head">
        <p className="lv-rp-eyebrow">Finance</p>
        <h2 id="rp-title">Refunds and payouts</h2>
        <p>
          Refunds need one approval from someone who can approve refunds.
          Withdrawals up to {limit === undefined ? '…' : formatNaira(limit)} pay
          automatically when every check passes; above that, one finance
          approval. Nobody approves their own request.
        </p>
      </header>
      {!online && (
        <p className="lv-rp-offline" role="status">
          You’re offline. Showing the last list; actions wait until you’re back.
        </p>
      )}
      {notice && (
        <p className="lv-rp-notice" role="status">
          <Check size={16} aria-hidden="true" /> {notice}
        </p>
      )}
      <div className="lv-rp-grid" data-open={selected ? 'detail' : 'list'}>
        <div className="lv-rp-card lv-rp-queue">
          <div className="lv-rp-tabs" role="tablist" aria-label="Queue">
            {queueTabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => choose(t)}
              >
                {queueTabLabels[t]}
                <span
                  className="lv-rp-count"
                  data-attention={
                    t === 'waiting' && (page.data?.counts.waiting ?? 0) > 0
                      ? 'true'
                      : undefined
                  }
                >
                  {page.data?.counts[t] ?? '·'}
                </span>
              </button>
            ))}
          </div>
          <form
            className="lv-rp-filters"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              cursor.reset();
              setFilters((f) => ({ ...f, q: search.trim() || undefined }));
            }}
          >
            <label className="lv-rp-search">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">Search the queue</span>
              <input
                type="search"
                value={search}
                maxLength={80}
                placeholder="Buyer, invoice, REF- or PAY- number"
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label className="lv-rp-select">
              <span className="sr-only">Type</span>
              <select
                value={filters.type ?? ''}
                onChange={(e) => {
                  cursor.reset();
                  setFilters((f) => ({
                    ...f,
                    type:
                      e.target.value === 'refund' || e.target.value === 'payout'
                        ? e.target.value
                        : undefined,
                  }));
                }}
              >
                <option value="">Refunds and payouts</option>
                <option value="refund">Refunds only</option>
                <option value="payout">Payouts only</option>
              </select>
            </label>
            <MoreFilters
              filters={filters}
              requesters={page.data?.requesters ?? []}
              onChange={(next) => {
                cursor.reset();
                setFilters((f) => ({ ...f, ...next }));
              }}
            />
          </form>
          {!page.data ? (
            <LoadState error={page.error} onRetry={page.reload} rows />
          ) : page.data.items.length === 0 ? (
            <div className="lv-rp-empty">
              <p>
                {filters.q || filters.type || filters.minKobo !== undefined
                  ? 'Nothing matches these filters.'
                  : tab === 'waiting'
                    ? 'Nothing waiting. Nice.'
                    : 'Nothing here yet.'}
              </p>
            </div>
          ) : (
            <ul className="lv-rp-list">
              {page.data.items.map((item) => (
                <QueueRow
                  key={item.ref}
                  item={item}
                  active={item.ref === selected}
                  onOpen={() => open(item.ref)}
                />
              ))}
            </ul>
          )}
          {page.error && page.data && (
            <p className="lv-rp-stale" role="alert">
              Couldn’t refresh: {page.error}{' '}
              <button type="button" onClick={page.reload}>
                Try again
              </button>
            </p>
          )}
          <Pager
            page={cursor.page}
            next={!!page.data?.nextCursor}
            onPrevious={cursor.previous}
            onNext={() => cursor.next(page.data?.nextCursor)}
            label="Queue pages"
          />
        </div>
        {selected ? (
          <Detail
            key={selected}
            client={client}
            refId={selected}
            online={online}
            approvalAboveKobo={limit}
            onBack={() => open(undefined)}
            onDone={(message, nextRef) => {
              setNotice(message);
              page.reload();
              if (nextRef && nextRef !== selected) open(nextRef);
            }}
          />
        ) : (
          <div className="lv-rp-card lv-rp-placeholder">
            <p>Choose a refund or payout to see its details.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function QueueRow({
  item,
  active,
  onOpen,
}: {
  item: QueueItem;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="lv-rp-row"
        aria-current={active ? 'true' : undefined}
        onClick={onOpen}
      >
        <span className="lv-rp-kind" data-kind={item.kind}>
          {item.kind === 'refund' ? 'Refund' : 'Payout'}
        </span>
        <span className="lv-rp-row-main">
          <b>{item.title}</b>
          <small>{item.summary}</small>
          {item.levyWaiting && (
            <span className="lv-rp-levy-badge">{payoutLevyLabels.waiting}</span>
          )}
          {item.idStatus && (
            <span className="lv-rp-id-badge" data-status={item.idStatus}>
              {item.idStatus === 'waiting'
                ? 'ID requested: waiting for the buyer'
                : 'ID received: ready to review'}
            </span>
          )}
        </span>
        <span className="lv-rp-row-amount">
          <b>{formatNaira(item.amountKobo)}</b>
          <small>
            <span className="sr-only">{item.ref}, </span>
            {ageText(item.createdAt)}
          </small>
        </span>
      </button>
    </li>
  );
}

function MoreFilters({
  filters,
  requesters,
  onChange,
}: {
  filters: QueueQuery;
  requesters: { id: string; name: string }[];
  onChange: (next: Partial<QueueQuery>) => void;
}) {
  const naira = (value: string) => {
    const n = Number(value.replace(/[₦,\s]/g, ''));
    return value.trim() && Number.isFinite(n) && n >= 0
      ? Math.round(n * 100)
      : undefined;
  };
  const active = [
    filters.minKobo,
    filters.maxKobo,
    filters.requestedBy,
    filters.from,
    filters.to,
  ].some((v) => v !== undefined);
  return (
    <details className="lv-rp-more">
      <summary>More filters{active ? ' (on)' : ''}</summary>
      <div className="lv-rp-more-body">
        <Input
          label="From ₦"
          inputMode="numeric"
          defaultValue={
            filters.minKobo == null ? '' : String(Number(filters.minKobo) / 100)
          }
          onBlur={(e) => onChange({ minKobo: naira(e.target.value) })}
        />
        <Input
          label="To ₦"
          inputMode="numeric"
          defaultValue={
            filters.maxKobo == null ? '' : String(Number(filters.maxKobo) / 100)
          }
          onBlur={(e) => onChange({ maxKobo: naira(e.target.value) })}
        />
        <label className="agn-field">
          <span>Requested by</span>
          <select
            className="agn-input"
            value={filters.requestedBy ?? ''}
            onChange={(e) =>
              onChange({ requestedBy: e.target.value || undefined })
            }
          >
            <option value="">Anyone</option>
            {requesters.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <Input
          label="From day"
          type="date"
          defaultValue={filters.from ?? ''}
          onChange={(e) => onChange({ from: e.target.value || undefined })}
        />
        <Input
          label="To day"
          type="date"
          defaultValue={filters.to ?? ''}
          onChange={(e) => onChange({ to: e.target.value || undefined })}
        />
      </div>
    </details>
  );
}

function Detail({
  client,
  refId,
  online,
  approvalAboveKobo,
  onBack,
  onDone,
}: {
  client: Client;
  refId: string;
  online: boolean;
  approvalAboveKobo?: number;
  onBack: () => void;
  onDone: (message: string, nextRef?: string) => void;
}) {
  const detail = useBatchLoad(
    () => client.detail(refId),
    [client, refId],
    LIVE_MS,
  );
  const [note, setNote] = useState('');
  const change = useChange(() => {});
  const lastAction = useRef<QueueAction | undefined>(undefined);
  const run = (action: QueueAction) => {
    lastAction.current = action;
    void change.run(async (key) => {
      const done = await client.act(refId, action, {
        idempotencyKey: key,
        note: note.trim() || (action === 'send-now' ? 'Sent now' : note),
      });
      setNote('');
      detail.reload();
      // The sidebar counter re-reads the Waiting for approval count.
      window.dispatchEvent(new Event(QUEUE_CHANGED_EVENT));
      const retried = /PAY-\d+/.exec(done.message)?.[0];
      onDone(done.message, action === 'retry' && retried ? retried : undefined);
      return done;
    });
  };
  const d = detail.data;
  return (
    <article className="lv-rp-card lv-rp-detail" aria-live="polite">
      <button type="button" className="lv-rp-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" /> Back to the list
      </button>
      {!d ? (
        <LoadState error={detail.error} onRetry={detail.reload} />
      ) : (
        <>
          <header className="lv-rp-detail-head">
            <div className="lv-rp-detail-top">
              <span>{d.ref}</span>
              <StatusPill
                kind={d.kind}
                status={d.status}
                label={d.statusLabel}
              />
            </div>
            {d.kind === 'refund' ? (
              <>
                <h3>
                  Refund {formatNaira(d.amountKobo)} to{' '}
                  {possessive(d.buyer.name)} wallet
                </h3>
                <p>
                  {d.invoice.number} · requested by {d.requestedBy.name} (
                  {d.requestedBy.role}) · {whenText(d.createdAt)}
                  {d.resubmits && <> · edited from {d.resubmits}</>}
                </p>
              </>
            ) : (
              <>
                <h3>
                  Pay {formatNaira(d.amountKobo)} to {possessive(d.buyer.name)}{' '}
                  bank
                </h3>
                <p>
                  {d.retryOf
                    ? 'Retry of ' + d.retryOf + ', started by finance'
                    : 'Withdrawal requested by the buyer'}{' '}
                  · {whenText(d.createdAt)}
                  {d.reasons.includes('over_limit') &&
                    approvalAboveKobo !== undefined && (
                      <>
                        {' '}
                        · over {formatNaira(approvalAboveKobo)}, so a person
                        must approve
                      </>
                    )}
                </p>
              </>
            )}
          </header>
          {d.kind === 'refund' ? <RefundBody d={d} /> : <PayoutBody d={d} />}
          <Actions
            d={d}
            note={note}
            onNote={setNote}
            busy={change.busy}
            online={online}
            error={change.errors.form ?? change.errors.note ?? ''}
            onAction={run}
          />
          <Records d={d} />
        </>
      )}
    </article>
  );
}

function Steps({
  steps,
}: {
  steps: {
    label: string;
    hint: string;
    state: 'done' | 'now' | 'next' | 'bad';
  }[];
}) {
  return (
    <ol className="lv-rp-steps">
      {steps.map((s, i) => (
        <li key={s.label} data-state={s.state}>
          <span className="lv-rp-step-dot" aria-hidden="true">
            {s.state === 'done' ? (
              <Check size={14} />
            ) : s.state === 'bad' ? (
              '!'
            ) : (
              i + 1
            )}
          </span>
          <b>{s.label}</b>
          <small>{s.hint}</small>
          <span className="sr-only">
            {s.state === 'done'
              ? ', done'
              : s.state === 'now'
                ? ', current step'
                : s.state === 'bad'
                  ? ', stopped'
                  : ''}
          </span>
        </li>
      ))}
    </ol>
  );
}

function RefundBody({ d }: { d: RefundDetail }) {
  const requested = d.history[0];
  const decided = d.history.find(
    (h) => h.label !== 'Requested' && !h.label.startsWith('First'),
  );
  const stopped = d.status === 'rejected' || d.status === 'sent_back';
  const feesPart = d.lines.reduce((s, l) => s + l.refundFeesKobo, 0);
  return (
    <>
      <Steps
        steps={[
          {
            label: 'Requested',
            hint:
              firstName(d.requestedBy.name) +
              ' · ' +
              (requested ? timeFormat.format(new Date(requested.at)) : ''),
            state: 'done',
          },
          {
            label: stopped
              ? d.status === 'sent_back'
                ? 'Sent back'
                : 'Rejected'
              : 'Approve',
            hint: decided?.by
              ? firstName(decided.by)
              : d.can.approve
                ? 'you'
                : 'an approver',
            state: d.status === 'requested' ? 'now' : stopped ? 'bad' : 'done',
          },
          {
            label: 'Paid to wallet',
            hint: 'instant',
            state: d.status === 'approved' ? 'done' : 'next',
          },
        ]}
      />
      <div className="lv-rp-box">
        {d.lines.map((l) => (
          <div key={l.lotNumber} className="lv-rp-lines">
            <div className="lv-rp-line">
              <span>
                Lot {l.lotNumber} · {l.title}
              </span>
              <b>{formatNaira(l.hammerKobo)} hammer</b>
            </div>
            <div className="lv-rp-line is-sub">
              <span>Buyer premium on this lot</span>
              <span>{formatNaira(l.premiumKobo)}</span>
            </div>
            <div className="lv-rp-line is-sub">
              <span>Lot fee and VAT</span>
              <span>
                {l.refundFeesKobo
                  ? formatNaira(l.refundFeesKobo) +
                    ' of ' +
                    formatNaira(l.feesKobo) +
                    ' in this refund'
                  : 'not in this refund'}
              </span>
            </div>
          </div>
        ))}
        <div className="lv-rp-line is-total">
          <span>Refund</span>
          <b>{formatNaira(d.amountKobo)}</b>
        </div>
      </div>
      {d.differenceKobo !== 0 && (
        <p className="lv-rp-warning" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <span>
            Requested amount is {formatNaira(Math.abs(d.differenceKobo))}{' '}
            {d.differenceKobo > 0 ? 'more' : 'less'} than the lots’ hammer +
            premium ({formatNaira(d.hammerPremiumKobo)}).
            {feesPart > 0 &&
              ' ' + formatNaira(feesPart) + ' of it is lot fee and VAT.'}{' '}
            {d.status === 'requested' &&
              'Approve it as asked, or send it back to ' +
                firstName(d.requestedBy.name) +
                ' to change.'}
          </span>
        </p>
      )}
      <section className="lv-rp-section">
        <h4>Reason and evidence</h4>
        <p>
          {d.reasonLabel}
          {d.note ? ': ' + d.note : ''}
          {d.ticket && <> Ticket {d.ticket.number}.</>}
        </p>
        {d.ticket && (
          <a
            className="lv-rp-link"
            href={'/?section=support&conversation=' + d.ticket.id}
          >
            Open ticket {d.ticket.number}
            {d.ticket.photos.length
              ? ' (' +
                d.ticket.photos.length +
                (d.ticket.photos.length === 1 ? ' photo)' : ' photos)')
              : ''}
          </a>
        )}
      </section>
    </>
  );
}

function PayoutBody({ d }: { d: PayoutDetail }) {
  const sent = [
    'processing',
    'pending',
    'success',
    'failed',
    'reversed',
  ].includes(d.status);
  const failed = d.status === 'failed' || d.status === 'reversed';
  const stopped = d.status === 'rejected' || d.status === 'cancelled';
  const fee = d.feeKobo + d.levyKobo;
  return (
    <>
      <Steps
        steps={[
          {
            label: 'Requested',
            hint: 'buyer · ' + timeFormat.format(new Date(d.createdAt)),
            state: 'done',
          },
          {
            label: stopped
              ? d.status === 'cancelled'
                ? 'Cancelled'
                : 'Rejected'
              : d.reviewRequired
                ? 'Approve'
                : 'Auto-approved',
            hint: !d.reviewRequired
              ? 'every check passed'
              : d.can.approve
                ? 'you'
                : (d.history.find(
                    (h) => h.label === 'Approved' || h.label === 'Rejected',
                  )?.by ?? 'finance'),
            state: ['review', 'id_requested'].includes(d.status)
              ? 'now'
              : stopped
                ? 'bad'
                : 'done',
          },
          {
            label: 'Sent by Paystack',
            hint: d.waitingForBalance
              ? 'waiting for our balance'
              : 'usually minutes',
            state: sent ? 'done' : d.status === 'queued' ? 'now' : 'next',
          },
          {
            label: failed ? 'Failed' : 'In their bank',
            hint: failed ? 'money back in wallet' : 'bank confirms',
            state:
              d.status === 'success'
                ? 'done'
                : failed
                  ? 'bad'
                  : d.status === 'pending' || d.status === 'processing'
                    ? 'now'
                    : 'next',
          },
        ]}
      />
      {d.waitingForBalance && (
        <p className="lv-rp-warning" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <span>
            Approved, but our Paystack balance is too low. It sends by itself
            when the balance covers it, or press Send now after a top-up.
          </span>
        </p>
      )}
      {failed && d.failureReason && (
        <p className="lv-rp-warning is-bad" role="note">
          <CircleAlert size={16} aria-hidden="true" />
          <span>
            Paystack said: {d.failureReason.replace(/\.+$/, '')}.{' '}
            {d.returnedKobo === null
              ? 'The money is back in the buyer’s wallet.'
              : formatNaira(d.returnedKobo) + ' is back in the buyer’s wallet.'}
          </span>
        </p>
      )}
      {d.levy && <LevyCard d={d} levy={d.levy} />}
      {d.idCheck && d.status === 'id_requested' && (
        <IdCard idCheck={d.idCheck} />
      )}
      <div className="lv-rp-box">
        <div className="lv-rp-line">
          <span>To</span>
          <span>
            {d.bank.bankName} · ••• {d.bank.last4} · {d.bank.accountName}
          </span>
        </div>
        <div className="lv-rp-line">
          <span>Wallet before request</span>
          <span>
            {d.availableBeforeKobo === null
              ? '—'
              : formatNaira(d.availableBeforeKobo) + ' available'}
          </span>
        </div>
        <div className="lv-rp-line">
          <span>Set aside for this payout</span>
          <span>{formatNaira(d.totalKobo)}</span>
        </div>
        <div className="lv-rp-line">
          <span>Transfer fee</span>
          <span>{formatNaira(fee)} paid by the buyer</span>
        </div>
        <div className="lv-rp-line is-total">
          <span>Buyer receives</span>
          <b>{formatNaira(d.amountKobo)}</b>
        </div>
      </div>
      {d.reasons.length > 0 && (
        <p className="lv-rp-reasons">
          Waiting because:{' '}
          {d.reasons.map((r) => withdrawalReviewReasonLabels[r]).join('; ')}.
        </p>
      )}
      <section className="lv-rp-section">
        <h4>Automatic checks</h4>
        <ul className="lv-rp-checks">
          {d.checks.map((c) => (
            <li
              key={c.key}
              data-ok={c.ok || c.key === 'bank_used' ? 'yes' : 'no'}
            >
              <span className="lv-rp-check-icon" aria-hidden="true">
                {c.ok ? <Check size={14} /> : c.key === 'bank_used' ? 'i' : '!'}
              </span>
              <span>
                <b>{c.title}</b>
                <small>{c.detail}</small>
              </span>
              <span className="sr-only">
                {c.ok ? 'Passed' : 'Needs a look'}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/**
 * The ₦50 stamp duty of a failed ₦10,000+ transfer (owner rule 2026-12-04):
 * check Paystack, then record what it did. Returned goes to the buyer; kept
 * is borne by the buyer. GiddyDeal never pays it in advance.
 */
function LevyCard({
  d,
  levy,
}: {
  d: PayoutDetail;
  levy: NonNullable<PayoutDetail['levy']>;
}) {
  const amount = formatNaira(d.levyKobo);
  return (
    <section
      className="lv-rp-levy"
      data-status={levy.status}
      aria-labelledby="rp-levy-title"
    >
      <h4 id="rp-levy-title">{payoutLevyLabels[levy.status]}</h4>
      {levy.status === 'waiting' ? (
        <p>
          Paystack adds {amount} government stamp duty to transfers of ₦10,000
          or more, and doesn’t say if it comes back when a transfer fails.{' '}
          {levy.held
            ? `The buyer has the rest; the ${amount} is set aside in their wallet.`
            : `The buyer has the rest; the ${amount} is still with the payout.`}{' '}
          Check this transfer in the Paystack dashboard balance history, then
          record what happened.
        </p>
      ) : (
        <p>
          {levy.status === 'returned'
            ? `Paystack returned the ${amount}; it went to the buyer’s wallet.`
            : `Paystack kept the ${amount}; the buyer bears it.`}
          {levy.decidedBy && <> Recorded by {levy.decidedBy}.</>}
          {levy.note && <> “{levy.note}”</>}
        </p>
      )}
    </section>
  );
}

/**
 * Asked the buyer for ID (2026-12-05): they reply to our email with it.
 * Finance records that it arrived, then approves or rejects as usual.
 */
function IdCard({
  idCheck,
}: {
  idCheck: NonNullable<PayoutDetail['idCheck']>;
}) {
  return (
    <section
      className="lv-rp-id"
      data-status={idCheck.status}
      aria-labelledby="rp-id-title"
    >
      <h4 id="rp-id-title">
        {idCheck.status === 'waiting'
          ? 'ID requested: waiting for the buyer'
          : 'ID received: ready to review'}
      </h4>
      {idCheck.status === 'waiting' ? (
        <p>
          {idCheck.requestedBy ? idCheck.requestedBy + ' asked' : 'We asked'}{' '}
          the buyer for ID {whenText(idCheck.requestedAt)}. They were emailed to
          reply with a clear photo of a government ID, and see a banner on the
          site. When their reply arrives, check it and mark ID received.
        </p>
      ) : (
        <p>
          {idCheck.receivedBy
            ? 'Recorded by ' + idCheck.receivedBy
            : 'Recorded'}{' '}
          {idCheck.receivedAt ? whenText(idCheck.receivedAt) : ''}.
          {idCheck.note && <> “{idCheck.note}”</>} Approve or reject when you’re
          happy with it.
        </p>
      )}
    </section>
  );
}

function Actions({
  d,
  note,
  onNote,
  busy,
  online,
  error,
  onAction,
}: {
  d: RefundDetail | PayoutDetail;
  note: string;
  onNote: (v: string) => void;
  busy: boolean;
  online: boolean;
  error: string;
  onAction: (action: QueueAction) => void;
}) {
  const needsNote = note.trim().length < 3;
  const off = busy || !online;
  const buttons: {
    action: QueueAction;
    label: string;
    variant: 'primary' | 'secondary' | 'danger';
    note: boolean;
  }[] = [];
  if (d.kind === 'refund') {
    if (d.can.reject)
      buttons.push({
        action: 'reject',
        label: 'Reject',
        variant: 'danger',
        note: true,
      });
    if (d.can.sendBack)
      buttons.push({
        action: 'send-back',
        label: 'Send back to ' + firstName(d.requestedBy.name),
        variant: 'secondary',
        note: true,
      });
    if (d.can.approve)
      buttons.push({
        action: 'approve',
        label: 'Approve ' + formatNaira(d.amountKobo),
        variant: 'primary',
        note: true,
      });
    if (d.can.resubmit)
      buttons.push({
        action: 'resubmit',
        label: 'Resubmit with this note',
        variant: 'primary',
        note: true,
      });
  } else {
    if (d.can.reject)
      buttons.push({
        action: 'reject',
        label: 'Reject',
        variant: 'danger',
        note: true,
      });
    if (d.can.askForId)
      buttons.push({
        action: 'ask-for-id',
        label: 'Ask for ID',
        variant: 'secondary',
        note: true,
      });
    if (d.can.idReceived)
      buttons.push({
        action: 'id-received',
        label: 'Mark ID received',
        variant: 'secondary',
        note: true,
      });
    if (d.can.approve)
      buttons.push({
        action: 'approve',
        label: 'Approve and pay ' + formatNaira(d.amountKobo),
        variant: 'primary',
        note: true,
      });
    if (d.can.retry)
      buttons.push({
        action: 'retry',
        label: 'Retry transfer',
        variant: 'primary',
        note: true,
      });
    if (d.can.sendNow)
      buttons.push({
        action: 'send-now',
        label: 'Send now',
        variant: 'secondary',
        note: false,
      });
    if (d.can.levyKept)
      buttons.push({
        action: 'levy-kept',
        label: 'Paystack kept the ' + formatNaira(d.levyKobo),
        variant: 'secondary',
        note: true,
      });
    if (d.can.levyReturned)
      buttons.push({
        action: 'levy-returned',
        label: formatNaira(d.levyKobo) + ' came back: give it to the buyer',
        variant: 'primary',
        note: true,
      });
  }
  // A failed transfer: the note explains a retry or the ₦50 outcome.
  const afterFailure =
    d.kind === 'payout' && (d.can.retry || d.can.levyReturned);
  const blocked = d.kind === 'refund' ? d.blockedReason : null;
  if (!buttons.length)
    return blocked && d.status === 'requested' ? (
      <p className="lv-rp-hint">{blocked}</p>
    ) : null;
  const wantsNote = buttons.some((b) => b.note);
  return (
    <div className="lv-rp-actions">
      {wantsNote && (
        <Textarea
          label={
            d.kind === 'refund' && d.can.resubmit
              ? 'What you changed (required)'
              : afterFailure || (d.kind === 'payout' && d.can.idReceived)
                ? 'Note (required)'
                : 'Approval note (required)'
          }
          value={note}
          maxLength={500}
          rows={3}
          placeholder={
            d.kind === 'refund'
              ? 'e.g. Checked photos with the warehouse, crack confirmed'
              : afterFailure && d.can.levyReturned
                ? 'e.g. Paystack balance history shows the ₦50 credited back on 5 Dec'
                : afterFailure
                  ? 'e.g. The bank was down; the buyer asked us to try again'
                  : d.can.idReceived
                    ? 'e.g. Buyer emailed their NIN slip; the name matches the bank account'
                    : 'e.g. Called the buyer, they changed their mind about bidding'
          }
          onChange={(e) => onNote(e.target.value)}
        />
      )}
      {error && (
        <p className="agn-field-error" role="alert">
          {error}
        </p>
      )}
      <div className="lv-rp-buttons">
        {buttons.map((b) => (
          <Button
            key={b.action}
            variant={b.variant}
            disabled={off || (b.note && needsNote)}
            onClick={() => onAction(b.action)}
            className={b.variant === 'primary' ? 'lv-rp-primary' : ''}
          >
            {busy ? 'Working…' : b.label}
          </Button>
        ))}
      </div>
      {d.kind === 'payout' && (d.can.approve || d.can.reject) && (
        <p className="lv-rp-fine">
          Rejecting puts the money back in the buyer’s wallet and emails them
          the reason. If the bank transfer fails, the money goes back to their
          wallet automatically.
        </p>
      )}
      {d.kind === 'payout' && d.can.retry && (
        <p className="lv-rp-fine">
          A retry sets the money aside again and sends a new transfer, once. It
          needs enough in the buyer’s wallet and counts towards their daily
          limit.
        </p>
      )}
    </div>
  );
}

function Records({ d }: { d: RefundDetail | PayoutDetail }) {
  const walletHref = d.walletId ? '/finance/wallets/' + d.walletId : undefined;
  return (
    <details className="lv-rp-records">
      <summary>History and ledger entries</summary>
      <ol className="lv-rp-history">
        {d.history.map((h, i) => (
          <li key={i}>
            <b>{h.label}</b>
            <small>
              {h.by ? h.by + ' · ' : ''}
              {whenText(h.at)}
            </small>
            {h.note && <p>“{h.note}”</p>}
          </li>
        ))}
      </ol>
      {d.ledgerEntries.length > 0 ? (
        <ul className="lv-rp-ledger">
          {d.ledgerEntries.map((e) => (
            <li key={e.entryNumber}>
              {walletHref ? (
                <a
                  href={
                    walletHref + '?entry=' + encodeURIComponent(e.entryNumber)
                  }
                >
                  {e.entryNumber}
                </a>
              ) : (
                e.entryNumber
              )}{' '}
              · {e.label}
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-rp-hint">No ledger entries yet.</p>
      )}
      {d.kind === 'payout' && (
        <p className="lv-rp-hint">Paystack reference {d.paystackReference}</p>
      )}
      {d.kind === 'payout' && d.retriedAs && (
        <p className="lv-rp-hint">Retried as {d.retriedAs}.</p>
      )}
      {d.kind === 'refund' && d.resubmittedAs && (
        <p className="lv-rp-hint">Resubmitted as {d.resubmittedAs}.</p>
      )}
    </details>
  );
}
