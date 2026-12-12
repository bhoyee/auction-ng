'use client';
import { useMemo, useState, type ReactNode } from 'react';
import { formatNaira } from '@auction-ng/shared';
import { createRefundsPayoutsClient } from '@auction-ng/api-client/refunds-payouts';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { ShieldCheck } from '@auction-ng/ui/web/icons';
import { LoadState, useBatchLoad } from '../batches/batch-ui';
import { useChange } from '../expenses/expense-ui';

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/**
 * Fees and rules › Withdrawal approval (owner 2026-12-04): withdrawals above
 * this amount wait for one finance approval. Admins (wallet.manage) can set
 * any amount; it applies to withdrawals confirmed after the change. The
 * daily withdrawal limit per buyer (owner 2026-12-12) sits under it.
 */
export function PayoutRulesSettings({
  accessToken,
  deviceId,
  online,
}: {
  accessToken: string;
  deviceId: string;
  online: boolean;
}) {
  const client = useMemo(
    () => createRefundsPayoutsClient(apiUrl, { accessToken, deviceId }),
    [accessToken, deviceId],
  );
  const rules = useBatchLoad(() => client.rules(), [client]);
  const current = rules.data;
  return (
    <section
      className="agn-wallet-controls-panel"
      aria-labelledby="payout-rules-title"
    >
      <div className="agn-admin-heading">
        <div>
          <h2 id="payout-rules-title">
            <ShieldCheck size={24} aria-hidden="true" />
            Withdrawal approval
          </h2>
          <p>
            Withdrawals above this amount wait for one finance approval, after
            the other checks. Amounts up to it pay automatically when every
            check passes.
          </p>
        </div>
      </div>
      {!current ? (
        <LoadState error={rules.error} onRetry={rules.reload} />
      ) : (
        <>
          <RuleForm
            field="approvalAboveKobo"
            now={
              <>
                Now: above{' '}
                <strong>{formatNaira(current.approvalAboveKobo)}</strong>
              </>
            }
            value={current.approvalAboveKobo}
            placeholder="50,000"
            button="Save approval amount"
            saved={(kobo) =>
              'Saved. Withdrawals above ' +
              formatNaira(kobo) +
              ' now wait for approval.'
            }
            revision={current.revision}
            client={client}
            online={online}
            onSaved={rules.reload}
          />
          <div className="agn-payout-rule-head">
            <h3>Daily withdrawal limit per buyer</h3>
            <p>
              The most one buyer can withdraw in a day, counted from midnight
              (WAT). A change applies to withdrawals confirmed after it.
            </p>
          </div>
          <RuleForm
            field="dailyLimitKobo"
            now={
              <>
                Now: <strong>{formatNaira(current.dailyLimitKobo)}</strong> a
                day
              </>
            }
            value={current.dailyLimitKobo}
            placeholder="500,000"
            button="Save daily limit"
            saved={(kobo) =>
              'Saved. Each buyer can now withdraw up to ' +
              formatNaira(kobo) +
              ' a day.'
            }
            revision={current.revision}
            client={client}
            online={online}
            onSaved={rules.reload}
          />
          {current.updatedBy && (
            <p className="agn-buyer-hint">
              Last changed by {current.updatedBy}
            </p>
          )}
        </>
      )}
    </section>
  );
}

type Client = ReturnType<typeof createRefundsPayoutsClient>;

/** One amount in the payout rules, saved on its own with a reason. */
function RuleForm({
  field,
  now,
  value,
  placeholder,
  button,
  saved: savedMessage,
  revision,
  client,
  online,
  onSaved,
}: {
  field: 'approvalAboveKobo' | 'dailyLimitKobo';
  now: ReactNode;
  value: number;
  placeholder: string;
  button: string;
  saved: (kobo: number) => string;
  revision: number;
  client: Client;
  online: boolean;
  onSaved: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState('');
  const change = useChange((message) => {
    setSaved(message);
    setAmount('');
    setReason('');
    onSaved();
  });
  const naira = Number(amount.replace(/[₦,\s]/g, ''));
  const kobo =
    amount.trim() && Number.isFinite(naira) && naira >= 0
      ? Math.round(naira * 100)
      : undefined;
  return (
    <form
      className="agn-buyer-stack"
      aria-label={button.replace(/^Save /, '')}
      onSubmit={(e) => {
        e.preventDefault();
        if (kobo === undefined) return;
        setSaved('');
        void change.run(async (key) => {
          const next = await client.saveRules({
            ...(field === 'approvalAboveKobo'
              ? { approvalAboveKobo: kobo }
              : { dailyLimitKobo: kobo }),
            expectedRevision: revision,
            reason: reason.trim(),
            idempotencyKey: key,
          });
          return { message: savedMessage(next[field]) };
        });
      }}
    >
      <p>{now}</p>
      <Input
        label="New amount (₦)"
        inputMode="numeric"
        prefix="₦"
        placeholder={placeholder}
        value={amount}
        onChange={(e) => {
          setSaved('');
          setAmount(e.target.value);
        }}
        error={
          amount.trim() && kobo === undefined
            ? 'Enter an amount in naira, e.g. ' +
              placeholder.replace(/,/g, '') +
              '.'
            : change.errors[field]
        }
      />
      <Input
        label="Why are you changing it?"
        value={reason}
        maxLength={240}
        onChange={(e) => setReason(e.target.value)}
        error={change.errors.reason}
      />
      {change.errors.form && (
        <p className="agn-field-error" role="alert">
          {change.errors.form}
        </p>
      )}
      {saved && <p role="status">{saved}</p>}
      <Button
        type="submit"
        busy={change.busy}
        disabled={
          !online ||
          kobo === undefined ||
          kobo === value ||
          reason.trim().length < 5
        }
      >
        {button}
      </Button>
    </form>
  );
}
