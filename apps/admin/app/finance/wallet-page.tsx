'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buyerInitials,
  buyerSegmentLabels,
  buyerSegments,
  DEFAULT_FEE_RULES,
  formatNaira,
  WALLET_FREEZE_REASON_MAX,
  WALLET_FREEZE_REASON_MIN,
  type LedgerKind,
  type WalletEntriesQuery,
  type WalletPage as Wallet,
} from '@auction-ng/shared';
import { createLedgerExplorerClient } from '@auction-ng/api-client/ledger-explorer';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { fieldErrors } from '../batches/field-errors';
import { LoadState, useBatchLoad } from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';
import {
  EntryDetail,
  LedgerPager,
  PeriodPicker,
  ReferenceLink,
  Signed,
  TypeBadge,
  TypeChips,
  compact,
  kobo,
  whenShort,
  type PeriodValue,
} from './ledger-ui';

// One buyer's wallet (owner mockup admin-wallet.png, 2026-12-03). Staff with
// wallets.freeze can freeze and unfreeze it (part 2, 2026-12-04); corrections
// come later with their own approval step.

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
type Client = ReturnType<typeof createLedgerExplorerClient>;
const walletKinds: LedgerKind[] = [
  'topup',
  'hold',
  'release',
  'win',
  'refund',
  'withdrawal',
  'storage',
  'correction',
];
const endsFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const hm = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const lagosDay = (d: Date) =>
  new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);
/** "today 9:15pm" or "Sat 11:40am". */
function endsAt(iso: string) {
  const d = new Date(iso);
  const time = hm.format(d).replace(' ', '').toLowerCase();
  if (lagosDay(d) === lagosDay(new Date())) return `today ${time}`;
  return endsFormat
    .format(d)
    .replace(/ (am|pm)$/i, '$1')
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}
const at = (iso: string) =>
  hm.format(new Date(iso)).replace(' ', '').toLowerCase();

/** The wallet (or buyer) ID from /finance/wallets/:id. */
export function walletFromPath(path: string) {
  const m = /^\/finance\/wallets\/([0-9a-f-]{36})\/?$/i.exec(path);
  return m?.[1] ?? null;
}

export function WalletPage({
  walletId,
  entryId = null,
  apiUrl,
  accessToken,
  deviceId,
  online,
  canOpenLedger,
}: Credentials & {
  walletId: string;
  /** Entry opened from Wallets and ledger (?entry=…). */
  entryId?: string | null;
  online: boolean;
  canOpenLedger: boolean;
}) {
  const client = useMemo(
    () => createLedgerExplorerClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const wallet = useBatchLoad(
    () => client.wallet(walletId),
    [client, walletId],
  );
  // A buyer's page links here with the buyer's ID; the wallet answers to both.
  const w =
    wallet.data?.id === walletId || wallet.data?.buyer.id === walletId
      ? wallet.data
      : undefined;
  const [freezing, setFreezing] = useState<'freeze' | 'unfreeze' | null>(null);
  const [notice, setNotice] = useState('');
  return (
    <section className="lv-led lv-wal" aria-labelledby="lv-wal-title">
      <nav className="lv-wal-crumbs" aria-label="Breadcrumb">
        {canOpenLedger ? (
          <a
            href="/?section=finance&tab=ledger"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              openStaffPage('finance', '/?section=finance&tab=ledger');
            }}
          >
            Wallets and ledger
          </a>
        ) : (
          <span>Wallets</span>
        )}
        <span aria-hidden="true"> › </span>
        <span aria-current="page">{w?.buyer.name ?? 'Wallet'}</span>
      </nav>
      {!w ? (
        <div className="lv-setup-card">
          <LoadState error={wallet.error} onRetry={wallet.reload} />
        </div>
      ) : (
        <>
          <Header wallet={w} onFreeze={setFreezing} online={online} />
          {notice && (
            <p className="lv-setup-inline-note" role="status">
              {notice}
            </p>
          )}
          {freezing && (
            <FreezeDialog
              wallet={w}
              action={freezing}
              client={client}
              online={online}
              onClose={() => setFreezing(null)}
              onDone={(message) => {
                setFreezing(null);
                setNotice(message);
                wallet.reload();
              }}
            />
          )}
          {w.frozen && (
            <p className="lv-wal-frozen" role="status">
              Frozen since {whenShort(w.frozen.since)} by {w.frozen.by}:{' '}
              {w.frozen.reason}
            </p>
          )}
          {!online && (
            <p className="lv-setup-inline-note" role="status">
              You’re offline. Showing the last figures.
            </p>
          )}
          <Cards wallet={w} />
          <Body wallet={w} client={client} entryId={entryId} />
        </>
      )}
    </section>
  );
}

function Header({
  wallet: w,
  onFreeze,
  online,
}: {
  wallet: Wallet;
  onFreeze: (action: 'freeze' | 'unfreeze') => void;
  online: boolean;
}) {
  const segment = buyerSegments.find((s) => s === w.buyer.segment);
  return (
    <header className="lv-wal-head">
      <div className="lv-wal-who">
        <span className="lv-wal-initials" aria-hidden="true">
          {buyerInitials(w.buyer.name)}
        </span>
        <div>
          <h1 id="lv-wal-title" className="lv-wal-title">
            {w.buyer.name}’s wallet
          </h1>
          <p className="lv-wal-meta">
            <span>
              {w.number ?? 'Wallet'} · buyer {w.buyer.number}
            </span>
            <span
              className={`lv-wal-status lv-wal-status--${w.frozen ? 'frozen' : 'active'}`}
            >
              {w.frozen ? 'Frozen' : 'Active'}
            </span>
            {segment && (
              <span className="lv-wal-segment">
                {buyerSegmentLabels[segment]}
              </span>
            )}
            {w.topupAccount && <span>Top-up account: {w.topupAccount}</span>}
          </p>
        </div>
      </div>
      <div className="lv-setup-head-actions">
        {w.can.openBuyer && (
          <Button
            variant="secondary"
            onClick={() => openStaffPage('buyers', `/buyers/${w.buyer.id}`)}
          >
            View buyer
          </Button>
        )}
        {w.can.freeze && (
          <Button
            variant="secondary"
            disabled={!online}
            onClick={() => onFreeze('freeze')}
          >
            Freeze wallet
          </Button>
        )}
        {w.can.unfreeze && (
          <Button
            variant="secondary"
            disabled={!online}
            onClick={() => onFreeze('unfreeze')}
          >
            Unfreeze wallet
          </Button>
        )}
      </div>
    </header>
  );
}

/** Also opened from the buyer page's actions (2026-12-04). */
export function FreezeDialog({
  wallet: w,
  action,
  client,
  online,
  onClose,
  onDone,
}: {
  wallet: Wallet;
  action: 'freeze' | 'unfreeze';
  client: Client;
  online: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // One key per dialog: a retried click can't freeze twice.
  const key = useRef(crypto.randomUUID());
  const freeze = action === 'freeze';
  const length = reason.trim().length;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const input = { reason: reason.trim(), idempotencyKey: key.current };
      const result = freeze
        ? await client.freeze(w.id, input)
        : await client.unfreeze(w.id, input);
      onDone(
        freeze
          ? `${result.message} We emailed ${w.buyer.name} to say it’s on hold.`
          : `${result.message} We emailed ${w.buyer.name} to say it’s open again.`,
      );
    } catch (failure) {
      setErrors(fieldErrors(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={
        freeze
          ? `Freeze ${w.buyer.name}’s wallet`
          : `Unfreeze ${w.buyer.name}’s wallet`
      }
    >
      <form className="lv-buyer-dialog" onSubmit={(e) => void submit(e)}>
        {freeze ? (
          <>
            <p className="lv-buyer-hint">
              While frozen, {w.buyer.name} can’t place bids, use Buy Now or
              withdraw. Withdrawals not yet sent to the bank are stopped and the
              money goes back to the wallet.
            </p>
            <p className="lv-buyer-hint">
              Top-ups still arrive, outbid money is still released, bids they’re
              already winning still complete and storage can still be paid from
              the wallet. We email the buyer; your reason isn’t included.
            </p>
          </>
        ) : (
          <p className="lv-buyer-hint">
            {w.buyer.name} can bid, use Buy Now and withdraw again. We email
            them to say the wallet is open.
          </p>
        )}
        <Textarea
          label="Why?"
          hint={`At least ${WALLET_FREEZE_REASON_MIN} characters. Staff only; saved in the audit log. ${length}/${WALLET_FREEZE_REASON_MAX}`}
          value={reason}
          maxLength={WALLET_FREEZE_REASON_MAX}
          rows={3}
          required
          onChange={(e) => setReason(e.target.value)}
        />
        {Object.values(errors)[0] && (
          <p className="agn-field-error" role="alert">
            {Object.values(errors)[0]}
          </p>
        )}
        <div className="lv-buyer-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={freeze ? 'danger' : 'primary'}
            busy={busy}
            disabled={!online || length < WALLET_FREEZE_REASON_MIN}
          >
            {freeze ? 'Freeze wallet' : 'Unfreeze wallet'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Cards({ wallet: w }: { wallet: Wallet }) {
  return (
    <div className="lv-led-cards">
      <div className="lv-batch-kpi">
        <span>Total balance</span>
        <b>{kobo(w.availableKobo + w.heldKobo)}</b>
        <small>available + held</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Available</span>
        <b>{kobo(w.availableKobo)}</b>
        <small>
          {w.frozen ? 'frozen: can’t bid or withdraw' : 'can bid or withdraw'}
        </small>
      </div>
      <div className="lv-batch-kpi">
        <span>Held for bids</span>
        <b>{kobo(w.heldKobo)}</b>
        <small>
          {w.activeBids} active {w.activeBids === 1 ? 'bid' : 'bids'}
        </small>
      </div>
      <div className="lv-batch-kpi">
        <span>Topped up, 30 days</span>
        <b>{compact(w.toppedUp30d.kobo)}</b>
        <small>
          {w.toppedUp30d.count}{' '}
          {w.toppedUp30d.count === 1 ? 'transfer' : 'transfers'}
        </small>
      </div>
      <div className="lv-batch-kpi lv-led-balanced">
        <span>Ledger check</span>
        <b data-ok={w.check ? String(w.check.ok) : undefined}>
          {w.check ? (w.check.ok ? 'Balanced' : 'Not balanced') : 'Not checked'}
        </b>
        <small>
          {w.check
            ? `entries = balance, ${at(w.check.at)}`
            : 'the first check runs within the hour'}
        </small>
      </div>
    </div>
  );
}

function Body({
  wallet: w,
  client,
  entryId,
}: {
  wallet: Wallet;
  client: Client;
  entryId: string | null;
}) {
  const [types, setTypes] = useState<LedgerKind[]>([]);
  const [when, setWhen] = useState<PeriodValue>({
    period: '30d',
    from: '',
    to: '',
  });
  const [page, setPage] = useState<{
    cursor?: string;
    dir: 'older' | 'newer';
  }>({ dir: 'older' });
  const [selected, setSelected] = useState<string | null>(entryId);
  const ready = when.period !== 'custom' || (!!when.from && !!when.to);
  const query: WalletEntriesQuery = {
    types,
    period: ready ? when.period : '30d',
    from: when.period === 'custom' ? when.from : undefined,
    to: when.period === 'custom' ? when.to : undefined,
    cursor: page.cursor,
    dir: page.dir,
  };
  const entries = useBatchLoad(
    () => client.walletEntries(w.id, query),
    [client, w.id, JSON.stringify(query)],
  );
  const d = entries.data;
  // The entry opened from the ledger (even if it's older than this page),
  // else the newest one, until staff pick another.
  const current =
    selected &&
    (selected === entryId || d?.items.some((r) => r.id === selected))
      ? selected
      : (d?.items[0]?.id ?? null);
  const reset = () => setPage({ dir: 'older' });
  return (
    <div className="lv-led-layout">
      <section
        className="lv-setup-card lv-setup-card--flush lv-led-table-card"
        aria-label="Wallet entries"
      >
        <div className="lv-led-toolbar lv-led-toolbar--row">
          <TypeChips
            value={types}
            kinds={walletKinds}
            onChange={(next) => {
              setTypes(next);
              reset();
            }}
          />
          <PeriodPicker
            value={when}
            onChange={(next) => {
              setWhen(next);
              reset();
            }}
            periods={['30d', '7d', 'today', 'all', 'custom']}
          />
        </div>
        {!d ? (
          <LoadState error={entries.error} onRetry={entries.reload} rows />
        ) : !d.items.length ? (
          <div className="lv-setup-state">
            <p>No entries match.</p>
            {(types.length > 0 || when.period !== '30d') && (
              <Button
                variant="secondary"
                onClick={() => {
                  setTypes([]);
                  setWhen({ period: '30d', from: '', to: '' });
                  reset();
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <div className="lv-led-scroll">
            <table className="lv-led-table">
              <caption className="agn-sr-only">
                {w.buyer.name}’s entries, newest first
              </caption>
              <thead>
                <tr>
                  <th scope="col">Entry</th>
                  <th scope="col">Type</th>
                  <th scope="col">Reference</th>
                  <th scope="col" className="lv-led-right">
                    Amount
                  </th>
                  <th scope="col" className="lv-led-right">
                    Available after
                  </th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((row) => (
                  <tr
                    key={row.id}
                    aria-selected={current === row.id}
                    onClick={() => setSelected(row.id)}
                  >
                    <td>
                      <button
                        type="button"
                        className="lv-led-entry"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(row.id);
                        }}
                      >
                        {row.number}
                      </button>
                      <small className="lv-led-num">{whenShort(row.at)}</small>
                    </td>
                    <td>
                      <TypeBadge kind={row.kind} />
                    </td>
                    <td>
                      <ReferenceLink row={row} />
                    </td>
                    <td className="lv-led-right">
                      <Signed value={row.amountKobo} />
                    </td>
                    <td className="lv-led-right lv-led-num">
                      {row.availableAfterKobo === null
                        ? '–'
                        : kobo(row.availableAfterKobo)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {d && d.items.length > 0 && (
          <LedgerPager
            shown={d.items.length}
            total={d.total.count}
            capped={d.total.capped}
            period={d.period}
            newer={!!d.newerCursor}
            older={!!d.olderCursor}
            onNewer={() =>
              d.newerCursor && setPage({ cursor: d.newerCursor, dir: 'newer' })
            }
            onOlder={() =>
              d.olderCursor && setPage({ cursor: d.olderCursor, dir: 'older' })
            }
          />
        )}
      </section>
      <div className="lv-wal-side">
        {current ? (
          <SelectedEntry id={current} client={client} />
        ) : (
          <section className="lv-setup-card lv-led-panel">
            <h2>Entry</h2>
            <p className="lv-led-muted">
              {d ? 'No entries in this period.' : 'Loading entries…'}
            </p>
          </section>
        )}
        <Holds wallet={w} />
      </div>
    </div>
  );
}

function SelectedEntry({ id, client }: { id: string; client: Client }) {
  const read = useBatchLoad(() => client.entry(id), [client, id], 300_000);
  const entry = read.data?.row.id === id ? read.data : undefined;
  return (
    <section
      className="lv-setup-card lv-led-panel"
      aria-labelledby="lv-wal-entry-title"
      aria-live="polite"
    >
      <header>
        <h2 id="lv-wal-entry-title">
          Entry {entry?.row.number ?? ''}{' '}
          {entry && <TypeBadge kind={entry.row.kind} />}
        </h2>
        <p className="lv-led-muted">Selected row · entries can’t be edited</p>
      </header>
      {!entry ? (
        <LoadState error={read.error} onRetry={read.reload} />
      ) : (
        <EntryDetail entry={entry} showWallet={false} />
      )}
    </section>
  );
}

function Holds({ wallet: w }: { wallet: Wallet }) {
  const total = w.holds.reduce((a, h) => a + h.amountKobo, 0);
  return (
    <section
      className="lv-setup-card lv-led-panel"
      aria-labelledby="lv-wal-holds-title"
    >
      <header>
        <h2 id="lv-wal-holds-title">Money on hold</h2>
        <p className="lv-led-muted">
          Released when outbid or the lot ends without a win
        </p>
      </header>
      {!w.holds.length ? (
        <p className="lv-led-muted">Nothing is on hold.</p>
      ) : (
        <ul className="lv-wal-holds">
          {w.holds.map((h) => (
            <li key={h.id}>
              <div>
                {h.lot ? (
                  <a
                    href={`/lots/${h.lot.id}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || !h.lot)
                        return;
                      e.preventDefault();
                      openStaffPage('inventory', `/lots/${h.lot.id}`);
                    }}
                  >
                    {h.lot.number}
                  </a>
                ) : null}
                <b>
                  {h.lot
                    ? ` · ${h.lot.title}`
                    : h.kind === 'withdrawal'
                      ? 'Withdrawal waiting to be paid'
                      : 'Other hold'}
                </b>
                <small>
                  {[
                    h.maxKobo !== null ? `max ${formatNaira(h.maxKobo)}` : null,
                    h.standing === 'pending' ? 'no bids saved yet' : h.standing,
                    h.endsAt ? `ends ${endsAt(h.endsAt)}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </div>
              <span className="lv-led-num">{kobo(h.amountKobo)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="lv-wal-total">
        <b>Total held</b>
        <b className="lv-led-num">{kobo(total)}</b>
      </p>
      {total !== w.heldKobo && (
        <p className="lv-led-warn" role="alert">
          The holds don’t add up to the Held card. Run the ledger checks.
        </p>
      )}
      <p className="lv-led-muted lv-wal-formula">
        Hold = max bid + {DEFAULT_FEE_RULES.premiumBps / 100}% premium +{' '}
        {formatNaira(DEFAULT_FEE_RULES.lotFeeKobo)} lot fee +{' '}
        {DEFAULT_FEE_RULES.vatBps / 100}% VAT on premium and fee (default rates;
        each auction keeps the rates it opened with).
      </p>
    </section>
  );
}

/** /finance/wallets/:id inside the staff workspace (follows back/forward). */
export function WalletRoute(
  props: Credentials & { online: boolean; canOpenLedger: boolean },
) {
  const read = () =>
    typeof window === 'undefined'
      ? { path: '', entry: null }
      : {
          path: window.location.pathname,
          entry: new URLSearchParams(window.location.search).get('entry'),
        };
  const [{ path, entry }, setPath] = useState(read);
  useEffect(() => {
    const update = () => setPath(read());
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  const id = walletFromPath(path);
  if (!id)
    return (
      <div className="lv-setup-state" role="alert">
        <p>
          This wallet link is wrong. Open the wallet from Wallets and ledger.
        </p>
      </div>
    );
  const entryId = entry && /^[0-9a-f-]{36}$/i.test(entry) ? entry : null;
  return (
    <WalletPage
      key={`${id}:${entryId ?? ''}`}
      walletId={id}
      entryId={entryId}
      {...props}
    />
  );
}
