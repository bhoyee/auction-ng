'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  EXPENSE_RECEIPT_MAX_BYTES,
  expenseNeedsApproval,
  expenseNeedsReceipt,
  expensePaidFrom,
  expensePaidFromLabels,
  expenseReceiptTypes,
  looksLikeStock,
  type ExpenseBudgetSummary,
  type ExpenseDetail,
  type ExpenseOptions,
  type ExpensePaidFrom,
} from '@auction-ng/shared';
import type { ExpensesClient } from '@auction-ng/api-client/expenses';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Download, Info, Upload, X } from '@auction-ng/ui/web/icons';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { LoadState, useBatchLoad } from '../batches/batch-ui';
import { saveFile } from '../invoices/invoice-ui';
import {
  ExpenseStatusPill,
  money,
  monthLabel,
  nairaValue,
  onLongDay,
  typingNaira,
  useChange,
  when,
} from './expense-ui';

const receiptTypes = Object.keys(expenseReceiptTypes).join(',');

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error('unreadable'));
    reader.readAsDataURL(file);
  });
}

function ReceiptField({
  file,
  required,
  overText,
  error,
  onPick,
}: {
  file: File | null;
  required: boolean;
  overText: string;
  error?: string;
  onPick: (file: File | null, problem?: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!(f.type in expenseReceiptTypes))
      return onPick(null, 'Attach a photo (JPG, PNG or WebP) or a PDF.');
    if (f.size > EXPENSE_RECEIPT_MAX_BYTES)
      return onPick(null, 'Keep the receipt under 5 MB.');
    onPick(f);
  };
  return (
    <div className="agn-field">
      <span className="lv-exp-label" id="lv-exp-receipt-label">
        Receipt{required ? '' : ' (optional)'}
      </span>
      {file ? (
        <div className="lv-exp-file">
          <span>
            {file.name}
            <small>{(file.size / 1024).toFixed(0)} KB</small>
          </span>
          <button
            type="button"
            className="lv-exp-icon-button"
            aria-label="Remove receipt"
            onClick={() => onPick(null)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <label
          className="lv-exp-drop"
          data-over={over || undefined}
          data-invalid={error ? '' : undefined}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            pick(e.dataTransfer.files[0]);
          }}
        >
          <Upload size={20} aria-hidden="true" />
          <span>
            Drop a photo or PDF, or <u>choose a file</u>
            <small>Required for amounts over {overText}</small>
          </span>
          <input
            ref={input}
            type="file"
            accept={receiptTypes}
            className="sr-only"
            aria-labelledby="lv-exp-receipt-label"
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
      )}
      {error && <p className="agn-field-error">{error}</p>}
    </div>
  );
}

export function RecordExpenseDialog({
  client,
  onClose,
  onDone,
  onAddBatch,
}: {
  client: ExpensesClient;
  onClose: () => void;
  onDone: (message: string) => void;
  onAddBatch: () => void;
}) {
  const options = useBatchLoad<ExpenseOptions>(
    () => client.options(),
    [client],
    10 * 60_000,
  );
  const o = options.data;
  const change = useChange(onDone);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [categoryId, setCategory] = useState('');
  const [locationId, setLocation] = useState('');
  const [vendor, setVendor] = useState('');
  const [description, setDescription] = useState('');
  const [paidFrom, setPaidFrom] = useState<ExpensePaidFrom | ''>('');
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState('');
  const [budget, setBudget] = useState<ExpenseBudgetSummary>();
  useEffect(() => {
    if (o && !date) setDate(o.today);
  }, [o, date]);
  const month = date.slice(0, 7);
  useEffect(() => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    let live = true;
    client
      .budgets(month)
      .then((b) => live && setBudget(b))
      .catch(() => live && setBudget(undefined));
    return () => {
      live = false;
    };
  }, [client, month]);
  const kobo = nairaValue(amount);
  const needs =
    o && kobo ? expenseNeedsApproval(kobo, o.approvalOverKobo) : false;
  const receiptNeeded =
    o && kobo ? expenseNeedsReceipt(kobo, o.receiptOverKobo) : false;
  const category = o?.categories.find((c) => c.id === categoryId);
  const line = budget?.categories.find((c) => c.id === categoryId);
  const stock = looksLikeStock(description, vendor, category?.name);
  const approverText = !o
    ? ''
    : o.approverCount === 0
      ? 'nobody can approve it yet, so ask an admin to give someone the permission'
      : o.approverCount === 1
        ? `it goes to ${o.approvers[0]} for approval`
        : `it goes to ${o.approvers.slice(0, 2).join(' or ')}${o.approverCount > 2 ? ' or another approver' : ''} for approval`;
  const budgetText = !category
    ? ''
    : !line || line.budgetKobo === null
      ? `No ${category.name} budget set for ${monthLabel(month)}.`
      : (() => {
          const left = line.budgetKobo - line.spentKobo;
          return left >= 0
            ? `${category.name} budget for ${monthLabel(month)}: ${money(left)} left of ${money(line.budgetKobo)}.`
            : `${category.name} is ${money(-left)} over its ${monthLabel(month)} budget of ${money(line.budgetKobo)}.`;
        })();
  const missing =
    !kobo ||
    !date ||
    !categoryId ||
    vendor.trim().length < 2 ||
    description.trim().length < 3 ||
    !paidFrom ||
    (receiptNeeded && !file);
  const errors = { ...change.errors };
  return (
    <Dialog
      open
      title="Record expense"
      className="lv-exp-dialog"
      onClose={change.busy ? () => undefined : onClose}
    >
      {!o ? (
        <LoadState error={options.error} onRetry={options.reload} />
      ) : (
        <form
          className="lv-setup-form lv-exp-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (missing || !kobo || !paidFrom) return;
            void change.run(async (idempotencyKey) =>
              client.record({
                idempotencyKey,
                amountKobo: kobo,
                expenseDate: date,
                categoryId,
                locationId: locationId || null,
                vendor: vendor.trim(),
                description: description.trim(),
                paidFrom,
                receipt: file
                  ? {
                      name: file.name.slice(0, 120),
                      content: await readFile(file),
                    }
                  : null,
              }),
            );
          }}
        >
          <div className="lv-exp-grid">
            <Input
              label="Amount"
              inputMode="decimal"
              prefix="₦"
              placeholder="168,000"
              value={amount}
              error={errors.amountKobo}
              onChange={(e) =>
                typingNaira(e.target.value) && setAmount(e.target.value)
              }
            />
            <Input
              label="Expense date"
              type="date"
              max={o.today}
              value={date}
              error={errors.expenseDate}
              onChange={(e) => setDate(e.target.value)}
            />
            <Select
              label="Category"
              value={categoryId}
              error={errors.categoryId}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">Choose a category</option>
              {o.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select
              label="Location (optional)"
              value={locationId}
              error={errors.locationId}
              onChange={(e) => setLocation(e.target.value)}
            >
              <option value="">Not for one location</option>
              {o.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
          <Input
            label="Vendor"
            placeholder="Ardova filling station, Ikeja"
            maxLength={120}
            value={vendor}
            error={errors.vendor}
            onChange={(e) => setVendor(e.target.value)}
          />
          <Input
            label="What was it for?"
            placeholder="900 litres of diesel for the warehouse generator"
            maxLength={300}
            value={description}
            error={errors.description}
            onChange={(e) => setDescription(e.target.value)}
          />
          {stock && (
            <p className="lv-exp-note" data-tone="amber" role="note">
              <Info size={18} aria-hidden="true" />
              <span>
                Stock bought to sell isn’t an expense. Add it as an inventory
                batch so its cost is matched to the lots it becomes.{' '}
                <button
                  type="button"
                  className="lv-setup-link"
                  onClick={onAddBatch}
                >
                  Add batch
                </button>
              </span>
            </p>
          )}
          <Select
            label="Paid from"
            value={paidFrom}
            error={errors.paidFrom}
            onChange={(e) => setPaidFrom(e.target.value as ExpensePaidFrom)}
          >
            <option value="">Choose how it was paid</option>
            {expensePaidFrom.map((p) => (
              <option key={p} value={p}>
                {expensePaidFromLabels[p]}
              </option>
            ))}
          </Select>
          <ReceiptField
            file={file}
            required={receiptNeeded}
            overText={money(o.receiptOverKobo).replace(/\.00$/, '')}
            error={fileProblem || errors.receipt}
            onPick={(f, problem) => {
              setFile(f);
              setFileProblem(problem ?? '');
            }}
          />
          {kobo ? (
            <p className="lv-exp-note" role="status">
              <Info size={18} aria-hidden="true" />
              <span>
                {needs
                  ? `Over ${money(o.approvalOverKobo).replace(/\.00$/, '')}, so ${approverText}.`
                  : `Up to ${money(o.approvalOverKobo).replace(/\.00$/, '')}, so it’s recorded straight away.`}{' '}
                {budgetText}
              </span>
            </p>
          ) : null}
          {errors.form && (
            <p className="lv-setup-error" role="alert">
              {errors.form}
            </p>
          )}
          <div className="lv-setup-actions lv-setup-actions--end">
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={change.busy}
            >
              Cancel
            </Button>
            <Button type="submit" busy={change.busy} disabled={missing}>
              {needs ? 'Send for approval' : 'Record expense'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function ExpenseSheet({
  id,
  client,
  onClose,
  onChanged,
}: {
  id: string;
  client: ExpensesClient;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const loaded = useBatchLoad<ExpenseDetail>(
    () => client.get(id),
    [client, id],
  );
  const e = loaded.data;
  const [mode, setMode] = useState<'' | 'reject' | 'void' | 'approve'>('');
  const [note, setNote] = useState('');
  const [downloading, setDownloading] = useState(false);
  const change = useChange((message) => {
    setMode('');
    setNote('');
    loaded.reload();
    onChanged(message);
  });
  return (
    <Dialog
      open
      presentation="drawer"
      title={e ? `${e.categoryName} · ${money(e.amountKobo)}` : 'Expense'}
      onClose={change.busy ? () => undefined : onClose}
    >
      {!e ? (
        <LoadState error={loaded.error} onRetry={loaded.reload} />
      ) : (
        <div className="lv-exp-sheet">
          <p>
            <ExpenseStatusPill status={e.status} />
          </p>
          <dl className="lv-exp-facts">
            <Row label="What it was for">{e.description}</Row>
            <Row label="Vendor">{e.vendor}</Row>
            <Row label="Amount">{money(e.amountKobo)}</Row>
            <Row label="Expense date">{onLongDay(e.expenseDate)}</Row>
            <Row label="Category">{e.categoryName}</Row>
            <Row label="Location">
              {e.locationName ?? 'Not for one location'}
            </Row>
            <Row label="Paid from">{expensePaidFromLabels[e.paidFrom]}</Row>
            <Row label="Recorded by">
              {e.recordedByMe ? 'You' : e.recordedBy} · {when(e.recordedAt)}
            </Row>
            {e.decidedBy && e.decidedAt && (
              <Row
                label={e.status === 'rejected' ? 'Rejected by' : 'Approved by'}
              >
                {e.decidedBy} · {when(e.decidedAt)}
                {e.decisionNote && <small>“{e.decisionNote}”</small>}
              </Row>
            )}
            {e.voidedBy && e.voidedAt && (
              <Row label="Voided by">
                {e.voidedBy} · {when(e.voidedAt)}
                {e.voidReason && <small>“{e.voidReason}”</small>}
              </Row>
            )}
            <Row label="Receipt">
              {e.receipt ? (
                <Button
                  variant="secondary"
                  size="small"
                  busy={downloading}
                  onClick={() => {
                    setDownloading(true);
                    void client
                      .receipt(e.id)
                      .then((blob) => {
                        if (e.receipt) saveFile(blob, e.receipt.name);
                      })
                      .catch(() => undefined)
                      .finally(() => setDownloading(false));
                  }}
                >
                  <Download size={16} aria-hidden="true" /> Download{' '}
                  {expenseReceiptTypes[e.receipt.contentType]}
                </Button>
              ) : (
                'None attached'
              )}
            </Row>
          </dl>
          {e.waiting && (
            <p className="lv-exp-note" role="note">
              <Info size={18} aria-hidden="true" />
              <span>{e.waiting}</span>
            </p>
          )}
          {mode ? (
            <form
              className="lv-setup-form"
              noValidate
              onSubmit={(ev) => {
                ev.preventDefault();
                void change.run((idempotencyKey) =>
                  mode === 'void'
                    ? client.void({
                        idempotencyKey,
                        id: e.id,
                        reason: note.trim(),
                      })
                    : client.decide({
                        idempotencyKey,
                        id: e.id,
                        approve: mode === 'approve',
                        note: note.trim(),
                      }),
                );
              }}
            >
              <p>
                {mode === 'approve'
                  ? `Approve ${money(e.amountKobo)} to ${e.vendor}? It then counts against the ${e.categoryName} budget.`
                  : mode === 'reject'
                    ? 'Rejecting keeps the record but it won’t count as spending.'
                    : 'Voiding keeps the record for history but it won’t count as spending.'}
              </p>
              <Textarea
                label={
                  mode === 'approve'
                    ? 'Note (optional)'
                    : mode === 'reject'
                      ? 'Why is it rejected?'
                      : 'Why is it being voided?'
                }
                maxLength={500}
                rows={3}
                value={note}
                onChange={(ev) => setNote(ev.target.value)}
              />
              {!!Object.keys(change.errors).length && (
                <p className="lv-setup-error" role="alert">
                  {Object.values(change.errors).join(' ')}
                </p>
              )}
              <div className="lv-setup-actions lv-setup-actions--end">
                <Button
                  variant="secondary"
                  disabled={change.busy}
                  onClick={() => {
                    setMode('');
                    change.clear();
                  }}
                >
                  Back
                </Button>
                <Button
                  type="submit"
                  variant={mode === 'approve' ? 'primary' : 'danger'}
                  busy={change.busy}
                  disabled={mode !== 'approve' && note.trim().length < 3}
                >
                  {mode === 'approve'
                    ? `Approve ${money(e.amountKobo)}`
                    : mode === 'reject'
                      ? 'Reject expense'
                      : 'Void expense'}
                </Button>
              </div>
            </form>
          ) : (
            (e.canDecide || e.canVoid) && (
              <div className="lv-setup-actions">
                {e.canDecide && (
                  <>
                    <Button onClick={() => setMode('approve')}>Approve</Button>
                    <Button
                      variant="secondary"
                      onClick={() => setMode('reject')}
                    >
                      Reject
                    </Button>
                  </>
                )}
                {e.canVoid && (
                  <Button variant="secondary" onClick={() => setMode('void')}>
                    Void
                  </Button>
                )}
              </div>
            )
          )}
        </div>
      )}
    </Dialog>
  );
}
