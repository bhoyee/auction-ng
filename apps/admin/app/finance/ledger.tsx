'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  ledgerMakerLabels,
  ledgerMakers,
  type LedgerKind,
  type LedgerMaker,
  type LedgerQuery,
  type LedgerRow,
  type LedgerSummary,
} from '@auction-ng/shared';
import { createLedgerExplorerClient } from '@auction-ng/api-client/ledger-explorer';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Check, Search, X } from '@auction-ng/ui/web/icons';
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
  openWallet,
  timeOf,
  whenShort,
  type PeriodValue,
} from './ledger-ui';

// Finance › Wallets and ledger (owner mockup admin-ledger.png, 2026-12-03).
// Read-only: entries are never edited; corrections are new entries.

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
type Client = ReturnType<typeof createLedgerExplorerClient>;
type Filters = {
  types: LedgerKind[];
  q: string;
  when: PeriodValue;
  min: string;
  max: string;
  madeBy: LedgerMaker | '';
};
const empty: Filters = {
  types: [],
  q: '',
  when: { period: 'today', from: '', to: '' },
  min: '',
  max: '',
  madeBy: '',
};
/** Naira typed by staff → whole kobo, or undefined. */
const toKobo = (v: string) => {
  const n = Number(v.replace(/[,\s₦]/g, ''));
  return v.trim() && Number.isFinite(n) && n >= 0
    ? Math.round(n * 100)
    : undefined;
};
const at = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
/** "6:00am". */
const shortTime = (iso: string) =>
  at.format(new Date(iso)).replace(' ', '').toLowerCase();

export function LedgerArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: Credentials & { online: boolean }) {
  const client = useMemo(
    () => createLedgerExplorerClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const summary = useBatchLoad(() => client.summary(), [client]);
  const [filters, setFilters] = useState<Filters>(() => ({
    ...empty,
    q:
      typeof window === 'undefined'
        ? ''
        : (new URL(window.location.href).searchParams.get('q') ?? ''),
  }));
  const [typed, setTyped] = useState(filters.q);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState<{
    cursor?: string;
    dir: 'older' | 'newer';
  }>({ dir: 'older' });
  const [open, setOpen] = useState<string | null>(null);
  const show = (row: LedgerRow) =>
    row.wallet ? openWallet(row.wallet.id, row.id) : setOpen(row.id);
  const customReady =
    filters.when.period !== 'custom' ||
    (!!filters.when.from && !!filters.when.to);
  const query: LedgerQuery = {
    types: filters.types,
    q: filters.q.trim() || undefined,
    period: customReady ? filters.when.period : 'today',
    from: filters.when.period === 'custom' ? filters.when.from : undefined,
    to: filters.when.period === 'custom' ? filters.when.to : undefined,
    minKobo: toKobo(filters.min),
    maxKobo: toKobo(filters.max),
    madeBy: filters.madeBy || undefined,
    cursor: page.cursor,
    dir: page.dir,
  };
  const entries = useBatchLoad(
    () => client.list(query),
    [client, JSON.stringify(query)],
    30_000,
  );
  const set = (next: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...next }));
    setPage({ dir: 'older' });
  };
  // Search waits for a pause in typing.
  useEffect(() => {
    const id = setTimeout(() => {
      if (typed !== filters.q) set({ q: typed });
    }, 400);
    return () => clearTimeout(id);
  });
  const d = entries.data;
  const filtered =
    filters.types.length > 0 ||
    !!filters.q.trim() ||
    filters.when.period !== 'today' ||
    !!filters.min ||
    !!filters.max ||
    !!filters.madeBy;
  return (
    <section className="lv-led" aria-labelledby="lv-led-title">
      <header className="lv-setup-head">
        <div>
          <p className="lv-setup-eyebrow">Finance</p>
          <h1 id="lv-led-title">Wallets and ledger</h1>
          <p className="lv-setup-description">
            Read-only. Entries are never edited; corrections are new entries
            with a reason.
          </p>
        </div>
      </header>

      <Cards summary={summary.data} error={summary.error} />

      <div className="lv-led-layout">
        <section
          className="lv-setup-card lv-setup-card--flush lv-led-table-card"
          aria-label="Ledger entries"
        >
          <div className="lv-led-toolbar">
            <TypeChips
              value={filters.types}
              onChange={(types) => set({ types })}
            />
            <div className="lv-led-tools">
              <div className="lv-led-search">
                <Search size={16} aria-hidden="true" />
                <Input
                  label="Search entries"
                  placeholder="Buyer, wallet or reference"
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                />
              </div>
              <PeriodPicker
                value={filters.when}
                onChange={(when) => set({ when })}
                periods={['today', 'yesterday', '7d', '30d', 'custom']}
              />
              <Button
                variant="ghost"
                aria-expanded={more}
                onClick={() => setMore(!more)}
              >
                {more ? 'Fewer filters' : 'More filters'}
              </Button>
            </div>
            {more && (
              <div className="lv-led-more">
                <Input
                  label="Smallest amount (₦)"
                  inputMode="decimal"
                  value={filters.min}
                  onChange={(e) => set({ min: e.target.value })}
                />
                <Input
                  label="Largest amount (₦)"
                  inputMode="decimal"
                  value={filters.max}
                  onChange={(e) => set({ max: e.target.value })}
                />
                <Select
                  label="Made by"
                  value={filters.madeBy}
                  onChange={(e) =>
                    set({ madeBy: e.target.value as LedgerMaker | '' })
                  }
                >
                  <option value="">Anyone</option>
                  {ledgerMakers.map((m) => (
                    <option key={m} value={m}>
                      {ledgerMakerLabels[m]}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
          {(!online || (entries.error && d)) && (
            <p className="lv-setup-inline-note" role="status">
              {online
                ? 'Couldn’t refresh. Showing the last list.'
                : 'You’re offline. Showing the last list.'}
            </p>
          )}
          {d?.matched && (
            <p className="lv-setup-inline-note" role="status">
              {d.matched}.
            </p>
          )}
          {!d ? (
            <LoadState error={entries.error} onRetry={entries.reload} rows />
          ) : !d.items.length ? (
            <div className="lv-setup-state">
              <p>No entries match.</p>
              {filtered && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setTyped('');
                    set(empty);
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
                  Ledger entries, newest first
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Entry</th>
                    <th scope="col">Wallet</th>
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
                      aria-selected={open === row.id}
                      // A buyer's entry opens their wallet with it selected
                      // (owner mockup admin-wallet.png); entries with no
                      // wallet (storage paid direct) open the side panel.
                      onClick={() => show(row)}
                    >
                      <td>
                        <button
                          type="button"
                          className="lv-led-entry"
                          onClick={(e) => {
                            e.stopPropagation();
                            show(row);
                          }}
                        >
                          {row.number}
                        </button>
                        <small className="lv-led-num">
                          {filters.when.period === 'today'
                            ? timeOf(row.at)
                            : whenShort(row.at)}
                        </small>
                      </td>
                      <td>
                        {row.wallet ? (
                          <a
                            className="lv-led-wallet"
                            href={`/finance/wallets/${row.wallet.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                              e.preventDefault();
                              if (row.wallet) openWallet(row.wallet.id);
                            }}
                          >
                            {row.wallet.buyer.name}
                          </a>
                        ) : (
                          <span className="lv-led-muted">No wallet</span>
                        )}
                      </td>
                      <td>
                        <TypeBadge kind={row.kind} />
                        <small>by {row.madeBy.label}</small>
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
                d.newerCursor &&
                setPage({ cursor: d.newerCursor, dir: 'newer' })
              }
              onOlder={() =>
                d.olderCursor &&
                setPage({ cursor: d.olderCursor, dir: 'older' })
              }
            />
          )}
        </section>
        <Integrity
          summary={summary.data}
          client={client}
          onRan={summary.reload}
          online={online}
        />
      </div>
      {open && (
        <EntryDrawer id={open} client={client} onClose={() => setOpen(null)} />
      )}
    </section>
  );
}

function Cards({
  summary,
  error,
}: {
  summary: LedgerSummary | undefined;
  error: string;
}) {
  const s = summary;
  const check = s?.integrity;
  const dash = error ? '–' : '';
  return (
    <div className="lv-led-cards">
      <div className="lv-batch-kpi">
        <span>Wallet float</span>
        <b>
          {s
            ? compact(s.float.availableKobo + s.float.heldKobo)
            : dash || <i className="lv-led-skel" />}
        </b>
        <small>all buyer money we hold</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Available</span>
        <b>
          {s
            ? compact(s.float.availableKobo)
            : dash || <i className="lv-led-skel" />}
        </b>
        <small>free to bid or withdraw</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Held for bids</span>
        <b>
          {s
            ? compact(s.float.heldKobo)
            : dash || <i className="lv-led-skel" />}
        </b>
        <small>released if outbid</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Wallets with money</span>
        <b>
          {s
            ? s.wallets.withMoney.toLocaleString('en-NG')
            : dash || <i className="lv-led-skel" />}
        </b>
        <small>
          {s ? `of ${s.wallets.total.toLocaleString('en-NG')} wallets` : ' '}
        </small>
      </div>
      <button
        type="button"
        className="lv-batch-kpi lv-led-balanced"
        onClick={() =>
          document
            .getElementById('integrity')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      >
        <span>Ledger balanced</span>
        <b data-ok={check ? String(check.ok) : undefined}>
          {check
            ? check.ok
              ? 'Yes'
              : 'No'
            : s
              ? 'Not checked'
              : dash || <i className="lv-led-skel" />}
        </b>
        <small>
          {check
            ? `entries = balances, ${shortTime(check.at)}`
            : 'the first check runs within the hour'}
        </small>
      </button>
    </div>
  );
}

function Integrity({
  summary,
  client,
  onRan,
  online,
}: {
  summary: LedgerSummary | undefined;
  client: Client;
  onRan: () => void;
  online: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = summary?.integrity;
  return (
    <section
      id="integrity"
      className="lv-setup-card lv-led-checks"
      aria-labelledby="lv-led-checks-title"
    >
      <header>
        <h2 id="lv-led-checks-title">Integrity checks</h2>
        <p className="lv-led-muted">
          Run every hour
          {run ? ` · last run ${shortTime(run.at)}` : ' · not run yet'}
        </p>
      </header>
      {error && (
        <p className="lv-led-warn" role="alert">
          {error}
        </p>
      )}
      {!summary ? (
        <i className="lv-led-skel lv-led-skel--block" />
      ) : !run ? (
        <p className="lv-led-muted">The first check runs within the hour.</p>
      ) : (
        <ul className="lv-led-check-list">
          {run.checks.map((c) => (
            <li key={c.key} data-ok={String(c.ok)}>
              <span className="lv-led-check-icon" aria-hidden="true">
                {c.ok ? <Check size={14} /> : <X size={14} />}
              </span>
              <div>
                <b>
                  <span className="agn-sr-only">
                    {c.ok ? 'Passed: ' : 'Failed: '}
                  </span>
                  {c.title}
                </b>
                <small>
                  {c.href ? (
                    <a
                      href={c.href}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || !c.href)
                          return;
                        e.preventDefault();
                        openStaffPage('finance', c.href);
                      }}
                    >
                      {c.detail}
                    </a>
                  ) : (
                    c.detail
                  )}
                </small>
                {!c.ok && c.failed.length > 0 && (
                  <small className="lv-led-failed">
                    Check: {c.failed.slice(0, 5).join(', ')}
                    {c.failed.length > 5
                      ? ` and ${c.failed.length - 5} more`
                      : ''}
                  </small>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {summary?.canRunChecks && (
        <Button
          variant="secondary"
          busy={busy}
          disabled={!online}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await client.runChecks();
              onRan();
            } catch {
              setError('The checks didn’t finish. Try again in a minute.');
            } finally {
              setBusy(false);
            }
          }}
        >
          Run now
        </Button>
      )}
    </section>
  );
}

function EntryDrawer({
  id,
  client,
  onClose,
}: {
  id: string;
  client: Client;
  onClose: () => void;
}) {
  const read = useBatchLoad(() => client.entry(id), [client, id], 300_000);
  const entry = read.data?.row.id === id ? read.data : undefined;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <>
      <div className="lv-led-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        className="lv-led-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lv-led-drawer-title"
      >
        <header>
          <h2 id="lv-led-drawer-title">
            Entry {entry?.row.number ?? ''}{' '}
            {entry && <TypeBadge kind={entry.row.kind} />}
          </h2>
          <button
            type="button"
            className="lv-setup-icon-button"
            aria-label="Close entry"
            onClick={onClose}
            autoFocus
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="lv-led-muted lv-led-drawer-sub">
          Entries can’t be edited
        </p>
        {!entry ? (
          <LoadState error={read.error} onRetry={read.reload} />
        ) : (
          <EntryDetail entry={entry} />
        )}
      </aside>
    </>
  );
}
