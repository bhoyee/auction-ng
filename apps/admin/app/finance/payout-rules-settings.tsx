'use client';
import { useMemo, useState } from 'react';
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
 * any amount; it applies to withdrawals confirmed after the change.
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
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState('');
  const change = useChange((message) => {
    setSaved(message);
    setAmount('');
    setReason('');
    rules.reload();
  });
  const naira = Number(amount.replace(/[₦,\s]/g, ''));
  const kobo =
    amount.trim() && Number.isFinite(naira) && naira >= 0
      ? Math.round(naira * 100)
      : undefined;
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
        <form
          className="agn-buyer-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (kobo === undefined) return;
            setSaved('');
            void change.run(async (key) => {
              const next = await client.saveRules({
                approvalAboveKobo: kobo,
                expectedRevision: current.revision,
                reason: reason.trim(),
                idempotencyKey: key,
              });
              return {
                message:
                  'Saved. Withdrawals above ' +
                  formatNaira(next.approvalAboveKobo) +
                  ' now wait for approval.',
              };
            });
          }}
        >
          <p>
            Now: above <strong>{formatNaira(current.approvalAboveKobo)}</strong>
            {current.updatedBy && (
              <>
                {' '}
                · last changed by {current.updatedBy}
              </>
            )}
          </p>
          <Input
            label="New amount (₦)"
            inputMode="numeric"
            prefix="₦"
            placeholder="50,000"
            value={amount}
            onChange={(e) => {
              setSaved('');
              setAmount(e.target.value);
            }}
            error={
              amount.trim() && kobo === undefined
                ? 'Enter an amount in naira, e.g. 50000.'
                : change.errors.approvalAboveKobo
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
              kobo === current.approvalAboveKobo ||
              reason.trim().length < 5
            }
          >
            Save approval amount
          </Button>
        </form>
      )}
    </section>
  );
}
