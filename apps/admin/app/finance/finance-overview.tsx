'use client';
import { useMemo, useState } from 'react';
import {
  financeDeltaIsGood,
  financeMetrics,
  financePnlLines,
  financePeriodLabels,
  financePeriods,
  financeRange,
  formatMetricMoney,
  formatNaira,
  lagosMonth,
  metricChange,
  monthsBetween,
  shiftMonth,
  FINANCE_MAX_MONTHS,
  type FinanceMetric,
  type FinanceOverview as Overview,
  type FinancePeriod,
} from '@auction-ng/shared';
import { createFinanceClient } from '@auction-ng/api-client/finance';
import { createExpensesClient } from '@auction-ng/api-client/expenses';
import { Button } from '@auction-ng/ui/web/button';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Info,
  Plus,
} from '@auction-ng/ui/web/icons';
import {
  fieldErrors,
  LoadState,
  shortNaira,
  useBatchLoad,
} from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';
import { RecordExpenseDialog } from '../expenses/expense-dialogs';
import { monthLabel } from '../expenses/expense-ui';
import { FinanceRevenueChart } from '@auction-ng/ui/admin/finance-revenue-chart';
import { Approvals } from './finance-approvals';
import { ReconciliationCard, useUnreconciled } from './reconciliation';

const shortMonth = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric',
});
/** "October 2026", or "Jul 2026 – Sep 2026" for a longer range. */
export function rangeLabel(from: string, to: string) {
  return from === to
    ? monthLabel(from)
    : `${shortMonth.format(new Date(from + '-01'))} – ${shortMonth.format(new Date(to + '-01'))}`;
}
const percent = (value: number) =>
  new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(value) +
  '%';

function Change({
  metric,
  current,
  previous,
  against,
}: {
  metric: FinanceMetric;
  current: number;
  previous: number;
  against: string;
}) {
  const change = metricChange(current, previous);
  if (change === null)
    return <small className="lv-fin-muted">No figures for {against}</small>;
  const good = financeDeltaIsGood(metric, change);
  const Arrow = change >= 0 ? ArrowUp : ArrowDown;
  return (
    <small>
      <span className="lv-fin-change" data-good={good ? '' : undefined}>
        <Arrow size={14} aria-hidden="true" />
        {percent(Math.abs(change))}
        <span className="sr-only">{change >= 0 ? ' up' : ' down'}</span>
      </span>{' '}
      vs {against}
    </small>
  );
}

function Kpi({
  metric,
  value,
  children,
}: {
  metric: FinanceMetric;
  value: string;
  children: React.ReactNode;
}) {
  const m = financeMetrics[metric];
  return (
    <div className="lv-batch-kpi lv-fin-kpi">
      <span>
        {m.label}
        <span className="lv-fin-info" title={m.definition}>
          <Info size={14} aria-hidden="true" />
          <span className="sr-only">{m.definition}</span>
        </span>
      </span>
      <b>{value}</b>
      {children}
    </div>
  );
}

/**
 * Finance › Overview (Finance part 3, 2026-12-03): the P&L, where net revenue
 * comes from, customer wallets and expenses against budget. Figures come
 * from the ledger, invoices, batches and expenses through the analytics
 * refresh, never from the bid engine.
 */
export function FinanceOverview({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
}) {
  const client = useMemo(
    () => createFinanceClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const expenses = useMemo(
    () => createExpensesClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const now = lagosMonth();
  const [period, setPeriod] = useState<FinancePeriod>('this-month');
  const [custom, setCustom] = useState({ from: shiftMonth(now, -2), to: now });
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState('');
  const customError =
    custom.from > custom.to
      ? 'The start month must be before the end month.'
      : monthsBetween(custom.from, custom.to) > FINANCE_MAX_MONTHS
        ? `Choose ${FINANCE_MAX_MONTHS} months or fewer.`
        : custom.to > now
          ? 'Choose months up to this one.'
          : '';
  const range = period === 'custom' ? custom : financeRange(period, new Date());
  const unreconciled = useUnreconciled({ apiUrl, accessToken, deviceId });
  const openReconciliation = (day?: string) =>
    openStaffPage(
      'finance',
      '/?section=finance&tab=reconciliation' + (day ? '&day=' + day : ''),
    );
  const load = useBatchLoad<Overview>(
    () =>
      customError && period === 'custom'
        ? Promise.reject(new Error(customError))
        : client.overview(range),
    [client, range.from, range.to, customError, period],
  );
  const d =
    load.data?.from === range.from && load.data.to === range.to
      ? load.data
      : undefined;
  const against = d ? rangeLabel(d.previousFrom, d.previousTo) : '';
  return (
    <section className="lv-fin" aria-labelledby="lv-fin-title">
      <header className="lv-setup-head lv-exp-head">
        <div>
          <h2 id="lv-fin-title">Finance overview</h2>
          <p className="lv-setup-muted">
            {rangeLabel(range.from, range.to)}
            {d?.toDate ? ' to date' : ''}
            {d ? `, compared with ${against}` : ''} · figures from the ledger,
            invoices and expenses
            {d?.updatedAt ? (
              <>
                {' '}
                · updated{' '}
                <time dateTime={d.updatedAt}>
                  {new Intl.DateTimeFormat('en-GB', {
                    timeZone: 'Africa/Lagos',
                    hour: 'numeric',
                    minute: '2-digit',
                    hour12: true,
                  }).format(new Date(d.updatedAt))}
                </time>
              </>
            ) : null}
          </p>
        </div>
        <div className="lv-setup-head-actions lv-fin-actions">
          <div className="lv-fin-periods" role="group" aria-label="Period">
            {financePeriods.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={period === p}
                onClick={() => setPeriod(p)}
              >
                {financePeriodLabels[p]}
              </button>
            ))}
          </div>
          {d?.canRecordExpense && (
            <Button disabled={!online} onClick={() => setRecording(true)}>
              <Plus size={18} aria-hidden="true" /> Record expense
            </Button>
          )}
        </div>
      </header>
      {period === 'custom' && (
        <div className="lv-fin-custom">
          <label>
            From
            <input
              className="agn-input"
              type="month"
              value={custom.from}
              max={now}
              onChange={(e) =>
                e.target.value &&
                setCustom((c) => ({ ...c, from: e.target.value }))
              }
            />
          </label>
          <label>
            To
            <input
              className="agn-input"
              type="month"
              value={custom.to}
              max={now}
              onChange={(e) =>
                e.target.value &&
                setCustom((c) => ({ ...c, to: e.target.value }))
              }
            />
          </label>
          {customError && (
            <p className="lv-fin-error" role="alert">
              {customError}
            </p>
          )}
        </div>
      )}
      {notice && (
        <p className="lv-setup-inline-note" role="status">
          {notice}
        </p>
      )}
      {!online && (
        <p className="lv-setup-inline-note" role="status">
          You’re offline. These figures are from your last connection.
        </p>
      )}
      {!d ? (
        period === 'custom' && customError ? null : (
          <LoadState error={load.error} onRetry={load.reload} />
        )
      ) : d.status === 'preparing' ? (
        <div className="lv-setup-state" role="status">
          <p>
            Finance figures are being prepared for the first time. They appear
            here within five minutes.
          </p>
        </div>
      ) : (
        <OverviewBody
          d={d}
          against={against}
          onExport={() => client.pnlExport({ from: d.from, to: d.to })}
          onExpenses={() =>
            openStaffPage('finance', '/?section=finance&tab=expenses')
          }
          unreconciled={unreconciled.data?.open}
          reconciliation={
            <ReconciliationCard
              apiUrl={apiUrl}
              accessToken={accessToken}
              deviceId={deviceId}
              onOpen={openReconciliation}
            />
          }
          approvals={
            <Approvals
              apiUrl={apiUrl}
              accessToken={accessToken}
              deviceId={deviceId}
              online={online}
              onDecided={(message) => {
                setNotice(message);
                load.reload();
              }}
            />
          }
        />
      )}
      {recording && (
        <RecordExpenseDialog
          client={expenses}
          onClose={() => setRecording(false)}
          onAddBatch={() => openStaffPage('batches', '/batches/new')}
          onDone={(message) => {
            setRecording(false);
            setNotice(message);
            load.reload();
          }}
        />
      )}
    </section>
  );
}

function OverviewBody({
  d,
  against,
  onExpenses,
  approvals,
  reconciliation,
  unreconciled,
  onExport,
}: {
  d: Overview;
  against: string;
  onExpenses: () => void;
  onExport: () => Promise<{ filename: string; csv: string }>;
  approvals: React.ReactNode;
  reconciliation: React.ReactNode;
  /** Open reconciliation items; undefined while loading. */
  unreconciled?: { count: number; kobo: number };
}) {
  const c = d.current;
  const p = d.previous;
  const empty = !c.netSales && !c.expenses && !c.lotsSold;
  return (
    <>
      <div className="lv-batch-kpis lv-fin-kpis">
        <Kpi metric="netRevenue" value={shortNaira(c.netRevenue)}>
          <Change
            metric="netRevenue"
            current={c.netRevenue}
            previous={p.netRevenue}
            against={against}
          />
        </Kpi>
        <Kpi metric="grossProfit" value={shortNaira(c.grossProfit)}>
          <Change
            metric="grossProfit"
            current={c.grossProfit}
            previous={p.grossProfit}
            against={against}
          />
        </Kpi>
        <Kpi metric="operatingProfit" value={shortNaira(c.operatingProfit)}>
          <Change
            metric="operatingProfit"
            current={c.operatingProfit}
            previous={p.operatingProfit}
            against={against}
          />
        </Kpi>
        {d.budget && (
          <Kpi metric="expenses" value={shortNaira(c.expenses)}>
            <small>
              {d.budget.budgetKobo
                ? `${percent(Math.round((c.expenses / d.budget.budgetKobo) * 100))} of ${shortNaira(d.budget.budgetKobo)} budget`
                : 'No budget set'}
            </small>
          </Kpi>
        )}
        <Kpi metric="refunds" value={shortNaira(c.refunds)}>
          <Change
            metric="refunds"
            current={c.refunds}
            previous={p.refunds}
            against={against}
          />
        </Kpi>
        <div
          className="lv-batch-kpi lv-fin-kpi"
          data-muted={unreconciled ? undefined : ''}
        >
          <span>Unreconciled</span>
          <b>
            {unreconciled ? unreconciled.count.toLocaleString('en-NG') : '–'}
          </b>
          <small>
            {!unreconciled
              ? 'Loading'
              : unreconciled.count
                ? `${formatNaira(unreconciled.kobo)} in doubt`
                : 'Every checked day matches Paystack'}
          </small>
        </div>
      </div>
      {empty && (
        <p className="lv-setup-inline-note" role="status">
          No sales or expenses in {rangeLabel(d.from, d.to)} yet.
        </p>
      )}
      <div className="lv-fin-row">
        <section
          className="lv-setup-card lv-fin-card"
          aria-labelledby="lv-fin-revenue"
        >
          <header>
            <h3 id="lv-fin-revenue">Where net revenue comes from</h3>
            <p className="lv-setup-muted">
              By month, {rangeLabel(d.chart[0]?.month ?? d.to, d.to)} · before
              refunds, excluding VAT
            </p>
          </header>
          <FinanceRevenueChart rows={d.chart} />
        </section>
        <Wallets d={d} />
      </div>
      <div className="lv-fin-row lv-fin-row--even">
        <Pnl d={d} against={against} onExport={onExport} />
        {approvals}
      </div>
      <div className="lv-fin-row lv-fin-row--even">
        {d.budget && (
          <Budget
            budget={d.budget}
            label={rangeLabel(d.from, d.to)}
            onAll={onExpenses}
          />
        )}
        {reconciliation}
      </div>
    </>
  );
}

function Wallets({ d }: { d: Overview }) {
  const w = d.wallets;
  const float = w.available + w.held;
  const share = float > 0 ? Math.round((w.available / float) * 100) : 100;
  const rows: [string, number][] = [
    [`Top-ups in ${rangeLabel(d.from, d.to)}`, w.topups],
    ['Spent from wallets', w.paidItems],
    ['Withdrawn to banks', w.withdrawn],
    ['Refunded to wallets', w.walletRefunds],
  ];
  return (
    <section
      className="lv-setup-card lv-fin-card"
      aria-labelledby="lv-fin-wallets"
    >
      <header>
        <h3 id="lv-fin-wallets">Customer wallets</h3>
        <p className="lv-setup-muted">
          Money we hold for buyers · a liability, not revenue
        </p>
      </header>
      <div className="lv-fin-float">
        <span>Wallet float now</span>
        <b>{shortNaira(float)}</b>
        <span className="lv-fin-split" aria-hidden="true">
          <span style={{ width: share + '%' }} />
        </span>
        <span className="lv-fin-split-key">
          <span>
            <i /> Available {shortNaira(w.available)}
          </span>
          <span>
            <i data-held="" /> Held for bids {shortNaira(w.held)}
          </span>
        </span>
      </div>
      <dl className="lv-fin-list">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{shortNaira(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const lines = financePnlLines;
const costs = new Set(['refunds', 'stockCost', 'expenses']);

function Pnl({
  d,
  against,
  onExport,
}: {
  d: Overview;
  against: string;
  onExport: () => Promise<{ filename: string; csv: string }>;
}) {
  const [exporting, setExporting] = useState(false);
  const [problem, setProblem] = useState('');
  async function exportCsv() {
    setExporting(true);
    setProblem('');
    try {
      const file = await onExport();
      const url = URL.createObjectURL(
        new Blob([file.csv], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setProblem(
        Object.values(fieldErrors(failure))[0] ??
          'The export didn’t finish. Check your connection and try again.',
      );
    } finally {
      setExporting(false);
    }
  }
  const show = (v: number, minus?: boolean) =>
    minus && v ? `(${shortNaira(v)})` : shortNaira(v);
  return (
    <section
      className="lv-setup-card lv-fin-card lv-fin-pnl"
      aria-labelledby="lv-fin-pnl"
    >
      <header>
        <div>
          <h3 id="lv-fin-pnl">Profit and loss</h3>
          <p className="lv-setup-muted">
            Simple view for management · full accounts with your accountant
          </p>
        </div>
        <Button
          variant="secondary"
          busy={exporting}
          onClick={() => void exportCsv()}
        >
          <Download size={18} aria-hidden="true" /> Export P&amp;L (CSV)
        </Button>
      </header>
      {problem && (
        <p className="lv-setup-error" role="alert">
          {problem}
        </p>
      )}
      <div className="lv-fin-table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Line</th>
              <th scope="col">{rangeLabel(d.from, d.to)}</th>
              <th scope="col">{against}</th>
              <th scope="col">Change</th>
              <th scope="col">% of net sales</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const now = d.current[line.key];
              const before = d.previous[line.key];
              const change = metricChange(now, before);
              const good =
                change === null
                  ? null
                  : costs.has(line.key)
                    ? change <= 0
                    : change >= 0;
              return (
                <tr
                  key={line.key}
                  data-total={line.total ? '' : undefined}
                  data-sub={line.sub ? '' : undefined}
                >
                  <th scope="row">{line.label}</th>
                  <td>{show(now, line.minus)}</td>
                  <td>{show(before, line.minus)}</td>
                  <td>
                    {change === null ? (
                      '–'
                    ) : (
                      <span
                        className="lv-fin-change"
                        data-good={good ? '' : undefined}
                      >
                        {change >= 0 ? '▲' : '▼'} {percent(Math.abs(change))}
                      </span>
                    )}
                  </td>
                  <td>
                    {d.current.netSales > 0
                      ? percent(
                          Math.round((now / d.current.netSales) * 1000) / 10,
                        )
                      : '–'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {d.current.lotsWithoutCost > 0 && (
        <p className="lv-fin-note">
          {d.current.lotsWithoutCost.toLocaleString('en-NG')} of{' '}
          {d.current.lotsSold.toLocaleString('en-NG')} sold{' '}
          {d.current.lotsSold === 1 ? 'lot has' : 'lots have'} no recorded batch
          cost, so gross profit may be overstated.
        </p>
      )}
      <p className="lv-fin-note">
        Net revenue (fees we keep, less fee refunds):{' '}
        <b>{formatMetricMoney(d.current.netRevenue)}</b>
      </p>
    </section>
  );
}

function Budget({
  budget,
  label,
  onAll,
}: {
  budget: NonNullable<Overview['budget']>;
  label: string;
  onAll: () => void;
}) {
  return (
    <section
      className="lv-setup-card lv-fin-card"
      aria-labelledby="lv-fin-budget"
    >
      <header className="lv-fin-card-head">
        <div>
          <h3 id="lv-fin-budget">Expenses against budget</h3>
          <p className="lv-setup-muted">
            {label} · {shortNaira(budget.spentKobo)} spent
            {budget.budgetKobo !== null
              ? ` of ${shortNaira(budget.budgetKobo)} budget`
              : ''}
          </p>
        </div>
        <button type="button" className="lv-setup-link" onClick={onAll}>
          All expenses
        </button>
      </header>
      {!budget.categories.length ? (
        <p className="lv-setup-muted lv-fin-empty">
          No expenses or budgets for {label}.
        </p>
      ) : (
        <ul className="lv-fin-budget">
          {budget.categories.map((c) => {
            const over =
              c.budgetKobo !== null && c.spentKobo > c.budgetKobo
                ? c.spentKobo - c.budgetKobo
                : 0;
            const width = c.budgetKobo
              ? Math.min(100, Math.round((c.spentKobo / c.budgetKobo) * 100))
              : 0;
            return (
              <li
                key={c.id}
                className="lv-exp-bar"
                data-over={over ? '' : undefined}
              >
                <span className="lv-fin-budget-line">
                  <span>{c.name}</span>
                  <span>
                    <b>{shortNaira(c.spentKobo)}</b>
                    {c.budgetKobo !== null
                      ? ` of ${shortNaira(c.budgetKobo)}`
                      : ' · no budget set'}
                  </span>
                </span>
                <span className="lv-exp-bar-track" aria-hidden="true">
                  <span style={{ width: width + '%' }} />
                </span>
                {over > 0 && <small>Over by {shortNaira(over)}</small>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
