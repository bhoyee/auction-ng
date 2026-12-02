'use client';
import { useState } from 'react';
import type { ExpenseBudgetSummary, ExpenseSettings } from '@auction-ng/shared';
import type { ExpensesClient } from '@auction-ng/api-client/expenses';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { LoadState, useBatchLoad, type Loaded } from '../batches/batch-ui';
import {
  money,
  monthLabel,
  nairaText,
  nairaValue,
  typingNaira,
  useChange,
  when,
} from './expense-ui';

function BudgetBar({
  spent,
  budget,
}: {
  spent: number;
  budget: number | null;
}) {
  if (budget === null)
    return <span className="lv-setup-muted">No budget set</span>;
  const percent = budget ? Math.round((spent / budget) * 100) : spent ? 101 : 0;
  const over = spent > budget;
  return (
    <span className="lv-exp-bar" data-over={over || undefined}>
      <span className="lv-exp-bar-track" aria-hidden="true">
        <span style={{ width: `${Math.min(100, percent)}%` }} />
      </span>
      <small>
        {over ? `Over by ${money(spent - budget)}` : `${percent}% used`}
      </small>
    </span>
  );
}

export function BudgetsPanel({
  client,
  month,
  budgets,
  online,
  onDone,
}: {
  client: ExpensesClient;
  month: string;
  budgets: Loaded<ExpenseBudgetSummary>;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const data = budgets.data?.month === month ? budgets.data : undefined;
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState(false);
  const save = useChange((message) => {
    setEditing(false);
    budgets.reload();
    onDone(message);
  });
  const copy = useChange((message) => {
    budgets.reload();
    onDone(message);
  });
  if (!data)
    return <LoadState error={budgets.error} onRetry={budgets.reload} rows />;
  const changed = data.categories.filter((c) => {
    const text = values[c.id];
    if (text === undefined) return false;
    const next = text.trim() === '' ? null : nairaValue(text);
    return next !== undefined && next !== c.budgetKobo;
  });
  const invalid = data.categories.some((c) => {
    const text = values[c.id];
    return (
      text !== undefined && text.trim() !== '' && nairaValue(text) === undefined
    );
  });
  return (
    <section
      className="lv-setup-card lv-setup-card--flush"
      aria-labelledby="lv-exp-budgets"
    >
      <header className="lv-exp-card-head">
        <div>
          <h2 id="lv-exp-budgets">Budgets for {monthLabel(month)}</h2>
          <p className="lv-setup-muted">
            {money(data.spentKobo)} spent of {money(data.budgetKobo)} budget.
            Spending counts recorded and approved expenses only.
          </p>
        </div>
        {data.canBudget && !editing && (
          <div className="lv-setup-head-actions">
            <Button
              variant="secondary"
              busy={copy.busy}
              disabled={!online}
              onClick={() =>
                void copy.run((idempotencyKey) =>
                  client.copyBudgets({ idempotencyKey, month }),
                )
              }
            >
              Copy last month
            </Button>
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => setCategories(true)}
            >
              Categories
            </Button>
            <Button
              disabled={!online}
              onClick={() => {
                setValues(
                  Object.fromEntries(
                    data.categories.map((c) => [
                      c.id,
                      c.budgetKobo === null ? '' : nairaText(c.budgetKobo),
                    ]),
                  ),
                );
                setEditing(true);
              }}
            >
              Edit budgets
            </Button>
          </div>
        )}
      </header>
      {copy.errors.form && (
        <p className="lv-setup-alert" role="alert">
          {copy.errors.form}
        </p>
      )}
      {!data.categories.length ? (
        <div className="lv-setup-state">
          <p>No categories yet.</p>
        </div>
      ) : (
        <div className="lv-setup-scroll">
          <table className="lv-setup-table lv-exp-budget-table">
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col" className="lv-setup-right">
                  Budget
                </th>
                <th scope="col" className="lv-setup-right">
                  Spent
                </th>
                <th scope="col" className="lv-setup-right">
                  Waiting
                </th>
                <th scope="col">Against budget</th>
              </tr>
            </thead>
            <tbody>
              {data.categories.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.name}
                    {!c.active && <small>Switched off</small>}
                  </td>
                  <td className="lv-setup-right">
                    {editing ? (
                      <input
                        className="agn-input lv-exp-budget-input"
                        inputMode="decimal"
                        aria-label={`${c.name} budget in Naira`}
                        placeholder="No budget"
                        value={values[c.id] ?? ''}
                        onChange={(e) =>
                          typingNaira(e.target.value) &&
                          setValues((v) => ({ ...v, [c.id]: e.target.value }))
                        }
                      />
                    ) : c.budgetKobo === null ? (
                      '—'
                    ) : (
                      money(c.budgetKobo)
                    )}
                  </td>
                  <td className="lv-setup-right">{money(c.spentKobo)}</td>
                  <td className="lv-setup-right">
                    {c.pendingKobo ? money(c.pendingKobo) : '—'}
                  </td>
                  <td>
                    <BudgetBar spent={c.spentKobo} budget={c.budgetKobo} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <div className="lv-exp-card-foot">
          {(save.errors.form || invalid) && (
            <p className="lv-setup-error" role="alert">
              {invalid
                ? 'Enter amounts in Naira, like 250000.'
                : save.errors.form}
            </p>
          )}
          <p className="lv-setup-muted">Leave a box empty for no budget.</p>
          <div className="lv-setup-actions lv-setup-actions--end">
            <Button
              variant="secondary"
              disabled={save.busy}
              onClick={() => setEditing(false)}
            >
              Cancel
            </Button>
            <Button
              busy={save.busy}
              disabled={!changed.length || invalid || !online}
              onClick={() =>
                void save.run((idempotencyKey) =>
                  client.setBudgets({
                    idempotencyKey,
                    month,
                    budgets: changed.map((c) => {
                      const text = values[c.id] ?? '';
                      return {
                        categoryId: c.id,
                        amountKobo:
                          text.trim() === ''
                            ? null
                            : (nairaValue(text) ?? null),
                      };
                    }),
                  }),
                )
              }
            >
              Save budgets
            </Button>
          </div>
        </div>
      )}
      {categories && (
        <CategoriesDialog
          client={client}
          rows={data.categories}
          onClose={() => setCategories(false)}
          onDone={(message) => {
            budgets.reload();
            onDone(message);
          }}
        />
      )}
    </section>
  );
}

function CategoriesDialog({
  client,
  rows,
  onClose,
  onDone,
}: {
  client: ExpensesClient;
  rows: ExpenseBudgetSummary['categories'];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [names, setNames] = useState<Record<string, string>>(
    Object.fromEntries(rows.map((r) => [r.id, r.name])),
  );
  const [fresh, setFresh] = useState('');
  const change = useChange((message) => {
    setFresh('');
    onDone(message);
  });
  return (
    <Dialog
      open
      title="Expense categories"
      onClose={change.busy ? () => undefined : onClose}
    >
      <div className="lv-setup-form">
        <p className="lv-setup-muted">
          Switching a category off hides it from Record expense. Its past
          expenses stay. Categories are never deleted.
        </p>
        <ul className="lv-exp-categories">
          {rows.map((r) => (
            <li key={r.id}>
              <input
                className="agn-input"
                aria-label={`Name for ${r.name}`}
                maxLength={60}
                value={names[r.id] ?? ''}
                onChange={(e) =>
                  setNames((n) => ({ ...n, [r.id]: e.target.value }))
                }
              />
              <Button
                variant="secondary"
                size="small"
                disabled={change.busy || (names[r.id] ?? '').trim() === r.name}
                onClick={() =>
                  void change.run((idempotencyKey) =>
                    client.saveCategory({
                      idempotencyKey,
                      id: r.id,
                      revision: r.revision,
                      name: (names[r.id] ?? '').trim(),
                      active: r.active,
                    }),
                  )
                }
              >
                Rename
              </Button>
              <Button
                variant="secondary"
                size="small"
                disabled={change.busy}
                onClick={() =>
                  void change.run((idempotencyKey) =>
                    client.saveCategory({
                      idempotencyKey,
                      id: r.id,
                      revision: r.revision,
                      name: r.name,
                      active: !r.active,
                    }),
                  )
                }
              >
                {r.active ? 'Switch off' : 'Switch on'}
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="lv-exp-category-new"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (fresh.trim().length >= 2)
              void change.run((idempotencyKey) =>
                client.saveCategory({
                  idempotencyKey,
                  name: fresh.trim(),
                  active: true,
                }),
              );
          }}
        >
          <Input
            label="New category"
            placeholder="Security"
            maxLength={60}
            value={fresh}
            error={change.errors.name}
            onChange={(e) => setFresh(e.target.value)}
          />
          <Button
            type="submit"
            busy={change.busy}
            disabled={fresh.trim().length < 2}
          >
            Add category
          </Button>
        </form>
        {change.errors.form && (
          <p className="lv-setup-error" role="alert">
            {change.errors.form}
          </p>
        )}
        <div className="lv-setup-actions lv-setup-actions--end">
          <Button variant="secondary" onClick={onClose} disabled={change.busy}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function RulesPanel({
  client,
  online,
  onDone,
}: {
  client: ExpensesClient;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const loaded = useBatchLoad<ExpenseSettings>(
    () => client.settings(),
    [client],
  );
  const s = loaded.data;
  const [approval, setApproval] = useState<string>();
  const [receipt, setReceipt] = useState<string>();
  const [reason, setReason] = useState('');
  const change = useChange((message) => {
    setApproval(undefined);
    setReceipt(undefined);
    setReason('');
    loaded.reload();
    onDone(message);
  });
  if (!s) return <LoadState error={loaded.error} onRetry={loaded.reload} />;
  const a = approval ?? nairaText(s.approvalOverKobo);
  const r = receipt ?? nairaText(s.receiptOverKobo);
  const aKobo = nairaValue(a);
  const rKobo = nairaValue(r);
  const dirty = aKobo !== s.approvalOverKobo || rKobo !== s.receiptOverKobo;
  return (
    <section className="lv-setup-card" aria-labelledby="lv-exp-rules">
      <h2 id="lv-exp-rules">Expense rules</h2>
      {!s.canEdit ? (
        <dl className="lv-exp-facts">
          <div>
            <dt>Needs approval</dt>
            <dd>Expenses over {money(s.approvalOverKobo)}</dd>
          </div>
          <div>
            <dt>Needs a receipt</dt>
            <dd>Expenses over {money(s.receiptOverKobo)}</dd>
          </div>
          <div>
            <dt>Last changed</dt>
            <dd>
              {when(s.updatedAt)}
              {s.updatedBy ? ` by ${s.updatedBy}` : ''}
            </dd>
          </div>
        </dl>
      ) : (
        <form
          className="lv-setup-form lv-exp-rules"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (aKobo === undefined || rKobo === undefined) return;
            void change.run((idempotencyKey) =>
              client.saveSettings({
                idempotencyKey,
                approvalOverKobo: aKobo,
                receiptOverKobo: rKobo,
                revision: s.revision,
                reason: reason.trim(),
              }),
            );
          }}
        >
          <Input
            label="Needs approval over"
            hint="An admin or someone with the expense approval permission approves it, never the person who recorded it."
            inputMode="decimal"
            prefix="₦"
            value={a}
            error={
              aKobo === undefined
                ? 'Enter an amount in Naira.'
                : change.errors.approvalOverKobo
            }
            onChange={(e) =>
              typingNaira(e.target.value) && setApproval(e.target.value)
            }
          />
          <Input
            label="Needs a receipt over"
            inputMode="decimal"
            prefix="₦"
            value={r}
            error={
              rKobo === undefined
                ? 'Enter an amount in Naira.'
                : change.errors.receiptOverKobo
            }
            onChange={(e) =>
              typingNaira(e.target.value) && setReceipt(e.target.value)
            }
          />
          {dirty && (
            <Input
              label="Why is the rule changing?"
              maxLength={300}
              value={reason}
              error={change.errors.reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
          <p className="lv-setup-muted">
            Last changed {when(s.updatedAt)}
            {s.updatedBy ? ` by ${s.updatedBy}` : ''}.
          </p>
          {change.errors.form && (
            <p className="lv-setup-error" role="alert">
              {change.errors.form}
            </p>
          )}
          <div className="lv-setup-actions">
            <Button
              type="submit"
              busy={change.busy}
              disabled={
                !dirty ||
                !online ||
                reason.trim().length < 3 ||
                aKobo === undefined ||
                rKobo === undefined
              }
            >
              Save rules
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
