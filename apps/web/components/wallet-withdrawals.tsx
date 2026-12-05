'use client';
import { WITHDRAWAL_REVIEW_MESSAGE } from '@auction-ng/shared/withdrawal-review';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { createWithdrawalClient } from '@auction-ng/api-client/withdrawals';
import { ApiError } from '@auction-ng/api-client/auth';
import { formatNaira } from '@auction-ng/shared/money';
import {
  canCancelWithdrawal,
  isUnfinishedWithdrawal,
} from '@auction-ng/shared/withdrawal-schemas';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { PasswordInput } from '@auction-ng/ui/web/password-input';
import { OtpInput } from '@auction-ng/ui/web/otp-input';
import { TwoFactorInput } from '@auction-ng/ui/web/two-factor-input';
import type { TwoFactorProof } from '@auction-ng/shared/two-factor-schemas';
import { NairaInput } from '@auction-ng/ui/web/naira-input';
import { Toast } from '@auction-ng/ui/web/toast';
import { BuyerRow, BuyerStack, MoneyLine } from '@auction-ng/ui/web/buyer';
import {
  WalletHistoryPanel,
  WalletTable,
  WalletPagination,
  WalletTag,
  WalletWithdrawalHeading,
} from '@auction-ng/ui/web/wallet-workspace';
import { apiUrl, useBuyer } from '../lib/session';
import { useWalletRead } from '../lib/wallet-read';
import {
  forgetWithdrawalKey,
  savedWithdrawalKey,
  withdrawalError,
} from '../lib/withdrawal-errors';
type Client = ReturnType<typeof createWithdrawalClient>;
type Receipt = Awaited<ReturnType<Client['get']>>;
const labels: Record<Receipt['status'], string> = {
  draft: 'Waiting for your code',
  review: 'Under review',
  queued: 'Approved',
  processing: 'Processing',
  pending: 'Bank confirmation pending',
  success: 'Sent',
  failed: 'Failed',
  reversed: 'Reversed',
  rejected: 'Declined',
  cancelled: 'Cancelled',
};
// A draft is only a request for the email code: nothing is held or sent
// until the buyer confirms it. Once it expires it never moved money, so say
// so plainly instead of leaving it looking like a live withdrawal.
const lapsedDraft = (item: Receipt) =>
  item.status === 'draft' && !isUnfinishedWithdrawal({ ...item, attempts: 0 });
// Loaded on first open: most wallet visits never change the payout bank, so
// keep these flows out of the wallet page's first download (AGENTS.md §7).
const WithdrawalBankPicker = dynamic(
  () => import('./withdrawal-bank-picker').then((m) => m.WithdrawalBankPicker),
  { ssr: false },
);
const WalletBankChange = dynamic(
  () => import('./wallet-bank-change').then((m) => m.WalletBankChange),
  { ssr: false },
);

export function WalletWithdrawals({
  request = 0,
  onAvailabilityChange,
}: {
  request?: number;
  onAvailabilityChange?: (available: boolean) => void;
}) {
  const { tokens, deviceId, renewSession } = useBuyer();
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const [factorStep, setFactorStep] = useState(false);
  const [factor, setFactor] = useState<TwoFactorProof>({
    method: 'authenticator',
    code: '',
  });
  const cursor = pages.at(-1);
  const lastRequest = useRef(request);
  const read = useCallback(
    async (credentials: { accessToken: string; deviceId: string }) => {
      const client = createWithdrawalClient(apiUrl, credentials);
      const [overview, history] = await Promise.all([
        client.overview(),
        client.history({ limit: 10, cursor }),
      ]);
      return { overview, history };
    },
    [cursor],
  );
  const snapshot = useWalletRead(read);
  const [open, setOpen] = useState(false),
    [changeOpen, setChangeOpen] = useState(false),
    [bankOpen, setBankOpen] = useState(false),
    // Stays mounted after the first open so an unfinished change keeps state.
    changeMounted = useRef(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (changeOpen) changeMounted.current = true;
  }, [changeOpen]);
  const [cancelTarget, setCancelTarget] = useState<Receipt>(),
    [cancelNotice, setCancelNotice] = useState('');
  const [quote, setQuote] = useState<Awaited<ReturnType<Client['quote']>>>(),
    [receipt, setReceipt] = useState<Receipt>(),
    [amount, setAmount] = useState<number>(),
    [code, setCode] = useState(''),
    [password, setPassword] = useState('');
  const [bankCode, setBankCode] = useState(''),
    [accountNumber, setAccountNumber] = useState(''),
    [bvn, setBvn] = useState(''),
    [firstName, setFirstName] = useState(''),
    [lastName, setLastName] = useState(''),
    [consent, setConsent] = useState(false);
  const requestKey = useRef<string | undefined>(undefined),
    currentOwner = useRef(tokens?.user.id);
  currentOwner.current = tokens?.user.id;
  const [inProgress, setInProgress] = useState(false);
  const storage = () =>
    typeof window === 'undefined' ? undefined : window.sessionStorage;
  /** A finished or abandoned request: the next one gets a new key. */
  function resetRequest() {
    requestKey.current = undefined;
    forgetWithdrawalKey(storage(), currentOwner.current);
  }
  useEffect(() => {
    setFactorStep(false);
    setFactor({ method: 'authenticator', code: '' });
  }, [receipt?.id, open, tokens?.user.id]);
  useEffect(() => {
    setOpen(false);
    setCancelTarget(undefined);
    setCancelNotice('');
    setChangeOpen(false);
    setBankOpen(false);
    setReceipt(undefined);
    setQuote(undefined);
    setPassword('');
    setCode('');
    setBvn('');
    setAccountNumber('');
    setFirstName('');
    setLastName('');
    setBankCode('');
    setConsent(false);
    setAmount(undefined);
    setMessage('');
    setBusy(false);
    setPages([undefined]);
    requestKey.current = undefined;
  }, [tokens?.user.id]);
  async function clientCall<T>(call: (client: Client) => Promise<T>) {
    if (!tokens) throw Error('Sign in again.');
    const owner = tokens.user.id;
    const run = async (accessToken: string) => {
      const result = await call(
        createWithdrawalClient(apiUrl, { accessToken, deviceId }),
      );
      if (currentOwner.current !== owner) throw Error('Account changed.');
      return result;
    };
    try {
      return await run(tokens.accessToken);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      const fresh = await renewSession(tokens.accessToken);
      if (!fresh || fresh.user.id !== tokens.user.id) throw error;
      return run(fresh.accessToken);
    }
  }
  async function action(work: () => Promise<void>, conflictMessage?: string) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setInProgress(false);
    const owner = tokens?.user.id;
    try {
      await work();
    } catch (error) {
      if (
        currentOwner.current === owner &&
        error instanceof ApiError &&
        (error.code === 'TWO_FACTOR_REQUIRED' ||
          error.code === 'TWO_FACTOR_INVALID')
      ) {
        setFactorStep(true);
        setMessage(
          error.code === 'TWO_FACTOR_INVALID'
            ? 'Check your authenticator code or use an unused recovery code.'
            : '',
        );
        return;
      }
      if (currentOwner.current === owner) {
        const shown = withdrawalError(error, conflictMessage);
        setMessage(shown.message);
        setInProgress(shown.inProgress);
      }
    } finally {
      if (currentOwner.current === owner) setBusy(false);
    }
  }
  /** Opens the buyer's unfinished withdrawal, to finish or cancel it. */
  function showUnfinished() {
    const open = history?.items.find((item) =>
      isUnfinishedWithdrawal({ ...item, attempts: 0 }),
    );
    setMessage('');
    setInProgress(false);
    setQuote(undefined);
    if (open) setReceipt(open);
    else snapshot.reload();
  }
  function received(value: Receipt) {
    if (currentOwner.current !== tokens?.user.id) return;
    // Once it can't be confirmed any more, the next attempt is a new one.
    if (
      !isUnfinishedWithdrawal({ ...value, attempts: 0 }) ||
      value.status !== 'draft'
    )
      forgetWithdrawalKey(storage(), tokens?.user.id);
    setReceipt(value);
    setPassword('');
    snapshot.reload();
    window.dispatchEvent(new Event('auction-ng-wallet-change'));
  }
  useEffect(() => {
    if (
      !open ||
      !receipt ||
      [
        'draft',
        'success',
        'failed',
        'reversed',
        'rejected',
        'cancelled',
      ].includes(receipt.status) ||
      !tokens
    )
      return;
    let active = true;
    const poll = async () => {
      if (document.hidden || !navigator.onLine) return;
      try {
        const value = await clientCall((client) => client.get(receipt.id));
        if (active && currentOwner.current === tokens.user.id) {
          setReceipt(value);
          snapshot.reload();
          window.dispatchEvent(new Event('auction-ng-wallet-change'));
        }
      } catch {
        /* Last confirmed result remains visible; funds stay protected. */
      }
    };
    const timer = window.setInterval(() => void poll(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [open, receipt?.id, receipt?.status, tokens?.user.id]);
  const overview = snapshot.data?.overview,
    history = snapshot.data?.history;
  useEffect(() => {
    onAvailabilityChange?.(!!overview?.enabled && !snapshot.error);
  }, [overview?.enabled, snapshot.error, onAvailabilityChange]);
  useEffect(() => {
    if (request === lastRequest.current) return;
    lastRequest.current = request;
    if (!overview?.enabled || snapshot.error) return;
    setMessage('');
    if (
      receipt &&
      ['success', 'failed', 'reversed', 'rejected', 'cancelled'].includes(
        receipt.status,
      )
    ) {
      setReceipt(undefined);
      setQuote(undefined);
      resetRequest();
    }
    if (overview.bankChange?.status === 'verifying') {
      setChangeOpen(true);
      return;
    }
    if (overview.bank?.status === 'verified') setOpen(true);
    else setBankOpen(true);
  }, [request, overview, snapshot.error]);
  return (
    <WalletHistoryPanel label="Withdrawals">
      <WalletWithdrawalHeading
        minimum={overview ? formatNaira(overview.minimumKobo) : undefined}
        daily={overview ? formatNaira(overview.dailyLimitKobo) : undefined}
      />
      {cancelNotice && (
        <Toast tone="success" emphasis onClose={() => setCancelNotice('')}>
          {cancelNotice}
        </Toast>
      )}
      {snapshot.error && (
        <Toast tone="error" emphasis onClose={() => snapshot.reload()}>
          Withdrawal details could not be refreshed.{' '}
          <Button variant="ghost" onClick={snapshot.reload}>
            Retry
          </Button>
        </Toast>
      )}
      {overview && (
        <div className="agn-wallet-withdraw-copy">
          <p>
            Available from bank funding:{' '}
            <strong>{formatNaira(overview.automaticAvailableKobo)}</strong>.
            Card-funded and unclassified funds require review.
          </p>
        </div>
      )}
      {overview && !overview.enabled && (
        <p role="status" className="agn-wallet-pause">
          New withdrawals are temporarily unavailable. Existing requests
          continue processing.
        </p>
      )}
      <WalletTable
        label="Withdrawal history"
        columns={['Date', 'Amount', 'Fees and levy', 'Status', 'Action']}
      >
        {!history ? (
          <tr>
            <td colSpan={5}>Loading withdrawals...</td>
          </tr>
        ) : !history.items.length ? (
          <tr>
            <td colSpan={5}>No withdrawal requests yet.</td>
          </tr>
        ) : (
          history.items.map((item) => (
            <tr key={item.id}>
              <td>
                {new Date(item.createdAt).toLocaleDateString('en-NG', {
                  timeZone: 'Africa/Lagos',
                })}
              </td>
              <td>{formatNaira(item.amountKobo)}</td>
              <td>
                {formatNaira(
                  item.settledFeeKobo ?? item.feeKobo + item.levyKobo,
                )}
              </td>
              <td>
                <WalletTag
                  compact
                  tone={
                    lapsedDraft(item)
                      ? 'muted'
                      : item.status === 'success'
                        ? 'success'
                        : item.processingIssue === 'provider_account'
                          ? 'danger'
                          : [
                                'failed',
                                'reversed',
                                'rejected',
                                'cancelled',
                              ].includes(item.status)
                            ? 'danger'
                            : 'warning'
                  }
                  onClick={() => {
                    setReceipt(item);
                    setQuote(undefined);
                    setOpen(true);
                  }}
                >
                  {item.processingIssue === 'provider_account'
                    ? 'Payment service unavailable'
                    : lapsedDraft(item)
                      ? 'Not completed: nothing taken'
                      : labels[item.status]}
                </WalletTag>
              </td>
              <td>
                {canCancelWithdrawal(item.status) && !lapsedDraft(item) ? (
                  <Button
                    variant="danger"
                    size="small"
                    onClick={() => {
                      setMessage('');
                      setCancelTarget(item);
                    }}
                  >
                    Cancel
                  </Button>
                ) : (
                  <span aria-label="No cancellation available">—</span>
                )}
              </td>
            </tr>
          ))
        )}
      </WalletTable>
      <WalletPagination
        page={pages.length}
        size={10}
        hasNext={!!history?.nextCursor}
        onPrevious={() =>
          setPages((current) =>
            current.length > 1 ? current.slice(0, -1) : current,
          )
        }
        onNext={() => {
          if (history?.nextCursor)
            setPages((current) => [
              ...current,
              history.nextCursor ?? undefined,
            ]);
        }}
      />
      <Dialog
        open={bankOpen}
        title="Verify your withdrawal bank"
        onClose={() => {
          if (!busy) {
            setBankOpen(false);
            setBvn('');
            setMessage('');
          }
        }}
      >
        <BuyerStack>
          {message && (
            <Toast tone="error" emphasis onClose={() => setMessage('')}>
              {message}
            </Toast>
          )}
          {overview?.bank ? (
            <>
              <p>
                <strong>{overview.bank.accountName}</strong> ·{' '}
                {overview.bank.bankName} · Account ending{' '}
                <strong>{overview.bank.accountLast4}</strong>
              </p>
              <p>
                {overview.bank.status === 'pending'
                  ? 'Your BVN and bank verification is pending. This page updates automatically.'
                  : overview.bank.status === 'verified'
                    ? 'Your bank account is verified and ready for withdrawals.'
                    : 'Verification was not successful. Contact support before trying another account.'}
              </p>
              <Button variant="secondary" onClick={snapshot.reload}>
                Check verification
              </Button>
              {overview.bank.status === 'verified' && (
                <Button
                  onClick={() => {
                    setBankOpen(false);
                    setOpen(true);
                  }}
                >
                  Continue to withdrawal
                </Button>
              )}
              {overview.bank.status === 'pending' && (
                <Button
                  variant="ghost"
                  busy={busy}
                  onClick={() =>
                    void action(async () => {
                      await clientCall((client) => client.retryBank());
                      snapshot.reload();
                    })
                  }
                >
                  Retry verification request
                </Button>
              )}
            </>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void action(async () => {
                  await clientCall((client) =>
                    client.verifyBank({
                      bankCode,
                      accountNumber,
                      bvn,
                      firstName,
                      lastName,
                      consent: true,
                    }),
                  );
                  setBvn('');
                  snapshot.reload();
                });
              }}
            >
              <BuyerStack>
                <Input
                  label="First name on your BVN"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  required
                />
                <Input
                  label="Last name on your BVN"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  required
                />
                {bankOpen && (
                  <WithdrawalBankPicker
                    value={bankCode}
                    onChange={setBankCode}
                    disabled={busy}
                  />
                )}
                <Input
                  label="Account number"
                  inputMode="numeric"
                  pattern="[0-9]{10}"
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) =>
                    setAccountNumber(e.target.value.replace(/\D/g, ''))
                  }
                  required
                />
                <PasswordInput
                  label="BVN"
                  inputMode="numeric"
                  pattern="[0-9]{11}"
                  maxLength={11}
                  value={bvn}
                  onChange={(e) => setBvn(e.target.value.replace(/\D/g, ''))}
                  required
                  autoComplete="off"
                />
                <label>
                  <input
                    type="checkbox"
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                    required
                  />{' '}
                  I agree to share these details with Paystack to verify my
                  identity and bank ownership.{' '}
                  <a href="/privacy-policy">Privacy policy</a>
                </label>
                <Button
                  type="submit"
                  busy={busy}
                  disabled={
                    !consent ||
                    !bankCode ||
                    bvn.length !== 11 ||
                    accountNumber.length !== 10
                  }
                >
                  Verify BVN and bank account
                </Button>
              </BuyerStack>
            </form>
          )}
        </BuyerStack>
      </Dialog>
      <Dialog
        open={open}
        title="Withdraw to your bank"
        onClose={() => {
          if (!busy) {
            setOpen(false);
            setPassword('');
            setCode('');
            setMessage('');
          }
        }}
      >
        <BuyerStack>
          {message && (
            <Toast tone="error" emphasis onClose={() => setMessage('')}>
              {message}
              {inProgress && (
                <Button variant="ghost" size="small" onClick={showUnfinished}>
                  View it
                </Button>
              )}
            </Toast>
          )}
          {receipt && receipt.status !== 'draft' ? (
            <Toast
              emphasis
              tone={
                receipt.processingIssue === 'provider_account'
                  ? 'error'
                  : receipt.status === 'success'
                    ? 'success'
                    : receipt.status === 'cancelled'
                      ? 'info'
                      : ['failed', 'rejected', 'reversed'].includes(
                            receipt.status,
                          )
                        ? 'error'
                        : 'info'
              }
              onClose={() => setOpen(false)}
            >
              {receipt.processingIssue === 'provider_account'
                ? 'The payment service cannot send this withdrawal because GiddyDeal transfer access needs setup. Your funds remain reserved. You do not need to submit another request. Contact support for an update.'
                : receipt.status === 'review'
                  ? WITHDRAWAL_REVIEW_MESSAGE
                  : receipt.status === 'cancelled'
                    ? 'You cancelled this withdrawal before approval. Any reserved funds are available in your wallet again. No withdrawal fees were charged.'
                    : receipt.status === 'success'
                      ? 'Your withdrawal was sent. Your bank may take longer to display the credit.'
                      : ['failed', 'reversed', 'rejected'].includes(
                            receipt.status,
                          )
                        ? 'This withdrawal did not complete. Check your Wallet for returned funds and any retained provider charges.'
                        : 'Your withdrawal is processing or awaiting reconciliation. You do not need to submit another request. Contact support if it remains pending.'}
            </Toast>
          ) : receipt ? (
            <>
              <p>
                {factorStep
                  ? 'Email confirmed. Enter your authenticator or recovery code to confirm this withdrawal.'
                  : 'Enter the six-digit code sent to your verified email. It is valid for five minutes and confirms this withdrawal only.'}
              </p>
              <MoneyLine
                label="Total wallet deduction"
                value={formatNaira(receipt.totalKobo)}
                total
              />
              {factorStep ? (
                <TwoFactorInput
                  value={factor}
                  onChange={setFactor}
                  disabled={busy}
                />
              ) : (
                <OtpInput
                  label="Withdrawal email code"
                  value={code}
                  onValueChange={setCode}
                  disabled={busy}
                />
              )}
              <Button
                busy={busy}
                disabled={code.length !== 6}
                onClick={() =>
                  void action(async () => {
                    received(
                      await clientCall((client) =>
                        client.confirm({
                          id: receipt.id,
                          code,
                          ...(factorStep ? { factor } : {}),
                        }),
                      ),
                    );
                    setCode('');
                  })
                }
              >
                Confirm withdrawal {formatNaira(receipt.amountKobo)}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setReceipt(undefined);
                  setQuote(undefined);
                  setCode('');
                  resetRequest();
                }}
              >
                Start a new withdrawal
              </Button>
            </>
          ) : (
            <>
              <BuyerRow>
                <p>
                  <strong>{overview?.bank?.accountName}</strong> ·{' '}
                  {overview?.bank?.bankName} · Account ending{' '}
                  <strong>{overview?.bank?.accountLast4}</strong>
                </p>
                <Button
                  size="small"
                  onClick={() => {
                    setOpen(false);
                    setMessage('');
                    setPassword('');
                    setQuote(undefined);
                    setChangeOpen(true);
                  }}
                >
                  Change account
                </Button>
              </BuyerRow>
              <NairaInput
                label="Amount your bank receives"
                prefix="₦"
                digitsOnly
                onAmountChange={(value) => {
                  setAmount(value);
                  setQuote(undefined);
                  resetRequest();
                }}
                disabled={busy || !overview?.enabled || snapshot.error}
              />
              <Button
                variant="primary"
                busy={busy}
                disabled={
                  !amount ||
                  amount < (overview?.minimumKobo ?? 0) ||
                  !overview?.enabled ||
                  snapshot.error
                }
                onClick={() =>
                  void action(async () => {
                    setQuote(undefined);
                    if (amount)
                      setQuote(
                        await clientCall((client) => client.quote(amount)),
                      );
                  })
                }
              >
                Show withdrawal fees
              </Button>
              {quote && (
                <>
                  <MoneyLine
                    label="Your bank receives"
                    value={formatNaira(quote.amountKobo)}
                  />
                  <MoneyLine
                    label="Transfer fee"
                    value={formatNaira(quote.feeKobo)}
                  />
                  <MoneyLine
                    label="Applicable levy"
                    value={formatNaira(quote.levyKobo)}
                  />
                  <MoneyLine
                    label="Total wallet deduction"
                    value={formatNaira(quote.totalKobo)}
                    total
                  />
                  {overview &&
                    quote.totalKobo > overview.automaticAvailableKobo && (
                      <p>
                        This request includes funds that need review before
                        payment.
                      </p>
                    )}
                  <PasswordInput
                    label="Confirm your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    disabled={busy}
                  />
                  <Button
                    busy={busy}
                    disabled={!password || !overview?.enabled || snapshot.error}
                    onClick={() =>
                      void action(async () => {
                        if (!overview?.bank) return;
                        requestKey.current ??= savedWithdrawalKey(
                          storage(),
                          tokens?.user.id ?? '',
                          {
                            bankId: overview.bank.id,
                            amountKobo: quote.amountKobo,
                          },
                        );
                        const value = await clientCall((client) =>
                          client.start({
                            bankId: overview.bank?.id ?? '',
                            amountKobo: quote.amountKobo,
                            acceptedTotalKobo: quote.totalKobo,
                            password,
                            idempotencyKey: requestKey.current ?? '',
                          }),
                        );
                        received(value);
                      })
                    }
                  >
                    Send withdrawal verification code
                  </Button>
                </>
              )}
            </>
          )}
          {receipt && receipt.status !== 'draft' && (
            <Button
              variant="primary"
              onClick={() => {
                setReceipt(undefined);
                setQuote(undefined);
                resetRequest();
                setOpen(false);
              }}
            >
              Back to wallet
            </Button>
          )}
          <p>
            Transfers normally process quickly, but bank arrival is not
            guaranteed to be instant.
          </p>
        </BuyerStack>
      </Dialog>
      {(changeOpen || changeMounted.current) && (
        <WalletBankChange
          open={changeOpen}
          onClose={() => setChangeOpen(false)}
          initialId={overview?.bankChange?.id}
          onUpdated={snapshot.reload}
        />
      )}
      <Dialog
        open={!!cancelTarget}
        title="Cancel withdrawal?"
        onClose={() => {
          if (!busy) {
            setCancelTarget(undefined);
            setMessage('');
          }
        }}
      >
        <BuyerStack>
          {message && (
            <Toast tone="error" emphasis onClose={() => setMessage('')}>
              {message}
            </Toast>
          )}
          <p>
            Cancel the withdrawal of{' '}
            <strong>
              {cancelTarget ? formatNaira(cancelTarget.amountKobo) : ''}
            </strong>
            ? Any reserved funds will return to your available balance. No
            cancellation fee applies.
          </p>
          <Button
            variant="danger"
            busy={busy}
            onClick={() =>
              void action(async () => {
                if (!cancelTarget) return;
                received(
                  await clientCall((client) => client.cancel(cancelTarget.id)),
                );
                setCancelTarget(undefined);
                setCancelNotice(
                  'Withdrawal cancelled. Any reserved funds are available again. No fees were charged.',
                );
                window.dispatchEvent(
                  new Event('auction-ng-notifications-change'),
                );
              }, 'This withdrawal has already been approved or closed and can no longer be cancelled. Refresh its status before trying again.')
            }
          >
            Cancel withdrawal
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setCancelTarget(undefined);
              setMessage('');
            }}
          >
            Keep withdrawal
          </Button>
        </BuyerStack>
      </Dialog>
    </WalletHistoryPanel>
  );
}
