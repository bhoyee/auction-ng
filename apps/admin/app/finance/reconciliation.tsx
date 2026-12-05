'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatNaira,
  lagosDay,
  reconciliationExceptionStatusLabels,
  reconciliationKindLabels,
  reconciliationRefundStatusLabels,
  reconciliationSourceLabels,
  shiftLagosDay,
  type ReconciliationDayDetail,
  type ReconciliationDaySummary,
  type ReconciliationDaysPage,
  type ReconciliationException,
  type ReconciliationExceptionStatus,
  type ReconciliationMonth,
} from '@auction-ng/shared';
import { createReconciliationClient } from '@auction-ng/api-client/reconciliation';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Paperclip,
  RotateCcw,
} from '@auction-ng/ui/web/icons';
import { LoadState, Pager, useBatchLoad, useCursor } from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';
import { onLongDay, useChange, when } from '../expenses/expense-ui';

// Finance › Reconciliation (owner mockup admin-recon.png, 2026-12-05). One
// Lagos day at a time: a calendar, Paystack against the ledger for money in
// and money out, and every difference with the one fix it needs. Every fix
// is a new ledger entry or a Paystack request with a note; nothing is edited.

type Client = ReturnType<typeof createReconciliationClient>;
type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
type Tab = 'open' | 'resolved';

const money = (kobo: number) => formatNaira(kobo);
/** "Friday 4 December". */
const longDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(day));
/** "4 Dec". */
const shortDay = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(new Date(day));
/** "5:00am Sat 5 Dec", in Lagos time. */
const checkedLabel = (iso: string) => {
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(at)
    .replace(' ', '');
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(at)
    .replace(',', '');
  return `${time} ${date}`;
};
const monthName = (month: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(month + '-01'));
const shiftMonth = (month: string, by: number) => {
  const d = new Date(month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};

/** One day's state in words, with a colour that is never the only signal. */
export function dayState(
  d: Pick<
    ReconciliationDaySummary,
    'status' | 'openExceptions' | 'openKobo' | 'failedAt' | 'checkedAt'
  >,
) {
  if (d.status === 'closed') return { tone: 'green', label: 'Closed' };
  if (d.failedAt) return { tone: 'red', label: 'Couldn’t check this day yet' };
  if (!d.checkedAt) return { tone: 'grey', label: 'Not checked yet' };
  if (d.status === 'matched')
    return { tone: 'blue', label: 'Matched · ready to close' };
  return {
    tone: 'amber',
    label: `${d.openExceptions} open · ${money(d.openKobo)}`,
  };
}
function DayPill({ day }: { day: ReconciliationDaySummary }) {
  const s = dayState(day);
  return (
    <span className="lv-setup-pill" data-tone={s.tone}>
      <span aria-hidden="true">●</span> {s.label}
    </span>
  );
}
const itemTones: Record<ReconciliationExceptionStatus, string> = {
  open: 'amber',
  explained: 'grey',
  credited: 'green',
  corrected: 'green',
  refunded: 'green',
  synced: 'green',
  cleared: 'grey',
};

/** The amount a problem is about: the gap for a mismatch, else the payment. */
export function itemKobo(e: ReconciliationException) {
  if (e.kind === 'amount' && e.paystackKobo !== null && e.oursKobo !== null)
    return Math.abs(e.paystackKobo - e.oursKobo);
  return e.paystackKobo ?? e.oursKobo ?? 0;
}
const signed = (kobo: number) => (kobo < 0 ? '−' : '+') + money(Math.abs(kobo));

/** The main button for an open problem, in the mockup's words. */
export function actionLabel(e: ReconciliationException) {
  switch (e.action) {
    case 'credit':
      return e.source === 'topup'
        ? `Credit ${money(e.paystackKobo ?? 0)}`
        : 'Apply payment';
    case 'correct':
      return e.kind === 'duplicate'
        ? 'Reverse duplicate'
        : e.fixKobo !== null && e.fixKobo < 0 && e.kind !== 'amount'
          ? 'Reverse credit'
          : 'Post correction';
    case 'refund':
      return e.refund && e.refund.status !== 'failed'
        ? 'Check refund'
        : 'Refund to sender';
    case 'sync':
      return 'Sync payout status';
    default:
      return null;
  }
}

const readDay = () => {
  const v = new URL(window.location.href).searchParams.get('day');
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
};

type Acting =
  | {
      kind: 'explain' | 'credit' | 'correct' | 'refund' | 'sync';
      item: ReconciliationException;
    }
  | { kind: 'close' | 'reopen' };

export function ReconciliationArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: Credentials & { online: boolean }) {
  const client = useMemo(
    () => createReconciliationClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const today = lagosDay();
  const [day, setDay] = useState(() => shiftLagosDay(today, -1));
  const [month, setMonth] = useState(() => day.slice(0, 7));
  const [tab, setTab] = useState<Tab>('open');
  const [notice, setNotice] = useState('');
  const [acting, setActing] = useState<Acting>();
  useEffect(() => {
    const fromUrl = readDay();
    if (fromUrl && fromUrl <= today) {
      setDay(fromUrl);
      setMonth(fromUrl.slice(0, 7));
    }
  }, [today]);
  const select = useCallback((next: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('day', next);
    history.replaceState(null, '', url);
    setNotice('');
    setTab('open');
    setDay(next);
    setMonth(next.slice(0, 7));
  }, []);
  const pager = useCursor();
  const load = useBatchLoad<ReconciliationDayDetail>(
    () => client.day(day, { cursor: pager.cursor, tab }),
    [client, day, tab, pager.cursor],
  );
  const calendar = useBatchLoad<ReconciliationMonth>(
    () => client.month(month),
    [client, month],
  );
  const check = useChange((message) => {
    setNotice(message);
    load.reload();
    calendar.reload();
  });
  const refundCheck = useChange((message) => {
    setNotice(message);
    load.reload();
    calendar.reload();
  });
  const d = load.data;
  const s = d?.summary ?? null;
  const closed = s?.status === 'closed';
  const done = (message: string) => {
    setActing(undefined);
    setNotice(message);
    load.reload();
    calendar.reload();
  };
  const previous = shiftLagosDay(day, -1);
  const next = shiftLagosDay(day, 1);
  const canNext = next < today;
  const closeBlock = !s?.checkedAt
    ? 'Check this day first.'
    : d && !d.dayOver
      ? 'A day can be closed once it’s over.'
      : s.openExceptions
        ? `Resolve the ${s.openExceptions} open ${s.openExceptions === 1 ? 'exception' : 'exceptions'} first.`
        : undefined;
  return (
    <section className="lv-rec" aria-labelledby="lv-rec-title">
      <header className="lv-rec-head">
        <div>
          <p className="lv-rec-eyebrow">Finance</p>
          <h1 id="lv-rec-title">Reconciliation · {longDay(day)}</h1>
          <p className="lv-setup-muted">
            Every naira Paystack handled that day, matched against our ledger
            {' · '}
            {!d
              ? 'loading'
              : s?.failedAt
                ? `couldn’t check this day yet (last try ${checkedLabel(s.failedAt)})`
                : s?.checkedAt
                  ? `checked ${checkedLabel(s.checkedAt)}`
                  : day === today
                    ? 'today is checked tonight at 1am'
                    : 'not checked yet'}
          </p>
        </div>
        <div className="lv-rec-head-actions">
          <Button
            variant="secondary"
            onClick={() => select(previous)}
            aria-label={`Previous day, ${longDay(previous)}`}
          >
            <ChevronLeft size={16} aria-hidden="true" /> {shortDay(previous)}
          </Button>
          <Button
            variant="secondary"
            disabled={!canNext}
            title={canNext ? undefined : 'Today is checked tonight.'}
            onClick={() => select(next)}
            aria-label={`Next day, ${longDay(next)}`}
          >
            {shortDay(next)} <ChevronRight size={16} aria-hidden="true" />
          </Button>
          {d?.canManage && !closed && (
            <Button
              variant="secondary"
              busy={check.busy}
              disabled={!online}
              onClick={() =>
                void check.run((idempotencyKey) =>
                  client.check({ idempotencyKey, day }),
                )
              }
            >
              <RotateCcw size={16} aria-hidden="true" /> Run again
            </Button>
          )}
          {d?.canManage && !closed && (
            <span
              className="lv-rec-tip"
              title={closeBlock}
              tabIndex={closeBlock ? 0 : undefined}
            >
              <Button
                disabled={!online || !!closeBlock}
                aria-describedby={closeBlock ? 'lv-rec-close-why' : undefined}
                onClick={() => setActing({ kind: 'close' })}
              >
                Close the day
              </Button>
              {closeBlock && (
                <span id="lv-rec-close-why" className="lv-rec-sr">
                  {closeBlock}
                </span>
              )}
            </span>
          )}
          {closed && d?.canReopen && (
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => setActing({ kind: 'reopen' })}
            >
              Reopen the day
            </Button>
          )}
        </div>
      </header>
      {check.errors.form && (
        <p className="lv-setup-error" role="alert">
          {check.errors.form}
        </p>
      )}
      {refundCheck.errors.form && (
        <p className="lv-setup-error" role="alert">
          {refundCheck.errors.form}
        </p>
      )}
      {notice && (
        <p className="lv-setup-inline-note" role="status">
          {notice}
        </p>
      )}
      {(!online || (load.error && d)) && (
        <p className="lv-setup-inline-note" role="status">
          {online
            ? 'Couldn’t refresh. Showing the last check.'
            : 'You’re offline. Showing the last check.'}
        </p>
      )}
      {s?.failedAt && !closed && (
        <p className="lv-rec-callout" data-tone="red" role="status">
          Couldn’t check this day yet: Paystack didn’t answer
          {s.failures > 1 ? ` (${s.failures} tries)` : ''}. It’s tried again
          tonight
          {d?.canManage ? ', or press Run again.' : '.'}
        </p>
      )}
      {closed && s?.closedAt && (
        <p className="lv-rec-callout">
          Closed by {s.closedBy} · {when(s.closedAt)}
          {s.closeNote && <> · “{s.closeNote}”</>}. Nothing on this day can
          change.
          {s.adjustedAt && (
            <>
              {' '}
              <b>Adjusted later:</b> {s.adjustedNote} ({s.adjustedBy},{' '}
              {when(s.adjustedAt)}).
            </>
          )}
        </p>
      )}
      {!closed && s?.reopenedAt && (
        <p className="lv-rec-callout">
          Reopened by {s.reopenedBy} · {when(s.reopenedAt)}
          {s.reopenReason && <> · “{s.reopenReason}”</>}
        </p>
      )}
      <div className="lv-rec-top">
        <CalendarCard
          load={calendar}
          month={month}
          selected={day}
          today={today}
          onMonth={setMonth}
          onPick={select}
        />
        <TotalsCard
          title="1 · Money in"
          paystack={s?.paystackInKobo}
          ours={s?.oursInKobo}
          totals={d?.moneyIn}
          noun={['payment', 'payments']}
          checked={!!s?.checkedAt}
          loading={!d}
        />
        <TotalsCard
          title="2 · Money out (payouts)"
          paystack={s?.paystackOutKobo}
          ours={s?.oursOutKobo}
          totals={d?.moneyOut}
          noun={['transfer', 'transfers']}
          checked={!!s?.checkedAt}
          loading={!d}
        />
      </div>
      <section
        className="lv-setup-card lv-setup-card--flush lv-rec-exceptions"
        aria-labelledby="lv-rec-items"
      >
        <header className="lv-rec-items-head">
          <div>
            <h3 id="lv-rec-items">Exceptions to resolve</h3>
            <p className="lv-setup-muted">
              Things that didn’t match. Every fix is a new ledger entry with a
              note; nothing is edited.
            </p>
          </div>
          {s && s.openExceptions > 0 && (
            <span className="lv-setup-pill" data-tone="amber">
              {s.openExceptions} open · {money(s.openKobo)}
            </span>
          )}
        </header>
        <div className="lv-rp-tabs" role="tablist" aria-label="Exceptions">
          {(['open', 'resolved'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => {
                pager.reset();
                setTab(t);
              }}
            >
              {t === 'open' ? 'Open' : 'Resolved on this day'}
              <span className="lv-rp-count">
                {d ? (t === 'open' ? d.openCount : d.resolvedCount) : '–'}
              </span>
            </button>
          ))}
        </div>
        {!d ? (
          <LoadState error={load.error} onRetry={load.reload} rows />
        ) : !d.exceptions.length ? (
          <div className="lv-setup-state">
            <p>
              {tab === 'resolved'
                ? 'Nothing was resolved on this day yet.'
                : s?.checkedAt
                  ? 'Nothing open. Every Paystack payment and transfer on this day matches the ledger.'
                  : s?.failedAt
                    ? 'Couldn’t check this day yet.'
                    : 'This day hasn’t been checked against Paystack yet.'}
            </p>
          </div>
        ) : (
          <ul className="lv-rec-items">
            {d.exceptions.map((e) => (
              <ExceptionRow
                key={e.id}
                item={e}
                online={online}
                closed={closed}
                checking={refundCheck.busy}
                client={client}
                onAct={(kind) => setActing({ kind, item: e })}
                onCheckRefund={() =>
                  void refundCheck.run((idempotencyKey) =>
                    client.checkRefund({ idempotencyKey, id: e.id }),
                  )
                }
              />
            ))}
          </ul>
        )}
        <Pager
          label="Exception pages"
          page={pager.page}
          next={!!d?.nextCursor}
          onPrevious={pager.previous}
          onNext={() => pager.next(d?.nextCursor)}
        />
        <p className="lv-rec-foot">
          {closed
            ? 'This day is closed and locked. A later fix goes in today’s entries and is noted on this day.'
            : s && s.openExceptions > 0
              ? `When ${s.openExceptions === 1 ? 'this one is' : s.openExceptions === 2 ? 'both are' : `all ${s.openExceptions} are`} resolved, the day can be closed. Closed days are locked: a later fix to a closed day goes in today’s entries and is noted on the closed day.`
              : 'Closed days are locked: a later fix to a closed day goes in today’s entries and is noted on the closed day.'}
        </p>
      </section>
      {acting && (
        <ActionDialog
          client={client}
          day={day}
          acting={acting}
          onClose={() => setActing(undefined)}
          onDone={done}
        />
      )}
    </section>
  );
}

function CalendarCard({
  load,
  month,
  selected,
  today,
  onMonth,
  onPick,
}: {
  load: ReturnType<typeof useBatchLoad<ReconciliationMonth>>;
  month: string;
  selected: string;
  today: string;
  onMonth: (month: string) => void;
  onPick: (day: string) => void;
}) {
  const m = load.data?.month === month ? load.data : undefined;
  const byDay = new Map(m?.days.map((d) => [d.day, d]));
  const first = new Date(month + '-01T00:00:00Z');
  // Monday first, as in Nigerian office calendars.
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, (_, i) =>
      shiftLagosDay(month + '-01', i - lead),
    ),
    ...Array.from(
      { length: count },
      (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`,
    ),
  ];
  const p = m?.previous;
  return (
    <section className="lv-setup-card lv-rec-cal" aria-labelledby="lv-rec-cal">
      <header>
        <h3 id="lv-rec-cal">{monthName(month)}</h3>
        <div>
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => onMonth(shiftMonth(month, -1))}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Next month"
            disabled={shiftMonth(month, 1) > today.slice(0, 7)}
            onClick={() => onMonth(shiftMonth(month, 1))}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div
        className="lv-rec-cal-grid"
        role="grid"
        aria-label={monthName(month)}
      >
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => (
          <span key={w} className="lv-rec-cal-week" aria-hidden="true">
            {w}
          </span>
        ))}
        {cells.map((day) => {
          if (!day) return null;
          const inMonth = day.startsWith(month);
          const row = byDay.get(day);
          const future = day >= today;
          const tone = !row
            ? 'none'
            : row.status === 'closed'
              ? 'closed'
              : row.failedAt
                ? 'failed'
                : row.status === 'matched'
                  ? 'matched'
                  : row.checkedAt
                    ? 'open'
                    : 'none';
          const label = `${longDay(day)}: ${
            future
              ? day === today
                ? 'today, checked tonight'
                : 'not yet'
              : row
                ? dayState(row).label
                : 'not checked'
          }`;
          return (
            <button
              key={day}
              type="button"
              className="lv-rec-cal-day"
              data-tone={inMonth ? tone : 'outside'}
              aria-current={day === selected ? 'date' : undefined}
              aria-label={label}
              title={label}
              disabled={future}
              onClick={() => onPick(day)}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
      <p className="lv-rec-cal-key">
        <span data-tone="closed">closed</span>
        <span data-tone="open">open</span>
        <span data-tone="matched">matched</span>
        <span data-tone="failed">couldn’t check</span>
      </p>
      {p && (
        <p className="lv-setup-muted lv-rec-cal-prev">
          {monthName(p.month).split(' ')[0]}:{' '}
          {p.closed === p.daysInMonth
            ? `all ${p.daysInMonth} days closed`
            : `${p.closed} of ${p.daysInMonth} days closed${p.open ? ` · ${p.open} still open` : ''}`}
        </p>
      )}
      {load.error && !m && (
        <p className="lv-setup-error" role="alert">
          {load.error}
        </p>
      )}
    </section>
  );
}

function TotalsCard({
  title,
  paystack,
  ours,
  totals,
  noun,
  checked,
  loading,
}: {
  title: string;
  paystack?: number;
  ours?: number;
  totals?: { count: number; matched: number; open: number };
  noun: [string, string];
  checked: boolean;
  loading: boolean;
}) {
  const ready = checked && paystack !== undefined && ours !== undefined;
  const gap = ready ? paystack - ours : 0;
  return (
    <section className="lv-setup-card lv-rec-side">
      <header>
        <h3>{title}</h3>
        {ready &&
          totals &&
          (totals.open ? (
            <span className="lv-setup-pill" data-tone="amber">
              {totals.open} open
            </span>
          ) : (
            <span className="lv-setup-pill" data-tone="green">
              Matched
            </span>
          ))}
      </header>
      {ready ? (
        <>
          <dl>
            <div>
              <dt>Paystack</dt>
              <dd>{money(paystack)}</dd>
            </div>
            <div>
              <dt>Ledger</dt>
              <dd>{money(ours)}</dd>
            </div>
            <div>
              <dt>Difference</dt>
              <dd
                data-tone={
                  gap === 0 ? 'green' : totals && !totals.open ? 'muted' : 'red'
                }
              >
                {gap === 0 ? money(0) : signed(gap)}
              </dd>
            </div>
          </dl>
          {totals && (
            <small>
              {totals.count.toLocaleString('en-NG')}{' '}
              {totals.count === 1 ? noun[0] : noun[1]} ·{' '}
              {totals.open
                ? `${totals.matched.toLocaleString('en-NG')} matched`
                : totals.count
                  ? gap === 0
                    ? 'all matched'
                    : 'all matched · the difference is resolved below'
                  : 'nothing on this day'}
            </small>
          )}
        </>
      ) : (
        <p className="lv-setup-muted">
          {loading ? 'Loading…' : 'Not checked yet.'}
        </p>
      )}
    </section>
  );
}

function ExceptionRow({
  item: e,
  online,
  closed,
  checking,
  client,
  onAct,
  onCheckRefund,
}: {
  item: ReconciliationException;
  online: boolean;
  closed: boolean;
  checking: boolean;
  client: Client;
  onAct: (kind: 'explain' | 'credit' | 'correct' | 'refund' | 'sync') => void;
  onCheckRefund: () => void;
}) {
  const open = e.status === 'open';
  const label = open ? actionLabel(e) : null;
  const refundOpen =
    e.action === 'refund' && !!e.refund && e.refund.status !== 'failed';
  // Viewers who can't act see the problem and the Paystack link only.
  const showAction = open && !closed && !!label && (e.canAct || !!e.actionNote);
  const [fileError, setFileError] = useState('');
  const download = async () => {
    setFileError('');
    try {
      const blob = await client.attachment(e.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = e.attachment?.name ?? 'attachment';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setFileError('The file couldn’t be downloaded. Try again.');
    }
  };
  return (
    <li data-status={e.status}>
      <div className="lv-rec-item-what">
        <span
          className="lv-setup-pill"
          data-tone={open ? 'amber' : itemTones[e.status]}
        >
          {open
            ? reconciliationKindLabels[e.kind]
            : reconciliationExceptionStatusLabels[e.status]}
        </span>
        <b>{money(itemKobo(e))}</b>
        {!open && (
          <small className="lv-setup-muted">
            {reconciliationKindLabels[e.kind]}
          </small>
        )}
      </div>
      <div className="lv-rec-item-main">
        <p>{e.description}</p>
        <small>
          <code>{e.reference}</code>
          {e.buyer && <> · {e.buyer.name}</>} ·{' '}
          {reconciliationSourceLabels[e.source]}
          {e.cause && e.cause !== e.description && <> · {e.cause}</>}
        </small>
        {open ? (
          <p className="lv-rec-fix">
            <b>Suggested fix:</b> {e.suggestedFix}
          </p>
        ) : (
          <p className="lv-rec-fix" data-done="true">
            {e.note && <>“{e.note}” </>}
            {e.resolvedBy && <>· {e.resolvedBy}</>}
            {e.resolvedAt && <>, {when(e.resolvedAt)}</>}
          </p>
        )}
        {(e.ledgerEntry || e.ticket || e.attachment || e.originDay) && (
          <p className="lv-rec-links">
            {e.ledgerEntry && (
              <a
                href={`/?section=finance&tab=ledger&q=${encodeURIComponent(e.ledgerEntry.number)}`}
                onClick={(ev) => {
                  ev.preventDefault();
                  openStaffPage(
                    'finance',
                    `/?section=finance&tab=ledger&q=${encodeURIComponent(e.ledgerEntry?.number ?? '')}`,
                  );
                }}
              >
                Ledger entry {e.ledgerEntry.number}
              </a>
            )}
            {e.ticket && (
              <a
                href={'/?section=support&conversation=' + e.ticket.id}
                onClick={(ev) => {
                  ev.preventDefault();
                  openStaffPage(
                    'support',
                    '/?section=support&conversation=' + (e.ticket?.id ?? ''),
                  );
                }}
              >
                Ticket {e.ticket.number}
              </a>
            )}
            {e.attachment && (
              <button
                type="button"
                className="lv-setup-link"
                onClick={() => void download()}
              >
                <Paperclip size={14} aria-hidden="true" /> {e.attachment.name}
              </button>
            )}
            {e.originDay && <span>For {onLongDay(e.originDay)} (closed)</span>}
          </p>
        )}
        {e.refund && (
          <p className="lv-rec-refund" data-status={e.refund.status}>
            {reconciliationRefundStatusLabels[e.refund.status]} · asked by{' '}
            {e.refund.requestedBy}, {when(e.refund.requestedAt)}
          </p>
        )}
        {fileError && (
          <p className="lv-setup-error" role="alert">
            {fileError}
          </p>
        )}
      </div>
      <div className="lv-rec-item-actions">
        {showAction && (
          <Button
            disabled={!online || !e.canAct || (refundOpen && checking)}
            busy={refundOpen && checking}
            title={e.canAct ? undefined : (e.actionNote ?? undefined)}
            onClick={() =>
              refundOpen
                ? onCheckRefund()
                : onAct(
                    e.action === 'credit'
                      ? 'credit'
                      : e.action === 'correct'
                        ? 'correct'
                        : e.action === 'refund'
                          ? 'refund'
                          : 'sync',
                  )
            }
          >
            {label}
          </Button>
        )}
        {open && !closed && e.canExplain && (
          <Button
            variant="secondary"
            disabled={!online || (!!e.refund && e.refund.status !== 'failed')}
            onClick={() => onAct('explain')}
          >
            Explain and close
          </Button>
        )}
        {open && !e.canAct && e.actionNote && label && (
          <small className="lv-setup-muted">{e.actionNote}</small>
        )}
        <a
          className="lv-rec-paystack"
          href={e.paystackUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open in Paystack
          <ExternalLink size={14} aria-hidden="true" />
          <span className="lv-rec-sr"> (opens in a new tab)</span>
        </a>
      </div>
    </li>
  );
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error('unreadable'));
    reader.readAsDataURL(file);
  });
}
const FILE_TYPES = 'image/jpeg,image/png,image/webp,application/pdf';
const MAX_FILE = 5 * 1024 * 1024;

function ActionDialog({
  client,
  day,
  acting,
  onClose,
  onDone,
}: {
  client: Client;
  day: string;
  acting: Acting;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [text, setText] = useState('');
  const [ticket, setTicket] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState('');
  const change = useChange(onDone);
  const item = 'item' in acting ? acting.item : undefined;
  const needsNote =
    acting.kind === 'explain' ||
    acting.kind === 'reopen' ||
    acting.kind === 'correct' ||
    acting.kind === 'refund';
  const ready = !needsNote || text.trim().length >= 10;
  const fix = item?.fixKobo ?? null;
  const who = item?.buyer?.name ?? 'the buyer';
  const title =
    acting.kind === 'explain'
      ? 'Explain and close?'
      : acting.kind === 'credit'
        ? item?.source === 'topup'
          ? `Credit ${money(item.paystackKobo ?? 0)} to ${who}’s wallet?`
          : 'Apply this payment?'
        : acting.kind === 'correct'
          ? `Post a correction of ${fix === null ? '' : signed(fix)} to ${who}’s wallet?`
          : acting.kind === 'refund'
            ? `Refund ${money(item?.paystackKobo ?? 0)} to the sender?`
            : acting.kind === 'sync'
              ? 'Sync this payout from Paystack?'
              : acting.kind === 'close'
                ? `Close ${longDay(day)}?`
                : `Reopen ${longDay(day)}?`;
  const submit = () =>
    change.run(async (idempotencyKey) => {
      const note = text.trim();
      if (acting.kind === 'close')
        return client.close({ idempotencyKey, day, ...(note ? { note } : {}) });
      if (acting.kind === 'reopen')
        return client.reopen({ idempotencyKey, day, reason: note });
      if (!item) throw new Error('Nothing chosen.');
      if (acting.kind === 'credit')
        return client.apply({ idempotencyKey, id: item.id });
      if (acting.kind === 'correct')
        return client.correct({
          idempotencyKey,
          id: item.id,
          note,
          openTicket: ticket,
        });
      if (acting.kind === 'refund')
        return client.refund({ idempotencyKey, id: item.id, note });
      if (acting.kind === 'sync')
        return client.sync({ idempotencyKey, id: item.id });
      return client.explain({
        idempotencyKey,
        id: item.id,
        note,
        ...(file
          ? { attachment: { name: file.name, content: await readFile(file) } }
          : {}),
      });
    });
  const confirm =
    acting.kind === 'explain'
      ? 'Explain and close'
      : acting.kind === 'credit'
        ? item?.source === 'topup'
          ? `Credit ${money(item.paystackKobo ?? 0)}`
          : 'Apply payment'
        : acting.kind === 'correct'
          ? `Post ${fix === null ? 'correction' : signed(fix)}`
          : acting.kind === 'refund'
            ? 'Refund to sender'
            : acting.kind === 'sync'
              ? 'Sync payout status'
              : acting.kind === 'close'
                ? 'Close the day'
                : 'Reopen the day';
  return (
    <Dialog
      open
      title={title}
      onClose={change.busy ? () => undefined : onClose}
    >
      <form
        className="lv-setup-form"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          if (ready && !change.busy) void submit();
        }}
      >
        {item && (
          <p>
            <b>{reconciliationKindLabels[item.kind]}</b> ·{' '}
            {money(itemKobo(item))}
            {item.buyer && <> · {item.buyer.name}</>}
            <br />
            <small className="lv-fin-muted">
              {item.description} <code>{item.reference}</code>
            </small>
          </p>
        )}
        {acting.kind === 'credit' && (
          <p className="lv-rec-callout">
            GiddyDeal asks Paystack for this payment again and credits it the
            same way as Paystack’s own notice, using this reference, so it can
            never be credited twice, even if someone else presses it now.
          </p>
        )}
        {acting.kind === 'correct' && (
          <p className="lv-rec-callout">
            {fix !== null && fix < 0
              ? `${money(-fix)} is taken from ${who}’s available balance as a new ledger entry. If they’ve spent it, this stops and tells you.`
              : `${money(fix ?? 0)} is added to ${who}’s wallet as a new ledger entry.`}{' '}
            It’s posted once for this exception, and the original entries stay
            as they are.
          </p>
        )}
        {acting.kind === 'refund' && (
          <p className="lv-rec-callout">
            Paystack sends the money back to the bank account it came from. It
            stays open here until Paystack confirms the refund; it can’t be
            refunded twice.
          </p>
        )}
        {acting.kind === 'sync' && (
          <p className="lv-rec-callout">
            GiddyDeal asks Paystack for this transfer again. If it was paid, the
            payout is recorded; if it failed or was reversed, the money goes
            back to {who}’s wallet. Either way it happens once.
          </p>
        )}
        {acting.kind === 'close' && (
          <p>
            Everything on this day matches or is resolved. Once closed, nothing
            on this day can change unless an admin reopens it; a later fix is
            noted on the day.
          </p>
        )}
        {acting.kind !== 'credit' && acting.kind !== 'sync' && (
          <Textarea
            label={
              acting.kind === 'explain'
                ? 'What explains it?'
                : acting.kind === 'correct'
                  ? 'Why is this correction right?'
                  : acting.kind === 'refund'
                    ? 'Why is it refunded?'
                    : acting.kind === 'close'
                      ? 'Note (optional)'
                      : 'Why reopen it?'
            }
            hint={needsNote ? 'At least 10 characters.' : undefined}
            value={text}
            maxLength={500}
            rows={3}
            onChange={(ev) => setText(ev.target.value)}
          />
        )}
        {acting.kind === 'correct' && (
          <label className="lv-rec-check-row">
            <input
              type="checkbox"
              checked={ticket}
              onChange={(ev) => setTicket(ev.target.checked)}
            />
            Open a support ticket with {who} to find the cause
          </label>
        )}
        {acting.kind === 'explain' && (
          <div className="lv-rec-file">
            <label htmlFor="lv-rec-file">
              Attach a bank statement or screenshot (optional)
            </label>
            <input
              id="lv-rec-file"
              type="file"
              accept={FILE_TYPES}
              onChange={(ev) => {
                const picked = ev.target.files?.[0] ?? null;
                setFileProblem('');
                if (picked && picked.size > MAX_FILE) {
                  setFile(null);
                  setFileProblem('Choose a file under 5 MB.');
                  ev.target.value = '';
                  return;
                }
                setFile(picked);
              }}
            />
            <small className="lv-setup-muted">Photo or PDF, up to 5 MB.</small>
            {fileProblem && (
              <p className="lv-setup-error" role="alert">
                {fileProblem}
              </p>
            )}
          </div>
        )}
        {Object.keys(change.errors).length > 0 && (
          <p className="lv-setup-error" role="alert">
            {Object.values(change.errors).join(' ')}
          </p>
        )}
        <div className="lv-setup-actions lv-setup-actions--end">
          <Button variant="secondary" onClick={onClose} disabled={change.busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={acting.kind === 'credit' ? 'success' : 'primary'}
            busy={change.busy}
            disabled={!ready}
          >
            {confirm}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The Finance overview card: the last seven checked days. */
export function ReconciliationCard({
  apiUrl,
  accessToken,
  deviceId,
  onOpen,
}: Credentials & { onOpen: (day?: string) => void }) {
  const client = useMemo(
    () => createReconciliationClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const load = useBatchLoad<ReconciliationDaysPage>(
    () => client.days({ limit: 7 }),
    [client],
  );
  const d = load.data;
  return (
    <section
      className="lv-setup-card lv-fin-card"
      aria-labelledby="lv-fin-reconcile"
    >
      <div className="lv-fin-card-head">
        <header>
          <h3 id="lv-fin-reconcile">Reconciliation with Paystack</h3>
          <p className="lv-setup-muted">
            A day closes when every transaction matches the ledger
          </p>
        </header>
        <button
          type="button"
          className="lv-setup-link"
          onClick={() => onOpen()}
        >
          Open reconciliation
        </button>
      </div>
      {!d ? (
        <LoadState error={load.error} onRetry={load.reload} rows />
      ) : !d.items.length ? (
        <p className="lv-fin-empty">
          No days checked yet. The first check runs tonight at 1 am.
        </p>
      ) : (
        <ul className="lv-rec-mini">
          {d.items.map((r) => (
            <li key={r.day}>
              <button
                type="button"
                className="lv-rec-mini-row"
                onClick={() => onOpen(r.day)}
              >
                <span>{onLongDay(r.day)}</span>
                <DayPill day={r} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** For the overview KPI: what is still open, or undefined while loading. */
export function useUnreconciled(credentials: Credentials) {
  const { apiUrl, accessToken, deviceId } = credentials;
  const client = useMemo(
    () => createReconciliationClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  return useBatchLoad<ReconciliationDaysPage>(
    () => client.days({ limit: 1 }),
    [client],
  );
}
