'use client';
import { useMemo, useState } from 'react';
import {
  financeApprovalKindLabels,
  formatNaira as money,
  type FinanceApproval,
  type FinanceApprovals,
} from '@auction-ng/shared';
import { createFinanceClient } from '@auction-ng/api-client/finance';
import { createInvoicesClient } from '@auction-ng/api-client/invoices';
import { createWithdrawalClient } from '@auction-ng/api-client/withdrawals';
import { createExpensesClient } from '@auction-ng/api-client/expenses';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { confirmationMatches } from '@auction-ng/ui/admin/confirm-dialog';
import { fieldErrors, LoadState, useBatchLoad } from '../batches/batch-ui';

// "Waiting for approval" and "Reconciliation with Paystack" on the Finance
// overview (owner, 2026-12-03). Deciding uses each queue's own endpoint,
// which checks every rule again; this card adds no money logic.

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };

/** "2 h ago", "1 day ago". */
export function ago(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

export function Approvals({
  apiUrl,
  accessToken,
  deviceId,
  online,
  onDecided,
}: Credentials & { online: boolean; onDecided: (message: string) => void }) {
  const client = useMemo(
    () => createFinanceClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const load = useBatchLoad<FinanceApprovals>(
    () => client.approvals(),
    [client],
  );
  const [deciding, setDeciding] = useState<{
    item: FinanceApproval;
    approve: boolean;
  }>();
  const d = load.data;
  return (
    <section
      className="lv-setup-card lv-fin-card lv-fin-approvals"
      aria-labelledby="lv-fin-approvals"
    >
      <header>
        <h3 id="lv-fin-approvals">Waiting for approval</h3>
        <p className="lv-setup-muted">
          You can’t approve items you requested yourself
        </p>
      </header>
      {!d ? (
        <LoadState error={load.error} onRetry={load.reload} rows />
      ) : !d.items.length ? (
        <p className="lv-fin-empty">Nothing is waiting for approval.</p>
      ) : (
        <>
          <ul className="lv-fin-queue">
            {d.items.map((item) => (
              <li key={item.kind + item.id}>
                <span className="lv-fin-kind" data-kind={item.kind}>
                  {financeApprovalKindLabels[item.kind]}
                </span>
                <div className="lv-fin-queue-text">
                  <b>{item.title}</b>
                  <small>
                    {item.detail} ·{' '}
                    {item.mine
                      ? 'requested by you'
                      : `requested by ${item.requestedBy}`}{' '}
                    · {ago(item.requestedAt)}
                  </small>
                </div>
                <b className="lv-fin-queue-amount">{money(item.amountKobo)}</b>
                <div className="lv-fin-queue-actions">
                  {item.canDecide ? (
                    <>
                      <Button
                        variant="secondary"
                        disabled={!online}
                        onClick={() => setDeciding({ item, approve: false })}
                      >
                        Reject
                        <span className="sr-only"> {item.title}</span>
                      </Button>
                      <Button
                        disabled={!online}
                        onClick={() => setDeciding({ item, approve: true })}
                      >
                        Approve
                        <span className="sr-only"> {item.title}</span>
                      </Button>
                    </>
                  ) : (
                    <small className="lv-fin-muted">
                      {item.mine ? 'Requested by you' : item.waiting}
                    </small>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {d.total > d.items.length && (
            <p className="lv-fin-foot">
              Showing the oldest {d.items.length} of {d.total}.
            </p>
          )}
        </>
      )}
      {deciding && (
        <ApprovalDialog
          {...deciding}
          apiUrl={apiUrl}
          accessToken={accessToken}
          deviceId={deviceId}
          onClose={() => setDeciding(undefined)}
          onDone={(message) => {
            setDeciding(undefined);
            load.reload();
            onDecided(message);
          }}
        />
      )}
    </section>
  );
}

/** Mirrors each queue's own screen: the same notes, the same checks. */
function ApprovalDialog({
  item,
  approve,
  apiUrl,
  accessToken,
  deviceId,
  onClose,
  onDone,
}: Credentials & {
  item: FinanceApproval;
  approve: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const credentials = { accessToken, deviceId };
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const kind = financeApprovalKindLabels[item.kind].toLowerCase();
  const min =
    item.kind === 'payout' ? 5 : item.kind === 'expense' && approve ? 0 : 3;
  const ready =
    note.trim().length >= min &&
    (item.kind !== 'refund' ||
      !approve ||
      confirmationMatches(typed, 'APPROVE'));
  async function submit() {
    setBusy(true);
    setError('');
    try {
      const reason = note.trim();
      let message: string;
      if (item.kind === 'refund')
        message = (
          await createInvoicesClient(apiUrl, credentials).decideRefund({
            idempotencyKey: key,
            requestId: item.id,
            approve,
            step: 'admin',
            note: reason,
          })
        ).message;
      else if (item.kind === 'expense')
        message = (
          await createExpensesClient(apiUrl, credentials).decide({
            idempotencyKey: key,
            id: item.id,
            approve,
            note: reason,
          })
        ).message;
      else {
        await createWithdrawalClient(apiUrl, credentials).review(item.id, {
          approve,
          reason,
        });
        message =
          'Withdrawal review recorded. Final bank status updates automatically.';
      }
      onDone(message);
    } catch (failure) {
      const errors = fieldErrors(failure);
      // Only an unconfirmed request keeps its key.
      if (!errors.form?.includes('couldn’t be confirmed'))
        setKey(crypto.randomUUID());
      setError(
        Object.values(errors).join(' ') ||
          'This couldn’t be saved. Check your connection and try again.',
      );
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={approve ? `Approve this ${kind}?` : `Reject this ${kind}?`}
      onClose={busy ? () => undefined : onClose}
    >
      <form
        className="lv-setup-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void submit();
        }}
      >
        <p>
          <b>{item.title}</b> · {money(item.amountKobo)}
          <br />
          {item.detail} · requested by {item.requestedBy}
        </p>
        <Textarea
          label={
            item.kind === 'expense' && approve
              ? 'Note (optional)'
              : item.kind === 'payout'
                ? 'Reason'
                : approve
                  ? 'Note'
                  : 'Why is it rejected?'
          }
          hint={min > 0 ? `At least ${min} characters.` : undefined}
          value={note}
          maxLength={item.kind === 'payout' ? 300 : 500}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
        />
        {item.kind === 'refund' && approve && (
          <Input
            label="Type APPROVE to pay this to the buyer’s wallet"
            value={typed}
            autoComplete="off"
            onChange={(e) => setTyped(e.target.value)}
          />
        )}
        {error && (
          <p className="lv-setup-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-setup-actions lv-setup-actions--end">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={approve ? 'primary' : 'danger'}
            busy={busy}
            disabled={!ready}
          >
            {approve ? `Approve ${money(item.amountKobo)}` : `Reject ${kind}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Part 4 adds daily matching; until then nothing here looks like data. */
export function Reconciliation() {
  return (
    <section
      className="lv-setup-card lv-fin-card"
      aria-labelledby="lv-fin-reconcile"
    >
      <header>
        <h3 id="lv-fin-reconcile">Reconciliation with Paystack</h3>
        <p className="lv-setup-muted">
          A day closes when every transaction matches the ledger
        </p>
      </header>
      <p className="lv-fin-empty">
        Paystack matching isn’t set up yet. Daily checks against Paystack will
        show here.
      </p>
    </section>
  );
}
