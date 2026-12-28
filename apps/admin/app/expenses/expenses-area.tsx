'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  expensePaidFromLabels,
  expenseStatuses,
  expenseStatusLabels,
  lagosToday,
  type ExpenseBudgetSummary,
  type ExpenseStatus,
} from '@auction-ng/shared';
import { createExpensesClient } from '@auction-ng/api-client/expenses';
import { Button } from '@auction-ng/ui/web/button';
import {
  Clock,
  Plus,
  Search,
  TriangleAlert,
  Wallet,
} from '@auction-ng/ui/web/icons';
import {
  LoadState,
  TintedKpi,
  Pager,
  shortNaira,
  useBatchLoad,
  useCursor,
} from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';
import { BudgetsPanel, RulesPanel } from './expense-budgets';
import { ExpenseSheet, RecordExpenseDialog } from './expense-dialogs';
import {
  ExpenseStatusPill,
  money,
  monthLabel,
  onDay,
  recentMonths,
} from './expense-ui';

type View = 'list' | 'budgets' | 'rules';
const views: [View, string][] = [
  ['list', 'All expenses'],
  ['budgets', 'Budgets'],
  ['rules', 'Rules'],
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const readSelected = () => {
  const id = new URLSearchParams(window.location.search).get('expense') ?? '';
  return uuid.test(id) ? id : undefined;
};

/**
 * Finance › Expenses (Finance part 2, 2026-12-02): company running costs,
 * monthly budgets and the approval rule. Kept apart from buyers' wallets.
 */
export function ExpensesArea({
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
    () => createExpensesClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const thisMonth = lagosToday().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [view, setView] = useState<View>('list');
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [categoryId, setCategory] = useState('');
  const [status, setStatus] = useState<ExpenseStatus | ''>('');
  const [recording, setRecording] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState('');
  const pager = useCursor();
  useEffect(() => setSelected(readSelected()), []);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const select = useCallback((id?: string) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('expense', id);
    else url.searchParams.delete('expense');
    history.replaceState(null, '', url);
    setSelected(id);
  }, []);
  // A search looks at every month.
  const filters = {
    month: search ? undefined : month,
    categoryId: categoryId || undefined,
    status: status || undefined,
    search: search || undefined,
  };
  const key = JSON.stringify(filters);
  const { reset } = pager;
  useEffect(() => reset(), [key, reset]);
  const page = useBatchLoad(
    () => client.list({ ...filters, cursor: pager.cursor }),
    [client, key, pager.cursor],
  );
  const budgets = useBatchLoad<ExpenseBudgetSummary>(
    () => client.budgets(month),
    [client, month],
  );
  const data = page.data;
  const rows = data?.items ?? [];
  const b = budgets.data?.month === month ? budgets.data : undefined;
  const over = b?.categories.filter(
    (c) => c.budgetKobo !== null && c.spentKobo > c.budgetKobo,
  );
  const done = (message: string) => {
    setNotice(message);
    page.reload();
    budgets.reload();
  };
  const filtered = search || categoryId || status;
  return (
    <section className="lv-exp" aria-labelledby="lv-exp-title">
      <header className="lv-setup-head lv-exp-head">
        <div>
          <p className="lv-setup-eyebrow">Finance</p>
          <h1 id="lv-exp-title">Expenses</h1>
          <p className="lv-setup-muted">
            Running costs only. Stock bought to sell goes in Inventory batches.
          </p>
        </div>
        <div className="lv-setup-head-actions">
          <select
            className="agn-input"
            aria-label="Month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          >
            {recentMonths(thisMonth).map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
          {data?.canRecord && (
            <Button disabled={!online} onClick={() => setRecording(true)}>
              <Plus size={18} aria-hidden="true" /> Record expense
            </Button>
          )}
        </div>
      </header>
      {notice && (
        <p className="lv-setup-inline-note" role="status">
          {notice}
        </p>
      )}
      <div className="lv-batch-kpis lv-batch-kpis--tinted lv-exp-kpis">
        <TintedKpi
          tone="indigo"
          icon={Wallet}
          label={`Spent in ${monthLabel(month)}`}
          value={b ? shortNaira(b.spentKobo) : '–'}
          valueTitle={b ? money(b.spentKobo) : undefined}
          note={
            !b
              ? 'Loading'
              : b.budgetKobo
                ? `of ${shortNaira(b.budgetKobo)} budget`
                : 'No budgets set for this month'
          }
        />
        <TintedKpi
          tone="amber"
          icon={Clock}
          label="Waiting for approval"
          value={data ? data.pendingCount.toLocaleString('en-NG') : '–'}
          note={
            data?.pendingCount ? (
              <button
                type="button"
                className="lv-setup-link"
                onClick={() => {
                  setView('list');
                  setStatus('pending');
                }}
              >
                Show them
              </button>
            ) : (
              'Nothing waiting'
            )
          }
        />
        <TintedKpi
          // Green while every category is within budget.
          tone={over?.length ? 'red' : 'win'}
          icon={TriangleAlert}
          label="Over budget"
          value={over ? over.length.toLocaleString('en-NG') : '–'}
          note={
            !over
              ? 'Loading'
              : over.length
                ? over
                    .slice(0, 2)
                    .map((c) => c.name)
                    .join(', ') + (over.length > 2 ? ' and more' : '')
                : 'Every category within budget'
          }
        />
      </div>
      <div className="lv-staff-tabs" role="tablist" aria-label="Expenses views">
        {views.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'budgets' && (
        <BudgetsPanel
          client={client}
          month={month}
          budgets={budgets}
          online={online}
          onDone={done}
        />
      )}
      {view === 'rules' && (
        <RulesPanel client={client} online={online} onDone={done} />
      )}
      {view === 'list' && (
        <section className="lv-setup-card lv-setup-card--flush">
          <div className="lv-setup-table-tools lv-batch-filters">
            <label className="lv-setup-search">
              <Search size={18} aria-hidden="true" />
              <span className="sr-only">Search expenses</span>
              <input
                type="search"
                placeholder="Vendor or what it was for"
                value={text}
                maxLength={100}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <select
              className="agn-input"
              aria-label="Category"
              value={categoryId}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {(b?.categories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              className="agn-input"
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ExpenseStatus | '')}
            >
              <option value="">Any status</option>
              {expenseStatuses.map((s) => (
                <option key={s} value={s}>
                  {expenseStatusLabels[s]}
                </option>
              ))}
            </select>
          </div>
          {(!online || (page.error && data)) && (
            <p className="lv-setup-inline-note" role="status">
              {online
                ? 'Couldn’t refresh. Showing the last list.'
                : 'You’re offline. Showing the last list.'}
            </p>
          )}
          {!data ? (
            <LoadState error={page.error} onRetry={page.reload} rows />
          ) : !rows.length ? (
            <div className="lv-setup-state">
              {filtered ? (
                <p>
                  No expenses match.{' '}
                  <button
                    type="button"
                    className="lv-setup-link"
                    onClick={() => {
                      setText('');
                      setSearch('');
                      setCategory('');
                      setStatus('');
                    }}
                  >
                    Clear filters
                  </button>
                </p>
              ) : (
                <p>No expenses recorded in {monthLabel(month)}.</p>
              )}
            </div>
          ) : (
            <div className="lv-setup-scroll">
              <table className="lv-setup-table lv-exp-table">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Category</th>
                    <th scope="col">What it was for</th>
                    <th scope="col" className="lv-setup-right">
                      Amount
                    </th>
                    <th scope="col">Paid from</th>
                    <th scope="col">Receipt</th>
                    <th scope="col">Status</th>
                    <th scope="col">Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      data-active={r.id === selected ? '' : undefined}
                      onClick={() => select(r.id)}
                    >
                      <td className="lv-batch-nowrap">
                        <button
                          type="button"
                          className="lv-batch-code"
                          onClick={(e) => {
                            e.stopPropagation();
                            select(r.id);
                          }}
                        >
                          {onDay(r.expenseDate)}
                        </button>
                      </td>
                      <td>
                        {r.categoryName}
                        {r.locationName && <small>{r.locationName}</small>}
                      </td>
                      <td>
                        {r.vendor}
                        <small>{r.description}</small>
                      </td>
                      <td className="lv-setup-right">
                        <b>{money(r.amountKobo)}</b>
                      </td>
                      <td>{expensePaidFromLabels[r.paidFrom]}</td>
                      <td>{r.hasReceipt ? 'Attached' : '—'}</td>
                      <td>
                        <ExpenseStatusPill status={r.status} />
                      </td>
                      <td>{r.recordedByMe ? 'You' : r.recordedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager
            label="Expense pages"
            page={pager.page}
            next={!!data?.nextCursor}
            onPrevious={pager.previous}
            onNext={() => pager.next(data?.nextCursor)}
          />
        </section>
      )}
      {recording && (
        <RecordExpenseDialog
          client={client}
          onClose={() => setRecording(false)}
          onAddBatch={() => {
            openStaffPage('batches', '/batches/new');
          }}
          onDone={(message) => {
            setRecording(false);
            done(message);
          }}
        />
      )}
      {selected && (
        <ExpenseSheet
          id={selected}
          client={client}
          onClose={() => select(undefined)}
          onChanged={done}
        />
      )}
    </section>
  );
}
