'use client';
import {
  formatNaira,
  ledgerKindLabels,
  ledgerKinds,
  ledgerPeriodLabels,
  type LedgerEntry,
  type LedgerKind,
  type LedgerPeriod,
  type LedgerRow,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { openStaffPage } from '../batches/batches-area';

// Shared pieces of Finance › Wallets and ledger and one buyer's wallet
// (owner mockups admin-ledger.png and admin-wallet.png, 2026-12-03).

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const dayMonth = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});
const full = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const lagosDay = (d: Date) =>
  new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);

/** "06:14:22" (Lagos time). */
export const timeOf = (iso: string) => clock.format(new Date(iso));
/** "Today 06:14" or "2 Dec 23:57" (Lagos time). */
export function whenShort(iso: string) {
  const d = new Date(iso);
  const hm = clock.format(d).slice(0, 5);
  return lagosDay(d) === lagosDay(new Date())
    ? `Today ${hm}`
    : `${dayMonth.format(d)} ${hm}`;
}
/** "Thu, 3 Dec 2026, 06:14:22". */
export const whenFull = (iso: string) => full.format(new Date(iso));

/** ₦ with kobo always shown, as in the ledger. */
export const kobo = (value: number) =>
  formatNaira(value).includes('.')
    ? formatNaira(value)
    : `${formatNaira(value)}.00`;
/** "₦42.7M", "₦1.24M" (three figures); below a million, the full amount. */
export function compact(value: number) {
  const naira = value / 100;
  if (Math.abs(naira) < 1_000_000)
    return formatNaira(Math.round(value / 100) * 100);
  const m = naira / 1_000_000;
  const digits = Math.abs(m) >= 100 ? 0 : Math.abs(m) >= 10 ? 1 : 2;
  return `₦${m.toFixed(digits)}M`;
}
/** +₦50,000.00 in green, −₦14,257.50 in red. */
export function Signed({ value }: { value: number }) {
  if (value === 0) return <span className="lv-led-amt">{kobo(0)}</span>;
  return (
    <span className={`lv-led-amt lv-led-amt--${value > 0 ? 'in' : 'out'}`}>
      {value > 0 ? '+' : '−'}
      {kobo(Math.abs(value))}
    </span>
  );
}

export function TypeBadge({ kind }: { kind: LedgerKind }) {
  return (
    <span className={`lv-led-type lv-led-type--${kind}`}>
      {ledgerKindLabels[kind]}
    </span>
  );
}

/** Opens what a reference points at, inside the staff workspace. */
export function ReferenceLink({ row }: { row: LedgerRow }) {
  const { text, note, link } = row.reference;
  const label = (
    <>
      {text}
      {note && <span className="lv-led-ref-note"> · {note}</span>}
    </>
  );
  const open =
    link?.kind === 'lot'
      ? () => openStaffPage('inventory', `/lots/${link.id}`)
      : link?.kind === 'invoice'
        ? () =>
            openStaffPage(
              'invoices',
              `/orders/invoices/${encodeURIComponent(text)}`,
            )
        : link?.kind === 'withdrawal'
          ? () =>
              openStaffPage(
                'finance',
                `/?section=finance&tab=withdrawals&search=${encodeURIComponent(text)}`,
              )
          : null;
  if (!open) return <span className="lv-led-ref">{label}</span>;
  return (
    <button
      type="button"
      className="lv-led-ref lv-led-ref--link"
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
    >
      {label}
    </button>
  );
}

/** Opens a buyer's wallet page, optionally with one entry selected. */
export function openWallet(id: string, entry?: string) {
  openStaffPage(
    'finance',
    `/finance/wallets/${id}${entry ? `?entry=${encodeURIComponent(entry)}` : ''}`,
  );
}

/** Type chips: "All" plus each type; several can be on at once. */
export function TypeChips({
  value,
  onChange,
  kinds = ledgerKinds,
}: {
  value: LedgerKind[];
  onChange: (next: LedgerKind[]) => void;
  kinds?: readonly LedgerKind[];
}) {
  return (
    <div className="lv-led-chips" role="group" aria-label="Entry types">
      <button
        type="button"
        className="lv-led-chip"
        aria-pressed={!value.length}
        onClick={() => onChange([])}
      >
        All
      </button>
      {kinds.map((k) => {
        const on = value.includes(k);
        return (
          <button
            key={k}
            type="button"
            className="lv-led-chip"
            aria-pressed={on}
            onClick={() =>
              onChange(on ? value.filter((v) => v !== k) : [...value, k])
            }
          >
            {ledgerKindLabels[k]}
          </button>
        );
      })}
    </div>
  );
}

export type PeriodValue = { period: LedgerPeriod; from: string; to: string };
/** Today / Yesterday / Last 7 days / Last 30 days / Custom dates. */
export function PeriodPicker({
  value,
  onChange,
  periods,
}: {
  value: PeriodValue;
  onChange: (next: PeriodValue) => void;
  periods: readonly LedgerPeriod[];
}) {
  return (
    <div className="lv-led-period">
      <Select
        label="Period"
        value={value.period}
        onChange={(e) =>
          onChange({ ...value, period: e.target.value as LedgerPeriod })
        }
      >
        {periods.map((p) => (
          <option key={p} value={p}>
            {ledgerPeriodLabels[p]}
          </option>
        ))}
      </Select>
      {value.period === 'custom' && (
        <>
          <Input
            label="From"
            type="date"
            value={value.from}
            onChange={(e) => onChange({ ...value, from: e.target.value })}
          />
          <Input
            label="To"
            type="date"
            value={value.to}
            onChange={(e) => onChange({ ...value, to: e.target.value })}
          />
        </>
      )}
    </div>
  );
}

/** "Showing 12 of 18,240 entries today" and Newer / Older. */
export function LedgerPager({
  shown,
  total,
  capped,
  period,
  newer,
  older,
  onNewer,
  onOlder,
}: {
  shown: number;
  total: number;
  capped: boolean;
  period: string;
  newer: boolean;
  older: boolean;
  onNewer: () => void;
  onOlder: () => void;
}) {
  return (
    <footer className="lv-led-pager">
      <p>
        Showing {shown.toLocaleString('en-NG')} of{' '}
        {total.toLocaleString('en-NG')}
        {capped ? '+' : ''} {total === 1 ? 'entry' : 'entries'} {period} ·
        newest first
      </p>
      <nav aria-label="Entry pages">
        <Button variant="secondary" disabled={!newer} onClick={onNewer}>
          Newer
        </Button>
        <Button variant="secondary" disabled={!older} onClick={onOlder}>
          Older
        </Button>
      </nav>
    </footer>
  );
}

/** One entry: when, amount, who, references and both sides. */
export function EntryDetail({
  entry,
  showWallet = true,
}: {
  entry: LedgerEntry;
  /** Off on the wallet page, where the wallet is the page itself. */
  showWallet?: boolean;
}) {
  const { row } = entry;
  const balanced = entry.totals.debitKobo === entry.totals.creditKobo;
  return (
    <div className="lv-led-detail">
      <dl className="lv-led-facts">
        <div>
          <dt>When</dt>
          <dd>{whenFull(row.at)}</dd>
        </div>
        <div>
          <dt>Amount</dt>
          <dd className="lv-led-num">{kobo(Math.abs(row.amountKobo))}</dd>
        </div>
        <div>
          <dt>Made by</dt>
          <dd>{row.madeBy.label}</dd>
        </div>
        {showWallet && row.wallet && (
          <div>
            <dt>Wallet</dt>
            <dd>
              <button
                type="button"
                className="lv-led-ref lv-led-ref--link"
                onClick={() => row.wallet && openWallet(row.wallet.id)}
              >
                {row.wallet.buyer.name}
              </button>
              {row.wallet.number && ` · ${row.wallet.number}`}
            </dd>
          </div>
        )}
        {entry.providerRef ? (
          <div>
            <dt>
              {row.kind === 'withdrawal' ? 'Transfer ref' : 'Paystack ref'}
            </dt>
            <dd>
              <ReferenceLink row={row} />
            </dd>
          </div>
        ) : (
          <div>
            <dt>Reference</dt>
            <dd>
              <ReferenceLink row={row} />
            </dd>
          </div>
        )}
        {entry.from && (
          <div>
            <dt>{row.kind === 'withdrawal' ? 'To' : 'From'}</dt>
            <dd>{entry.from}</dd>
          </div>
        )}
        <div>
          <dt>Request key</dt>
          <dd>
            <code>{entry.requestKey}</code>
          </dd>
        </div>
        {entry.corrects && (
          <div>
            <dt>Corrects</dt>
            <dd>{entry.corrects.number}</dd>
          </div>
        )}
        {entry.correction && (
          <div>
            <dt>Reason</dt>
            <dd>
              {entry.correction.reason} · approved by{' '}
              {entry.correction.approvedBy}
            </dd>
          </div>
        )}
        {entry.correctedBy.length > 0 && (
          <div>
            <dt>Corrected by</dt>
            <dd>{entry.correctedBy.map((c) => c.number).join(', ')}</dd>
          </div>
        )}
      </dl>
      <h3 className="lv-led-sides-title">Both sides of the entry</h3>
      <div className="lv-led-scroll">
        <table className="lv-led-sides">
          <caption className="agn-sr-only">
            Debits and credits of entry {row.number}
          </caption>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col" className="lv-led-right">
                Debit
              </th>
              <th scope="col" className="lv-led-right">
                Credit
              </th>
            </tr>
          </thead>
          <tbody>
            {entry.lines.map((l, i) => (
              <tr key={i}>
                <th scope="row">{l.account}</th>
                <td className="lv-led-right lv-led-num">
                  {l.debitKobo ? kobo(l.debitKobo) : ''}
                </td>
                <td className="lv-led-right lv-led-num">
                  {l.creditKobo ? kobo(l.creditKobo) : ''}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td className="lv-led-right lv-led-num">
                {kobo(entry.totals.debitKobo)}
              </td>
              <td className="lv-led-right lv-led-num">
                {kobo(entry.totals.creditKobo)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {!balanced && (
        <p className="lv-led-warn" role="alert">
          This entry doesn’t balance. Tell an admin now.
        </p>
      )}
      {entry.split && (
        <div className="lv-led-split">
          <p>From the invoice:</p>
          <dl>
            {entry.split.map((s) => (
              <div key={s.label}>
                <dt>{s.label}</dt>
                <dd className="lv-led-num">{kobo(s.amountKobo)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <p className="lv-led-muted">
        Debits always equal credits. A mistake is fixed with a new correction
        entry that points back here.
      </p>
    </div>
  );
}
