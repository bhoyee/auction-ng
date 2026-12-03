'use client';
import { useMemo, useState } from 'react';
import {
  formatNaira,
  ledgerOperationFilters,
  ledgerOperationLabels,
  type LedgerOperationFilter,
  type LedgerPage,
  type LedgerQuery,
  type LedgerRow,
} from '@auction-ng/shared';
import { createLedgerExplorerClient } from '@auction-ng/api-client/ledger-explorer';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { ChevronDown, Search } from '@auction-ng/ui/web/icons';
import { LoadState, Pager, useBatchLoad, useCursor } from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';

// Finance › Wallets and ledger (Finance part 4b, 2026-12-03). Read-only:
// the customer wallet float and every ledger transaction with its
// double-entry lines. Nothing here can change the ledger.

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
type Filters = {
  operation: LedgerOperationFilter | '';
  buyer: string;
  reference: string;
  from: string;
  to: string;
};
const empty: Filters = {
  operation: '',
  buyer: '',
  reference: '',
  from: '',
  to: '',
};

const stamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
/** "3 Dec 2026, 14:05" in Lagos time. */
const when = (iso: string) => stamp.format(new Date(iso));
const signed = (kobo: number) =>
  kobo === 0
    ? formatNaira(0)
    : `${kobo > 0 ? '+' : '−'}${formatNaira(Math.abs(kobo))}`;

/** A buyer filter from a link such as ?section=finance&tab=ledger&buyer=… */
const readBuyer = () =>
  typeof window === 'undefined'
    ? ''
    : (new URL(window.location.href).searchParams.get('buyer') ?? '');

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
  const [draft, setDraft] = useState<Filters>(() => ({
    ...empty,
    buyer: readBuyer(),
  }));
  const [applied, setApplied] = useState<Filters>(draft);
  const pager = useCursor();
  const query: LedgerQuery = {
    operation: applied.operation || undefined,
    buyer: applied.buyer.trim() || undefined,
    reference: applied.reference.trim() || undefined,
    from: applied.from || undefined,
    to: applied.to || undefined,
    cursor: pager.cursor,
  };
  const page = useBatchLoad<LedgerPage>(
    () => client.list(query),
    // The applied filters and page, as one stable key.
    [client, JSON.stringify(query)],
  );
  const d = page.data;
  const filtered = Object.values(applied).some(Boolean);
  const apply = (next: Filters) => {
    setApplied(next);
    pager.reset();
  };
  return (
    <section className="lv-rec lv-led" aria-labelledby="lv-led-title">
      <header className="lv-setup-head lv-rec-head">
        <div>
          <h2 id="lv-led-title">Wallets and ledger</h2>
          <p className="lv-setup-muted">
            Every movement of customer money, newest first. Read-only: ledger
            entries are never edited.
          </p>
        </div>
      </header>

      <div className="lv-batch-kpis lv-led-kpis">
        <div className="lv-batch-kpi">
          <span>Customer money we hold</span>
          <b>
            {d ? formatNaira(d.float.availableKobo + d.float.heldKobo) : '–'}
          </b>
          <small>Owed to buyers, so it isn’t revenue</small>
        </div>
        <div className="lv-batch-kpi">
          <span>Available to spend</span>
          <b>{d ? formatNaira(d.float.availableKobo) : '–'}</b>
          <small>Buyers can bid, buy or withdraw this</small>
        </div>
        <div className="lv-batch-kpi">
          <span>Held</span>
          <b>{d ? formatNaira(d.float.heldKobo) : '–'}</b>
          <small>
            {d?.float.updatedAt
              ? `For bids and withdrawals · as at ${when(d.float.updatedAt)}`
              : 'For bids and withdrawals'}
          </small>
        </div>
      </div>

      <form
        className="lv-setup-card lv-led-filters"
        aria-label="Filter the ledger"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        <Select
          label="Type"
          value={draft.operation}
          onChange={(e) =>
            setDraft({
              ...draft,
              operation: e.target.value as Filters['operation'],
            })
          }
        >
          <option value="">All types</option>
          {ledgerOperationFilters.map((o) => (
            <option key={o} value={o}>
              {ledgerOperationLabels[o]}
            </option>
          ))}
        </Select>
        <Input
          label="Buyer number"
          placeholder="B-10021"
          value={draft.buyer}
          onChange={(e) => setDraft({ ...draft, buyer: e.target.value })}
        />
        <Input
          label="Reference"
          hint="Ledger, Paystack or withdrawal reference"
          value={draft.reference}
          onChange={(e) => setDraft({ ...draft, reference: e.target.value })}
        />
        <Input
          label="From"
          type="date"
          value={draft.from}
          onChange={(e) => setDraft({ ...draft, from: e.target.value })}
        />
        <Input
          label="To"
          type="date"
          value={draft.to}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })}
        />
        <div className="lv-led-filter-actions">
          <Button type="submit" disabled={!online}>
            <Search size={18} aria-hidden="true" /> Show results
          </Button>
          {filtered && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setDraft(empty);
                apply(empty);
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      </form>

      <section
        className="lv-setup-card lv-setup-card--flush"
        aria-label="Ledger transactions"
      >
        {(!online || (page.error && d)) && (
          <p className="lv-setup-inline-note" role="status">
            {online
              ? 'Couldn’t refresh. Showing the last list.'
              : 'You’re offline. Showing the last list.'}
          </p>
        )}
        {d && (d.matched.buyer || (applied.buyer && !d.matched.buyer)) && (
          <p className="lv-setup-inline-note" role="status">
            {d.matched.buyer
              ? `Showing ${d.matched.buyer}.`
              : 'No buyer with that number. Check it and try again.'}
          </p>
        )}
        {!d ? (
          <LoadState error={page.error} onRetry={page.reload} rows />
        ) : !d.items.length ? (
          <div className="lv-setup-state">
            <p>
              {filtered
                ? 'Nothing matches these filters. Widen the dates or clear a filter.'
                : 'No ledger entries yet. Top-ups, bids and payouts appear here.'}
            </p>
          </div>
        ) : (
          <ul className="lv-led-list">
            {d.items.map((row) => (
              <LedgerItem
                key={row.id}
                row={row}
                canOpenBuyers={d.canOpenBuyers}
              />
            ))}
          </ul>
        )}
        <Pager
          label="Ledger pages"
          page={pager.page}
          next={!!d?.nextCursor}
          onPrevious={pager.previous}
          onNext={() => pager.next(d?.nextCursor)}
        />
      </section>
    </section>
  );
}

function LedgerItem({
  row,
  canOpenBuyers,
}: {
  row: LedgerRow;
  canOpenBuyers: boolean;
}) {
  const [open, setOpen] = useState(false);
  const linesId = `lv-led-lines-${row.id}`;
  return (
    <li className="lv-led-item">
      <div className="lv-led-main">
        <b>{row.label}</b>
        <small>
          {when(row.at)}
          {row.buyer && (
            <>
              {' · '}
              {canOpenBuyers ? (
                <a
                  href={'/buyers/' + row.buyer.id}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                    e.preventDefault();
                    openStaffPage('buyers', '/buyers/' + row.buyer?.id);
                  }}
                >
                  {row.buyer.name}
                </a>
              ) : (
                row.buyer.name
              )}
              {row.buyer.number && ` (${row.buyer.number})`}
            </>
          )}
        </small>
        <code title="Ledger reference">{row.reference}</code>
      </div>
      <dl className="lv-led-amounts">
        {row.amountKobo !== null && (
          <div>
            <dt>Amount</dt>
            <dd>{formatNaira(row.amountKobo)}</dd>
          </div>
        )}
        {!!row.availableDeltaKobo && (
          <div>
            <dt>Available</dt>
            <dd>{signed(row.availableDeltaKobo)}</dd>
          </div>
        )}
        {!!row.heldDeltaKobo && (
          <div>
            <dt>Held</dt>
            <dd>{signed(row.heldDeltaKobo)}</dd>
          </div>
        )}
      </dl>
      <button
        type="button"
        className="lv-led-toggle"
        aria-expanded={open}
        aria-controls={linesId}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Hide entries' : 'Show entries'}
        <ChevronDown
          size={16}
          aria-hidden="true"
          data-open={open || undefined}
        />
      </button>
      {open && (
        <table id={linesId} className="lv-led-lines">
          <caption className="agn-sr-only">Double-entry lines</caption>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col" className="lv-setup-right">
                Debit
              </th>
              <th scope="col" className="lv-setup-right">
                Credit
              </th>
            </tr>
          </thead>
          <tbody>
            {row.lines.map((l, i) => (
              <tr key={i}>
                <th scope="row">{l.account}</th>
                <td className="lv-setup-right">
                  {l.side === 'debit' ? formatNaira(l.amountKobo) : ''}
                </td>
                <td className="lv-setup-right">
                  {l.side === 'credit' ? formatNaira(l.amountKobo) : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}
