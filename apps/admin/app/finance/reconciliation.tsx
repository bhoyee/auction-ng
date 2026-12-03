'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatNaira,
  lagosDay,
  reconciliationExceptionStatusLabels,
  reconciliationKindLabels,
  reconciliationSourceLabels,
  RECONCILIATION_MAX_DAYS_BACK,
  shiftLagosDay,
  type ReconciliationDayDetail,
  type ReconciliationDaySummary,
  type ReconciliationDaysPage,
  type ReconciliationException,
  type ReconciliationExceptionStatus,
} from '@auction-ng/shared';
import { createReconciliationClient } from '@auction-ng/api-client/reconciliation';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { ArrowLeft, RotateCcw } from '@auction-ng/ui/web/icons';
import { LoadState, Pager, useBatchLoad, useCursor } from '../batches/batch-ui';
import { onLongDay, useChange, when } from '../expenses/expense-ui';

// Finance › Reconciliation (Finance part 4, owner 2026-12-03). Each Lagos
// day is matched against Paystack; staff apply a payment that never reached
// us, explain anything else, and close the day when nothing is left open.

type Client = ReturnType<typeof createReconciliationClient>;
type Credentials = { apiUrl: string; accessToken: string; deviceId: string };

const money = (kobo: number) => formatNaira(kobo);
const weekday = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
/** "Wed 2 Dec 2026". */
export const dayLabel = (day: string) => weekday.format(new Date(day));

/** One day's state in words, with a colour that is never the only signal. */
export function dayState(
  d: Pick<ReconciliationDaySummary, 'status' | 'openExceptions' | 'openKobo'>,
) {
  if (d.status === 'closed') return { tone: 'grey', label: 'Closed' };
  if (d.status === 'matched') return { tone: 'green', label: 'Matched' };
  return {
    tone: 'red',
    label: `${d.openExceptions} not matched · ${money(d.openKobo)}`,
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
  open: 'red',
  explained: 'amber',
  credited: 'green',
  cleared: 'grey',
};
function ItemPill({ status }: { status: ReconciliationExceptionStatus }) {
  return (
    <span className="lv-setup-pill" data-tone={itemTones[status]}>
      <span aria-hidden="true">●</span>{' '}
      {reconciliationExceptionStatusLabels[status]}
    </span>
  );
}

const readDay = () => {
  const v = new URL(window.location.href).searchParams.get('day');
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
};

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
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState('');
  useEffect(() => setSelected(readDay()), []);
  const select = useCallback((day?: string) => {
    const url = new URL(window.location.href);
    if (day) url.searchParams.set('day', day);
    else url.searchParams.delete('day');
    history.replaceState(null, '', url);
    setNotice('');
    setSelected(day);
  }, []);
  return selected ? (
    <DayView
      client={client}
      day={selected}
      online={online}
      onBack={() => select(undefined)}
    />
  ) : (
    <DaysList
      client={client}
      online={online}
      notice={notice}
      onNotice={setNotice}
      onOpen={select}
    />
  );
}

function DaysList({
  client,
  online,
  notice,
  onNotice,
  onOpen,
}: {
  client: Client;
  online: boolean;
  notice: string;
  onNotice: (message: string) => void;
  onOpen: (day: string) => void;
}) {
  const pager = useCursor();
  const page = useBatchLoad<ReconciliationDaysPage>(
    () => client.days({ cursor: pager.cursor }),
    [client, pager.cursor],
  );
  const today = lagosDay();
  const [day, setDay] = useState(shiftLagosDay(today, -1));
  const change = useChange((message) => {
    onNotice(message);
    page.reload();
  });
  const d = page.data;
  return (
    <section className="lv-rec" aria-labelledby="lv-rec-title">
      <header className="lv-setup-head lv-rec-head">
        <div>
          <h2 id="lv-rec-title">Reconciliation with Paystack</h2>
          <p className="lv-setup-muted">
            Every Lagos day is matched against Paystack each night. A day closes
            when nothing is left open.
          </p>
        </div>
        {d?.canManage && (
          <form
            className="lv-rec-check"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void change.run(async (idempotencyKey) => {
                const result = await client.check({ idempotencyKey, day });
                onOpen(day);
                return result;
              });
            }}
          >
            <Input
              label="Check a day"
              type="date"
              value={day}
              min={shiftLagosDay(today, -RECONCILIATION_MAX_DAYS_BACK)}
              max={today}
              onChange={(e) => setDay(e.target.value)}
            />
            <Button
              type="submit"
              variant="secondary"
              busy={change.busy}
              disabled={!online || !day}
            >
              <RotateCcw size={18} aria-hidden="true" /> Check
            </Button>
          </form>
        )}
      </header>
      {change.errors.form && (
        <p className="lv-setup-error" role="alert">
          {change.errors.form}
        </p>
      )}
      {notice && (
        <p className="lv-setup-inline-note" role="status">
          {notice}
        </p>
      )}
      <div className="lv-batch-kpis lv-rec-kpis">
        <div className="lv-batch-kpi">
          <span>Not matched yet</span>
          <b>{d ? d.open.count.toLocaleString('en-NG') : '–'}</b>
          <small>
            {!d
              ? 'Loading'
              : d.open.count
                ? 'Across days that aren’t closed'
                : 'Everything checked matches'}
          </small>
        </div>
        <div className="lv-batch-kpi">
          <span>Amount in doubt</span>
          <b>{d ? money(d.open.kobo) : '–'}</b>
          <small>Paystack and our records disagree by this much</small>
        </div>
      </div>
      <section className="lv-setup-card lv-setup-card--flush">
        {(!online || (page.error && d)) && (
          <p className="lv-setup-inline-note" role="status">
            {online
              ? 'Couldn’t refresh. Showing the last list.'
              : 'You’re offline. Showing the last list.'}
          </p>
        )}
        {!d ? (
          <LoadState error={page.error} onRetry={page.reload} rows />
        ) : !d.items.length ? (
          <div className="lv-setup-state">
            <p>
              No days checked yet. The first check runs tonight at 1 am
              {d.canManage ? ', or check a day now.' : '.'}
            </p>
          </div>
        ) : (
          <div className="lv-setup-scroll">
            <table className="lv-setup-table lv-rec-table">
              <thead>
                <tr>
                  <th scope="col">Day</th>
                  <th scope="col" className="lv-setup-right">
                    Paystack in
                  </th>
                  <th scope="col" className="lv-setup-right">
                    Recorded in
                  </th>
                  <th scope="col" className="lv-setup-right">
                    Paystack out
                  </th>
                  <th scope="col" className="lv-setup-right">
                    Recorded out
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((r) => (
                  <tr key={r.day} onClick={() => onOpen(r.day)}>
                    <td className="lv-batch-nowrap">
                      <button
                        type="button"
                        className="lv-batch-code"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(r.day);
                        }}
                      >
                        {dayLabel(r.day)}
                      </button>
                    </td>
                    <td className="lv-setup-right lv-rec-num">
                      {money(r.paystackInKobo)}
                      <small>
                        {r.paystackInCount}{' '}
                        {r.paystackInCount === 1 ? 'payment' : 'payments'}
                      </small>
                    </td>
                    <td className="lv-setup-right lv-rec-num">
                      {money(r.oursInKobo)}
                    </td>
                    <td className="lv-setup-right lv-rec-num">
                      {money(r.paystackOutKobo)}
                      <small>
                        {r.paystackOutCount}{' '}
                        {r.paystackOutCount === 1 ? 'transfer' : 'transfers'}
                      </small>
                    </td>
                    <td className="lv-setup-right lv-rec-num">
                      {money(r.oursOutKobo)}
                    </td>
                    <td>
                      <DayPill day={r} />
                      {r.status === 'closed' && r.closedBy && (
                        <small>by {r.closedBy}</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          label="Reconciliation pages"
          page={pager.page}
          next={!!d?.nextCursor}
          onPrevious={pager.previous}
          onNext={() => pager.next(d?.nextCursor)}
        />
      </section>
    </section>
  );
}

type Acting =
  | { kind: 'explain' | 'apply'; item: ReconciliationException }
  | { kind: 'close' | 'reopen' };

function DayView({
  client,
  day,
  online,
  onBack,
}: {
  client: Client;
  day: string;
  online: boolean;
  onBack: () => void;
}) {
  const pager = useCursor();
  const load = useBatchLoad<ReconciliationDayDetail>(
    () => client.day(day, { cursor: pager.cursor }),
    [client, day, pager.cursor],
  );
  const [acting, setActing] = useState<Acting>();
  const [notice, setNotice] = useState('');
  const check = useChange((message) => {
    setNotice(message);
    load.reload();
  });
  const d = load.data;
  const s = d?.summary;
  const closed = s?.status === 'closed';
  const done = (message: string) => {
    setActing(undefined);
    setNotice(message);
    load.reload();
  };
  return (
    <section className="lv-rec" aria-labelledby="lv-rec-day">
      <button
        type="button"
        className="lv-setup-link lv-rec-back"
        onClick={onBack}
      >
        <ArrowLeft size={16} aria-hidden="true" /> All days
      </button>
      <header className="lv-setup-head lv-rec-head">
        <div>
          <h2 id="lv-rec-day">{dayLabel(day)}</h2>
          <p className="lv-setup-muted">
            {!d
              ? 'Loading'
              : !s?.checkedAt
                ? 'Not checked against Paystack yet.'
                : `Checked ${when(s.checkedAt)}`}
            {s && <> · </>}
            {s && <DayPill day={s} />}
          </p>
        </div>
        {d?.canManage && (
          <div className="lv-setup-head-actions">
            {!closed && (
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
                <RotateCcw size={18} aria-hidden="true" /> Check again
              </Button>
            )}
            {!closed && s?.checkedAt && d.dayOver && (
              <Button
                disabled={!online || s.openExceptions > 0}
                title={
                  s.openExceptions
                    ? 'Apply or explain every open item first.'
                    : undefined
                }
                onClick={() => setActing({ kind: 'close' })}
              >
                Close day
              </Button>
            )}
            {closed && d.canReopen && (
              <Button
                variant="secondary"
                disabled={!online}
                onClick={() => setActing({ kind: 'reopen' })}
              >
                Reopen day
              </Button>
            )}
          </div>
        )}
      </header>
      {check.errors.form && (
        <p className="lv-setup-error" role="alert">
          {check.errors.form}
        </p>
      )}
      {notice && (
        <p className="lv-setup-inline-note" role="status">
          {notice}
        </p>
      )}
      {!online && (
        <p className="lv-setup-inline-note" role="status">
          You’re offline. Showing the last check.
        </p>
      )}
      {!d ? (
        <LoadState error={load.error} onRetry={load.reload} />
      ) : (
        <>
          {s && (
            <div className="lv-rec-sides">
              <Side
                title="Money in"
                paystack={s.paystackInKobo}
                ours={s.oursInKobo}
                count={`${s.paystackInCount} ${s.paystackInCount === 1 ? 'payment' : 'payments'} at Paystack`}
              />
              <Side
                title="Money out"
                paystack={s.paystackOutKobo}
                ours={s.oursOutKobo}
                count={`${s.paystackOutCount} ${s.paystackOutCount === 1 ? 'transfer' : 'transfers'} at Paystack`}
              />
            </div>
          )}
          {closed && s?.closedAt && (
            <p className="lv-rec-callout">
              Closed by {s.closedBy} · {when(s.closedAt)}
              {s.closeNote && <> · “{s.closeNote}”</>}
            </p>
          )}
          <section className="lv-setup-card lv-setup-card--flush">
            <header className="lv-rec-items-head">
              <h3>What didn’t match</h3>
            </header>
            {!d.exceptions.length ? (
              <div className="lv-setup-state">
                <p>
                  {s?.checkedAt
                    ? 'Nothing. Every Paystack payment and transfer on this day matches our records.'
                    : 'Check this day to compare it with Paystack.'}
                </p>
              </div>
            ) : (
              <ul className="lv-rec-items">
                {d.exceptions.map((e) => (
                  <li key={e.id} data-status={e.status}>
                    <div className="lv-rec-item-main">
                      <div className="lv-rec-item-tags">
                        <span className="lv-fin-kind">
                          {reconciliationKindLabels[e.kind]}
                        </span>
                        <ItemPill status={e.status} />
                      </div>
                      <b>{e.reason}</b>
                      <small>
                        {reconciliationSourceLabels[e.source]}
                        {e.buyer && <> · {e.buyer.name}</>} ·{' '}
                        <code>{e.reference}</code>
                      </small>
                      {e.note && (
                        <small>
                          “{e.note}”{e.resolvedBy && <> · {e.resolvedBy}</>}
                          {e.resolvedAt && <>, {when(e.resolvedAt)}</>}
                        </small>
                      )}
                    </div>
                    <dl className="lv-rec-amounts">
                      <div>
                        <dt>Paystack</dt>
                        <dd>
                          {e.paystackKobo === null
                            ? '—'
                            : money(e.paystackKobo)}
                        </dd>
                      </div>
                      <div>
                        <dt>Here</dt>
                        <dd>{e.oursKobo === null ? '—' : money(e.oursKobo)}</dd>
                      </div>
                    </dl>
                    {d.canManage && e.status === 'open' && !closed && (
                      <div className="lv-rec-item-actions">
                        {e.canApply && (
                          <Button
                            variant="success"
                            disabled={!online}
                            onClick={() =>
                              setActing({ kind: 'apply', item: e })
                            }
                          >
                            {e.source === 'topup'
                              ? 'Credit wallet now'
                              : 'Apply payment now'}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          disabled={!online}
                          onClick={() =>
                            setActing({ kind: 'explain', item: e })
                          }
                        >
                          Mark as explained
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Pager
              label="Item pages"
              page={pager.page}
              next={!!d.nextCursor}
              onPrevious={pager.previous}
              onNext={() => pager.next(d.nextCursor)}
            />
          </section>
        </>
      )}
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

function Side({
  title,
  paystack,
  ours,
  count,
}: {
  title: string;
  paystack: number;
  ours: number;
  count: string;
}) {
  const same = paystack === ours;
  return (
    <div className="lv-setup-card lv-rec-side">
      <h3>{title}</h3>
      <dl>
        <div>
          <dt>Paystack</dt>
          <dd>{money(paystack)}</dd>
        </div>
        <div>
          <dt>Recorded here</dt>
          <dd>{money(ours)}</dd>
        </div>
      </dl>
      <small>
        {count}
        {same
          ? ' · totals agree'
          : ' · totals can differ when a payment landed near midnight'}
      </small>
    </div>
  );
}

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
  const change = useChange(onDone);
  const item = 'item' in acting ? acting.item : undefined;
  const min = acting.kind === 'explain' || acting.kind === 'reopen' ? 10 : 0;
  const ready = text.trim().length >= min;
  const title =
    acting.kind === 'explain'
      ? 'Mark as explained?'
      : acting.kind === 'apply'
        ? item?.source === 'topup'
          ? 'Credit this payment to the buyer’s wallet?'
          : 'Apply this payment?'
        : acting.kind === 'close'
          ? `Close ${dayLabel(day)}?`
          : `Reopen ${dayLabel(day)}?`;
  const submit = () =>
    change.run((idempotencyKey) =>
      acting.kind === 'explain' && item
        ? client.explain({ idempotencyKey, id: item.id, note: text.trim() })
        : acting.kind === 'apply' && item
          ? client.apply({ idempotencyKey, id: item.id })
          : acting.kind === 'close'
            ? client.close({
                idempotencyKey,
                day,
                ...(text.trim() ? { note: text.trim() } : {}),
              })
            : client.reopen({ idempotencyKey, day, reason: text.trim() }),
    );
  return (
    <Dialog
      open
      title={title}
      onClose={change.busy ? () => undefined : onClose}
    >
      <form
        className="lv-setup-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !change.busy) void submit();
        }}
      >
        {item && (
          <p>
            <b>{reconciliationSourceLabels[item.source]}</b>
            {item.buyer && <> · {item.buyer.name}</>}
            {item.paystackKobo !== null && <> · {money(item.paystackKobo)}</>}
            <br />
            <small className="lv-fin-muted">{item.reason}</small>
          </p>
        )}
        {acting.kind === 'apply' && (
          <p className="lv-rec-callout">
            GiddyDeal asks Paystack for this payment again and applies it the
            same way as Paystack’s own notice, less any fee the buyer agreed to
            when paying. It can only ever be applied once, even if someone else
            presses it at the same time.
          </p>
        )}
        {acting.kind === 'close' && (
          <p>
            Everything on this day matches or is explained. Once closed, nothing
            on this day can change unless an admin reopens it.
          </p>
        )}
        {acting.kind !== 'apply' && (
          <Textarea
            label={
              acting.kind === 'explain'
                ? 'What explains it?'
                : acting.kind === 'close'
                  ? 'Note (optional)'
                  : 'Why reopen it?'
            }
            hint={min ? `At least ${min} characters.` : undefined}
            value={text}
            maxLength={500}
            rows={3}
            onChange={(e) => setText(e.target.value)}
          />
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
            variant={acting.kind === 'apply' ? 'success' : 'primary'}
            busy={change.busy}
            disabled={!ready}
          >
            {acting.kind === 'explain'
              ? 'Mark as explained'
              : acting.kind === 'apply'
                ? item?.source === 'topup'
                  ? 'Credit wallet'
                  : 'Apply payment'
                : acting.kind === 'close'
                  ? 'Close day'
                  : 'Reopen day'}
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
