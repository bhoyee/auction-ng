import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import {
  createWalletClient,
  createPaymentClient,
} from '@auction-ng/api-client';
import { createWalletControlsClient } from '@auction-ng/api-client/wallet-controls';
import {
  formatNaira,
  cardFundingInputSchema,
  transferFundingInputSchema,
  type CardFundingInput,
} from '@auction-ng/shared';
import { parseNairaInput } from '@auction-ng/ui/presentation';
import {
  Page,
  Private,
  Notice,
  Loading,
  Pagination,
} from '../components/ui/page';
import { Body, Button, Input, Tabs, Dialog } from '../components/ui/controls';
import { n } from '../components/ui/native-styles';
import { PaymentMethodPicker } from '../components/ui/payment-method-picker';
import {
  WalletReview,
  walletReviewStyles as wr,
} from '../components/ui/wallet-review';
import { useSession } from '../lib/session';
import { useWalletFrozen, WalletHoldNotice } from '../components/wallet-hold';
import { WALLET_ON_HOLD_NOTICE } from '@auction-ng/shared/wallet-status';
import { useLiveRead } from '../lib/live-read';
import { useCommand } from '../lib/command';
import { apiUrl } from '../lib/config';
import {
  CHECKOUT_CANCEL_FAILED,
  CHECKOUT_CHECK_FAILED,
  CHECKOUT_RETURN_URL,
  checkoutResult,
  checkoutWasCancelled,
  type CheckoutResult,
} from '../lib/checkout-result';
type Quote = {
  amountKobo: number;
  feeKobo: number;
  creditKobo: number;
  feePolicy: string;
};
export default function WalletScreen() {
  const { manager, session, online } = useSession();
  const router = useRouter();
  // Paystack hands the phone back as giddydeal://wallet?payment=… (2026-12-12).
  const returned = useLocalSearchParams<{
    payment?: string;
    kind?: string;
    cancelled?: string;
  }>();
  const frozen = useWalletFrozen();
  const [amount, setAmount] = useState(''),
    [method, setMethod] = useState('local_card'),
    [quote, setQuote] = useState<Quote>(),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [tab, setTab] = useState('Funding history'),
    [cursor, setCursor] = useState<string>(),
    [history, setHistory] = useState<(string | undefined)[]>([]),
    [result, setResult] = useState<CheckoutResult>(),
    [checking, setChecking] = useState('');
  // Checkouts this screen is already checking, so the app link Paystack
  // returns doesn't trigger a second check of the same payment.
  const handled = useRef(new Set<string>());
  const balance = useLiveRead(
    () => manager.run((c) => createWalletClient(apiUrl, c).getBalance()),
    [session?.user.id],
    5000,
  );
  const controls = useLiveRead(
    () => manager.run((c) => createWalletControlsClient(apiUrl, c).get()),
    [session?.user.id],
    5000,
  );
  const funding = useLiveRead(
    () =>
      manager.run((c) =>
        createPaymentClient(apiUrl, c).getHistory({ limit: 10, cursor }),
      ),
    [cursor, session?.user.id],
    5000,
    tab === 'Funding history',
  );
  const activity = useLiveRead(
    () =>
      manager.run((c) =>
        createWalletClient(apiUrl, c).getHistory({ limit: 10, cursor }),
      ),
    [cursor, session?.user.id],
    5000,
    tab === 'Wallet activity',
  );
  const card = useCommand('fund.card', cardFundingInputSchema),
    transfer = useCommand('fund.transfer', transferFundingInputSchema);
  const pending = method === 'bank_transfer' ? transfer.pending : card.pending;
  async function showFees() {
    const kobo = parseNairaInput(amount);
    if (!kobo || !online) return;
    setBusy(true);
    setError('');
    try {
      const value = await manager.run<Quote>((c) =>
        method === 'bank_transfer'
          ? createPaymentClient(apiUrl, c).quoteTransfer(kobo)
          : createPaymentClient(apiUrl, c).quoteCard(
              kobo,
              method === 'international_card' ? 'international' : 'local',
            ),
      );
      setQuote(value);
      setOpen(true);
    } catch {
      setError('Fees could not be loaded. Check your connection and retry.');
    } finally {
      setBusy(false);
    }
  }
  /**
   * Asks the API (which asks Paystack) how a top-up went and says so in a
   * pop-up. `cancel` first closes a checkout the buyer cancelled on Paystack.
   */
  async function check(
    paymentId: string,
    transferCheckout: boolean,
    creditKobo: number | undefined,
    cancel = false,
  ) {
    if (cancel)
      await manager
        .run((c) => createPaymentClient(apiUrl, c).cancelCheckout(paymentId))
        .catch(() => undefined);
    try {
      const status = await manager.run((c) =>
        transferCheckout
          ? createPaymentClient(apiUrl, c).confirmTransfer(paymentId)
          : createPaymentClient(apiUrl, c).confirmCard(paymentId),
      );
      setResult(checkoutResult(status.status, creditKobo));
    } catch {
      setResult(CHECKOUT_CHECK_FAILED);
    } finally {
      funding.refresh();
      balance.refresh();
    }
  }
  useEffect(() => {
    const id = returned.payment;
    if (!id || !session || handled.current.has(id)) return;
    handled.current.add(id);
    const item = funding.data?.items.find((row) => row.id === id);
    void check(
      id,
      returned.kind === 'wallet_transfer',
      item?.creditKobo,
      returned.cancelled === '1',
    ).finally(() =>
      router.setParams({
        payment: undefined,
        kind: undefined,
        cancelled: undefined,
      }),
    );
    // Runs once per returned payment; check reads the latest state itself.
  }, [returned.payment, session?.user.id]);
  async function fund() {
    if (busy || !quote) return;
    setBusy(true);
    setError('');
    let checkout: {
      authorizationUrl: string;
      paymentId: string;
      creditKobo: number;
    };
    try {
      if (method === 'bank_transfer') {
        const input = await transfer.begin({
          amountKobo: quote.amountKobo,
          feePolicy: 'paystack-transfer-v1',
          acceptedFeeKobo: quote.feeKobo,
          acceptedCreditKobo: quote.creditKobo,
          consent: true,
          idempotencyKey: Crypto.randomUUID(),
        });
        checkout = await manager.run((c) =>
          createPaymentClient(apiUrl, c).initializeTransfer(input),
        );
        await transfer.complete();
      } else {
        const input = await card.begin({
          amountKobo: quote.amountKobo,
          cardType: method === 'international_card' ? 'international' : 'local',
          feePolicy: quote.feePolicy as CardFundingInput['feePolicy'],
          acceptedFeeKobo: quote.feeKobo,
          acceptedCreditKobo: quote.creditKobo,
          consent: true,
          idempotencyKey: Crypto.randomUUID(),
        });
        checkout = await manager.run((c) =>
          createPaymentClient(apiUrl, c).initializeCard(input),
        );
        await card.complete();
      }
      const url = new URL(checkout.authorizationUrl);
      if (url.protocol !== 'https:' || url.hostname !== 'checkout.paystack.com')
        throw Error('Invalid checkout address');
      handled.current.add(checkout.paymentId);
      setOpen(false);
      // An auth session closes by itself when Paystack's return or Cancel
      // opens giddydeal://wallet, and also comes back if the buyer closes it.
      const back = await WebBrowser.openAuthSessionAsync(
        url.href,
        CHECKOUT_RETURN_URL,
      );
      await check(
        checkout.paymentId,
        method === 'bank_transfer',
        checkout.creditKobo,
        back.type === 'success' && checkoutWasCancelled(back.url),
      );
    } catch {
      setError(
        'Checkout could not be started. Retry the saved request or check Funding history.',
      );
    } finally {
      setBusy(false);
    }
  }
  const page = tab === 'Funding history' ? funding.data : activity.data;
  return (
    <Page title="Your wallet">
      <Private>
        <Notice
          message={error || balance.error}
          onClose={() => {
            setError('');
            balance.refresh();
          }}
        />
        {frozen && <WalletHoldNotice message={WALLET_ON_HOLD_NOTICE} />}
        <View style={[n.surface, n.shade]}>
          <View style={n.between}>
            <Body tone="secondary">Available balance</Body>
            <Button
              size="small"
              disabled={frozen || !controls.data?.withdrawalsEnabled}
              onPress={() => router.push('/withdraw')}
            >
              Withdraw
            </Button>
          </View>
          <Body style={n.price}>
            {balance.data
              ? formatNaira(balance.data.availableKobo)
              : 'Checking balance'}
          </Body>
          <View style={n.warning}>
            <Body tone="secondary" style={n.bold}>
              Reserved for bids:{' '}
              {balance.data ? formatNaira(balance.data.heldKobo) : 'Checking'}
            </Body>
          </View>
          <Body tone="fine">
            Total wallet:{' '}
            {balance.data ? formatNaira(balance.data.totalKobo) : 'Checking'}
          </Body>
        </View>
        <View style={n.surface}>
          <Body tone="section">Add funds</Body>
          {!controls.data?.depositsEnabled && (
            <Notice
              tone="warning"
              message={
                controls.error
                  ? 'Deposit availability could not be checked. Retry before paying.'
                  : 'New deposits are paused.'
              }
            />
          )}
          <Input
            label="Amount to fund (NGN)"
            prefix="₦"
            value={amount}
            onChangeText={(text) => {
              setAmount(text.replace(/[^0-9.]/g, ''));
              setQuote(undefined);
            }}
            keyboardType="decimal-pad"
          />
          <PaymentMethodPicker
            value={method}
            disabled={busy}
            onChange={(value) => {
              setMethod(value);
              setQuote(undefined);
            }}
          />
          <Button
            busy={busy}
            disabled={!online || !controls.data?.depositsEnabled}
            onPress={() => void showFees()}
          >
            Show fee and wallet credit
          </Button>
          {pending && (
            <Button
              onPress={() => {
                setQuote({
                  amountKobo: pending.amountKobo,
                  feeKobo: pending.acceptedFeeKobo,
                  creditKobo: pending.acceptedCreditKobo,
                  feePolicy: pending.feePolicy,
                });
                setOpen(true);
              }}
            >
              Review saved funding request
            </Button>
          )}
        </View>
        <Body tone="section">Transactions</Body>
        <Tabs
          label="Wallet transactions"
          items={['Funding history', 'Wallet activity'].map((value) => ({
            label: value,
            value,
            panel: null,
          }))}
          value={tab}
          onChange={(value) => {
            setTab(value);
            setCursor(undefined);
            setHistory([]);
          }}
        />
        <Notice
          message={
            tab === 'Funding history'
              ? funding.error && `Funding history: ${funding.error}`
              : activity.error && `Wallet activity: ${activity.error}`
          }
          onClose={() => {
            funding.refresh();
            activity.refresh();
          }}
        />
        {!page && !error && <Loading />}
        {tab === 'Funding history'
          ? funding.data?.items.map((item) => (
              <View key={item.id} style={n.surface}>
                <View style={n.between}>
                  <Body style={n.bold}>{formatNaira(item.creditKobo)}</Body>
                  <View style={n.badge}>
                    <Body tone="fine">{item.status}</Body>
                  </View>
                </View>
                <Body tone="secondary">
                  {item.fundingMethod.replaceAll('_', ' ')} -{' '}
                  {new Date(item.createdAt).toLocaleDateString('en-NG')}
                </Body>
                <Body tone="fine">
                  Paid {formatNaira(item.transferKobo)}; processing fee{' '}
                  {formatNaira(item.feeKobo)}
                </Body>
                {item.status === 'pending' && (
                  <View style={n.row}>
                    <Button
                      size="small"
                      busy={checking === item.id}
                      disabled={!!checking}
                      onPress={() => {
                        setChecking(item.id);
                        void check(
                          item.id,
                          item.fundingMethod === 'checkout_transfer',
                          item.creditKobo,
                        ).finally(() => setChecking(''));
                      }}
                    >
                      Check status
                    </Button>
                    <Button
                      size="small"
                      variant="danger"
                      disabled={!!checking}
                      onPress={() => {
                        setChecking(item.id);
                        void manager
                          .run((c) =>
                            createPaymentClient(apiUrl, c).cancelCheckout(
                              item.id,
                            ),
                          )
                          .then(() =>
                            setResult(
                              checkoutResult('cancelled', item.creditKobo),
                            ),
                          )
                          .catch(() => setResult(CHECKOUT_CANCEL_FAILED))
                          .finally(() => {
                            setChecking('');
                            funding.refresh();
                          });
                      }}
                    >
                      Cancel checkout
                    </Button>
                  </View>
                )}
              </View>
            ))
          : activity.data?.items.map((item) => (
              <View key={item.id} style={n.surface}>
                <View style={n.between}>
                  <Body tone="secondary">
                    {item.purpose === 'bid_cancellation'
                      ? 'Bid cancellation fee'
                      : item.operation.replaceAll('_', ' ')}
                  </Body>
                  <Body style={n.bold}>{formatNaira(item.amountKobo)}</Body>
                </View>
                <Body tone="fine">
                  {new Date(item.createdAt).toLocaleString('en-NG', {
                    timeZone: 'Africa/Lagos',
                  })}{' '}
                  WAT
                </Body>
              </View>
            ))}
        {page?.items.length === 0 && <Body>No transactions yet.</Body>}
        <Pagination
          previous={
            history.length
              ? () => {
                  setCursor(history.at(-1));
                  setHistory((h) => h.slice(0, -1));
                }
              : undefined
          }
          next={
            page?.nextCursor
              ? () => {
                  setHistory((h) => [...h, cursor]);
                  setCursor(page.nextCursor ?? undefined);
                }
              : undefined
          }
        />
        <Dialog
          open={!!result}
          title={result?.title ?? ''}
          onClose={() => setResult(undefined)}
          footer={
            <Button fullWidth onPress={() => setResult(undefined)}>
              OK
            </Button>
          }
        >
          <Body>{result?.message ?? ''}</Body>
        </Dialog>
        <Dialog
          open={open}
          title="Review wallet funding"
          presentation="sheet"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
          footer={
            <View style={wr.footer}>
              <Button
                fullWidth
                busy={busy}
                disabled={!online}
                onPress={() => void fund()}
              >
                {pending ? 'Retry same checkout' : 'Continue to secure payment'}
              </Button>
              <Button
                fullWidth
                variant="secondary"
                disabled={busy}
                onPress={() => setOpen(false)}
              >
                Back to wallet
              </Button>
            </View>
          }
        >
          <View style={wr.content}>
            <Notice message={error} />
            <Body style={n.bold}>
              {method === 'bank_transfer'
                ? 'One-time bank transfer'
                : method === 'international_card'
                  ? 'International card'
                  : 'Nigerian card'}
            </Body>
            <WalletReview
              credit
              rows={[
                {
                  label: 'Amount you pay',
                  amountKobo: pending?.amountKobo ?? quote?.amountKobo ?? 0,
                },
                {
                  label: 'Processing fee',
                  amountKobo: pending?.acceptedFeeKobo ?? quote?.feeKobo ?? 0,
                },
              ]}
              totalLabel="Added to your wallet"
              totalKobo={pending?.acceptedCreditKobo ?? quote?.creditKobo ?? 0}
            />
            <Body tone="fine">
              The processing fee is included in the amount you pay. Your wallet
              is credited after payment is confirmed.
            </Body>
          </View>
        </Dialog>
      </Private>
    </Page>
  );
}
