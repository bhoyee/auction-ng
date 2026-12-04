'use client';
import { useEffect, useRef, useState } from 'react';
import { createPurchaseClient } from '@auction-ng/api-client/purchases';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  needsPurchaseUnlock,
  PurchaseUnlockCancelledError,
  withPurchaseUnlock,
} from '../lib/purchase-unlock';
import {
  calculateFixedPrice,
  quotePurchasePayment,
  purchaseInputSchema,
  type PurchaseInput,
  type PurchaseStatus,
} from '@auction-ng/shared';
import { formatNaira } from '@auction-ng/shared/money';
import {
  PurchasePanel,
  PurchaseTotal,
} from '@auction-ng/ui/web/purchase-panel';
import { Button } from '@auction-ng/ui/web/button';
import { Toast } from '@auction-ng/ui/web/toast';
import { BuyerLink } from '@auction-ng/ui/web/buyer';
import { Countdown } from '@auction-ng/ui/web/auction';
import { InstantOfferBanner } from '@auction-ng/ui/web/lot-detail';
import { apiUrl, useBuyer } from '../lib/session';
import { useWalletFrozen } from '../lib/wallet-status';
import { WALLET_ON_HOLD_SHORT } from '@auction-ng/shared/wallet-status';
import { useOnline } from '../lib/network';
import { useServerClock } from '../lib/server-clock';

export function InstantPurchase({
  lotId,
  priceKobo,
  endsAt,
  compact = false,
  auctionClosed = false,
  paused = false,
}: {
  lotId: string;
  priceKobo: number;
  endsAt: string;
  compact?: boolean;
  auctionClosed?: boolean;
  paused?: boolean;
}) {
  const session = useBuyer();
  const walletFrozen = useWalletFrozen();
  // Opened from an Instant Win card (?buy=1): bring the Buy Now panel into
  // view once it renders, so the full total is the next thing the buyer sees.
  const broughtIntoView = useRef(false);
  useEffect(() => {
    if (
      broughtIntoView.current ||
      !new URLSearchParams(window.location.search).has('buy')
    )
      return;
    const panel = document.getElementById('buy-now');
    if (!panel) return;
    broughtIntoView.current = true;
    panel.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
    });
  });
  const online = useOnline();
  const now = useServerClock();
  const [method, setMethod] = useState<PurchaseInput['method']>('wallet');
  const [snapshot, setSnapshot] = useState<{
    owner: string;
    value: PurchaseStatus;
  }>();
  const purchase =
    snapshot?.owner === session.tokens?.user.id &&
    snapshot?.value.lotId === lotId
      ? snapshot.value
      : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{
    owner: string;
    tone: 'success' | 'error' | 'info';
    message: string;
  }>();
  const lastOutcome = useRef('');
  useEffect(() => {
    if (!purchase || !session.tokens) return;
    const key = `${session.tokens.user.id}:${purchase.id}:${purchase.status}:${purchase.fundsCredited}`;
    if (lastOutcome.current === key) return;
    lastOutcome.current = key;
    const owner = session.tokens.user.id;
    if (purchase.status === 'paid') {
      setNotice({
        owner,
        tone: 'success',
        message:
          'Purchase successful. Your receipt and pickup details are ready. Open Awaiting pickup to view your order.',
      });
      window.dispatchEvent(new Event('auction-ng-wallet-change'));
      window.dispatchEvent(new Event('auction-ng-notifications-change'));
    } else if (purchase.status === 'pending') {
      setNotice({
        owner,
        tone: 'info',
        message:
          'Your item is reserved. Payment is still pending; complete secure payment before the reservation expires.',
      });
    } else {
      setNotice({
        owner,
        tone: purchase.fundsCredited ? 'info' : 'error',
        message: purchase.fundsCredited
          ? 'Payment received into your wallet. This reservation ended, so the item was not purchased.'
          : 'This reservation has ended. The item was not purchased. Any payment verified afterwards goes to your wallet.',
      });
      if (purchase.fundsCredited)
        window.dispatchEvent(new Event('auction-ng-wallet-change'));
    }
  }, [purchase, session.tokens]);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (
      compact &&
      session.tokens &&
      new URLSearchParams(window.location.search).get('buy') === '1'
    )
      setExpanded(true);
  }, [compact, session.tokens]);
  const terminal = useRef(false);
  const attempt = useRef<{ input: PurchaseInput; id?: string } | undefined>(
    undefined,
  );
  const storageKey = `auction-ng-purchase:${session.tokens?.user.id ?? 'guest'}:${lotId}`;
  const credentials = useRef(session);
  credentials.current = session;
  const quote = calculateFixedPrice(priceKobo);
  const external =
    method === 'wallet'
      ? { amountKobo: quote.totalKobo, feeKobo: 0 }
      : quotePurchasePayment(quote.totalKobo, method);
  function client() {
    const current = credentials.current;
    if (!current.tokens) throw new Error('Sign in again.');
    return createPurchaseClient(apiUrl, {
      accessToken: current.tokens.accessToken,
      deviceId: current.deviceId,
    });
  }
  useEffect(() => {
    attempt.current = undefined;
    terminal.current = false;
    setSnapshot(undefined);
    setError('');
    setNotice(undefined);
    lastOutcome.current = '';
    if (!session.tokens) return;
    const ownerId = session.tokens.user.id;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as { input?: unknown; id?: unknown };
        const parsed = purchaseInputSchema.safeParse(saved.input);
        if (parsed.success) {
          attempt.current = {
            input: parsed.data,
            ...(typeof saved.id === 'string' ? { id: saved.id } : {}),
          };
          setMethod(parsed.data.method);
        }
      }
    } catch {
      /* Keep retries in memory if storage is unavailable. */
    }
    let active = true;
    const refresh = async () => {
      if (
        !active ||
        terminal.current ||
        document.hidden ||
        !navigator.onLine ||
        !attempt.current?.id
      )
        return;
      try {
        const state = await client().get(attempt.current.id);
        if (active) {
          terminal.current = state.status !== 'pending';
          setSnapshot({ owner: ownerId, value: state });
        }
      } catch {
        /* Keep the reservation and offer an explicit status retry. */
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [session.tokens?.user.id, storageKey]);
  const saveAttempt = () => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(attempt.current));
    } catch {
      /* The current request remains stable in memory. */
    }
  };
  const run = async (action: 'start' | 'confirm' | 'cancel') => {
    const owner = session.tokens?.user.id;
    if (!owner) return;
    setBusy(true);
    setError('');
    try {
      let value: PurchaseStatus;
      if (action === 'start') {
        if (!attempt.current) {
          attempt.current = {
            input: {
              idempotencyKey: crypto.randomUUID(),
              method,
              acceptedPriceKobo: quote.priceKobo,
              acceptedTaxKobo: quote.taxKobo,
              acceptedProcessingFeeKobo: external.feeKobo,
              acceptedTotalKobo: external.amountKobo,
            },
          };
          saveAttempt();
        }
        const input = attempt.current.input;
        value = await withPurchaseUnlock(() => client().start(lotId, input));
        attempt.current.id = value.id;
        saveAttempt();
      } else {
        const id = attempt.current?.id;
        if (!id) throw new Error('Check the existing request first.');
        value =
          action === 'confirm'
            ? await client().confirm(id)
            : await client().cancel(id);
      }
      if (credentials.current.tokens?.user.id !== owner) return;
      setSnapshot({ owner, value });
      terminal.current = value.status !== 'pending';
    } catch (cause) {
      if (credentials.current.tokens?.user.id !== owner) return;
      if (
        action === 'start' &&
        cause instanceof ApiError &&
        cause.status === 422
      ) {
        // This response proves the wallet debit rolled back and the reservation was cancelled.
        attempt.current = undefined;
        try {
          sessionStorage.removeItem(storageKey);
        } catch {
          /* Keep the retry state in memory. */
        }
      }
      setError(
        cause instanceof PurchaseUnlockCancelledError ||
          needsPurchaseUnlock(cause)
          ? 'Confirm it’s you to buy this item. Nothing was reserved or charged.'
          : cause instanceof ApiError && cause.status === 409
            ? 'The item may be reserved, sold or have a changed price. Check the request before starting again.'
            : cause instanceof ApiError && cause.status === 422
              ? 'Your available wallet funds are too low. Check your wallet or choose card or transfer.'
              : 'We could not confirm this request. Retry the same request or check payment status; do not pay again.',
      );
    } finally {
      setBusy(false);
    }
  };
  const feedback = (error ||
    (notice && notice.owner === session.tokens?.user.id)) && (
    <Toast
      floating
      tone={error ? 'error' : notice?.tone}
      onClose={() => {
        setError('');
        setNotice(undefined);
      }}
    >
      {error || notice?.message}
    </Toast>
  );
  if (auctionClosed) return feedback || null;
  if (paused && !purchase)
    return (
      <p
        role="status"
        className="agn-detail-bid-notice agn-detail-bid-notice--strong"
      >
        Buy Now is temporarily paused. Existing payments can still finish within
        their original reservation time.
      </p>
    );
  const ended = now > 0 && now >= Date.parse(endsAt);
  if (compact && !expanded && !purchase)
    return (
      <InstantOfferBanner
        priceKobo={priceKobo}
        endsAt={Date.parse(endsAt)}
        serverNow={now}
        live={online && now > 0}
        action={
          session.tokens ? (
            <Button
              variant="success"
              disabled={!online || ended || !now || walletFrozen}
              onClick={() => setExpanded(true)}
            >
              Buy Now
            </Button>
          ) : (
            <a
              className="agn-button agn-button--success"
              href={`/sign-in?${new URLSearchParams({ next: `/lots/${lotId}?buy=1` })}`}
            >
              Buy Now
            </a>
          )
        }
      />
    );
  return (
    <PurchasePanel>
      {feedback}
      <p>
        Buy at the fixed price without waiting for bidding to end. No buyer
        premium or lot fee.
      </p>
      {!session.tokens ? (
        <>
          <PurchaseTotal
            priceKobo={quote.priceKobo}
            taxKobo={quote.taxKobo}
            feeKobo={0}
            totalKobo={quote.totalKobo}
          />
          <p>
            Card and transfer processing charges are shown after you choose how
            to pay.
          </p>
          <BuyerLink
            href={`/sign-in?${new URLSearchParams({ next: `/lots/${lotId}` })}`}
          >
            Sign in to buy
          </BuyerLink>
        </>
      ) : (
        <>
          {!purchase && (
            <fieldset
              className="agn-purchase-methods"
              disabled={busy || Boolean(attempt.current)}
            >
              <legend>How would you like to pay?</legend>
              {(
                [
                  ['wallet', 'Wallet funds'],
                  ['local_card', 'Nigerian card'],
                  ['international_card', 'International card'],
                  ['bank_transfer', 'Bank transfer'],
                ] as const
              ).map(([value, label]) => (
                <label className="agn-consent" key={value}>
                  <input
                    type="radio"
                    name={`purchase-method-${lotId}`}
                    checked={method === value}
                    onChange={() => setMethod(value)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          <PurchaseTotal
            priceKobo={purchase?.priceKobo ?? quote.priceKobo}
            taxKobo={purchase?.taxKobo ?? quote.taxKobo}
            feeKobo={purchase?.processingFeeKobo ?? external.feeKobo}
            totalKobo={purchase?.amountKobo ?? external.amountKobo}
          />
          {purchase?.status === 'paid' ? (
            <>
              <p role="status">
                Your purchase is paid. The item is yours and bidding has
                stopped.
              </p>
              <BuyerLink href={`/invoices/${purchase.invoiceId}`}>
                View receipt and pickup details
              </BuyerLink>
            </>
          ) : purchase?.status === 'expired' ||
            purchase?.status === 'cancelled' ? (
            <>
              <p role="status">
                This reservation has{' '}
                {purchase.status === 'expired' ? 'expired' : 'been cancelled'}.
                Any verified payment received afterwards is credited to your
                wallet; it will not purchase this item.
              </p>
              <BuyerLink href="/wallet">Check wallet</BuyerLink>
              <Button
                variant="secondary"
                disabled={!online || ended}
                onClick={() => {
                  attempt.current = undefined;
                  terminal.current = false;
                  setSnapshot(undefined);
                  setError('');
                  try {
                    sessionStorage.removeItem(storageKey);
                  } catch {
                    /* Retry remains available in memory. */
                  }
                }}
              >
                Start a new purchase
              </Button>
            </>
          ) : purchase ? (
            <>
              <p>
                Reserved while you pay. Time remaining:{' '}
                <Countdown
                  endsAt={Date.parse(purchase.expiresAt)}
                  serverNow={now}
                  live={online && now > 0}
                  showSeconds
                />
              </p>
              <p>
                The reservation ends after 10 minutes or at the deal deadline,
                whichever is earlier. A payment confirmed later becomes wallet
                credit, not a purchase.
              </p>
              {purchase.authorizationUrl && (
                <a
                  className="agn-button agn-button--primary"
                  href={purchase.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Continue to secure payment
                </a>
              )}
              <Button
                disabled={busy || !online}
                busy={busy}
                onClick={() => void run('confirm')}
              >
                Check payment status
              </Button>
              <Button
                variant="secondary"
                disabled={busy || !online}
                onClick={() => void run('cancel')}
              >
                Cancel reservation
              </Button>
            </>
          ) : (
            <>
              {walletFrozen && !attempt.current && (
                <p
                  role="status"
                  className="agn-detail-bid-notice agn-detail-bid-notice--strong agn-detail-bid-notice--hold"
                >
                  {WALLET_ON_HOLD_SHORT}{' '}
                  <a href="/customer-service">Contact support</a>
                </p>
              )}
              <Button
                variant="success"
                busy={busy}
                disabled={
                  busy ||
                  !online ||
                  ended ||
                  !now ||
                  (walletFrozen && !attempt.current)
                }
                onClick={() => void run('start')}
              >
                {attempt.current
                  ? 'Check existing purchase request'
                  : method === 'wallet'
                    ? `Buy now ${formatNaira(external.amountKobo)}`
                    : `Reserve and pay ${formatNaira(external.amountKobo)}`}
              </Button>
              <p>
                Pay before the reservation expires. Payments confirmed after
                expiry go to your wallet instead of purchasing the item.
              </p>
            </>
          )}
          {error && (
            <p role="alert" className="agn-field-error">
              {error}
            </p>
          )}
          {!online && (
            <p role="status">
              You are offline. Reconnect before checking or making a payment.
            </p>
          )}
        </>
      )}
    </PurchasePanel>
  );
}
