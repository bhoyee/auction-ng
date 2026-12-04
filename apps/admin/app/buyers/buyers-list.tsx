'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  buyerListColumnLabels,
  buyerListColumns,
  buyerSegmentLabels,
  buyerSorts,
  buyerSpentBandLabels,
  buyerSpentBands,
  buyerTabLabels,
  buyerTabs,
  buyerVerificationLabels,
  formatNaira,
  type BuyerListColumn,
  type BuyerRow,
  type BuyerSort,
  type BuyerSpentBand,
  type BuyerTab,
} from '@auction-ng/shared';
import type { BuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Columns3, Search } from '@auction-ng/ui/web/icons';
import {
  fieldErrors,
  LoadState,
  useBatchLoad,
  useCursor,
} from '../batches/batch-ui';

/** Exact Naira to the nearest naira, like ₦174,510 (owner, 2026-12-02). */
const wholeNaira = (kobo: number) => formatNaira(Math.round(kobo / 100) * 100);

const sortLabels: Record<BuyerSort, string> = {
  spent: 'total spent',
  won: 'lots won',
  active: 'last active',
  joined: 'newest',
};
const emptyText: Record<BuyerTab, string> = {
  all: 'No buyers have signed up yet.',
  active: 'No one has bid in the last 30 days.',
  resellers: 'No resellers this month.',
  new: 'No new buyers this month yet.',
  not_verified: 'Every buyer has verified their BVN.',
  flagged: 'No flagged buyers. Nice.',
  suspended: 'No suspended buyers.',
};
const monthYear = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  month: 'short',
  year: 'numeric',
});
const lagosDay = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);
/** "2 min ago", "Today", "Yesterday", "3 days ago", "2 weeks ago". */
export function lastActive(iso: string | null, now = new Date()) {
  if (!iso) return '–';
  const at = new Date(iso);
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 180) return `${Math.floor(minutes / 60)} h ago`;
  if (lagosDay(at) === lagosDay(now)) return 'Today';
  if (lagosDay(new Date(now.getTime() - 86_400_000)) === lagosDay(at))
    return 'Yesterday';
  const days = Math.floor(minutes / 1440);
  if (days < 7) return `${Math.max(days, 2)} days ago`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
  }
  return monthYear.format(at);
}
const count = (n: number | undefined) =>
  n === undefined ? '–' : n.toLocaleString('en-NG');

function Strikes({ value }: { value: number }) {
  return (
    <span
      className="lv-buyer-strikes"
      role="img"
      aria-label={`${value} of 3 strikes`}
    >
      {[0, 1, 2].map((i) => (
        <span key={i} data-on={i < value ? '' : undefined} />
      ))}
    </span>
  );
}
function StatusBadge({ status }: { status: BuyerRow['status'] }) {
  return (
    <span className="lv-buyer-status" data-status={status}>
      {status === 'active'
        ? 'Active'
        : status === 'flagged'
          ? 'Flagged'
          : 'Suspended'}
    </span>
  );
}

export function BuyersList({
  client,
  locations,
  online,
  canExport,
  initialSearch,
  refresh = 0,
  onOpen,
  onEmailGroup,
}: {
  /** Changes when something on another sheet changed a buyer. */
  refresh?: number;
  client: BuyersAdminClient;
  locations: { id: string; name: string }[];
  online: boolean;
  canExport: boolean;
  initialSearch: string;
  /** Opens the buyer's page. */
  onOpen: (id: string) => void;
  /** Opens Email a group, when the viewer may write group emails. */
  onEmailGroup?: () => void;
}) {
  const [tab, setTab] = useState<BuyerTab>('all');
  const [text, setText] = useState(initialSearch);
  const [q, setQ] = useState(initialSearch.trim());
  const [locationId, setLocation] = useState('');
  const [spent, setSpent] = useState<BuyerSpentBand | ''>('');
  const [strikes, setStrikes] = useState('');
  const [sort, setSort] = useState<BuyerSort>('spent');
  const [hidden, setHidden] = useState<Set<BuyerListColumn>>(new Set());
  const [menu, setMenu] = useState(false);
  const [problem, setProblem] = useState('');
  const [exporting, setExporting] = useState(false);
  const pager = useCursor();
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    let active = true;
    client
      .preferences()
      .then((p) => active && setHidden(new Set(p.hidden)))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-menu]')) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);
  const filters = useMemo(
    () => ({
      tab,
      q: q || undefined,
      locationId: locationId || undefined,
      spent: spent || undefined,
      strikes: strikes === '' ? undefined : Number(strikes),
      sort,
    }),
    [tab, q, locationId, spent, strikes, sort],
  );
  const key = JSON.stringify(filters);
  const { reset } = pager;
  useEffect(() => reset(), [key, reset]);
  const page = useBatchLoad(
    () => client.list({ ...filters, cursor: pager.cursor }),
    [client, key, pager.cursor, refresh],
  );
  const overview = useBatchLoad(() => client.overview(), [client, refresh]);
  const data = page.data;
  const rows = data?.items ?? [];
  const cards = overview.data;
  const filtered = !!(q || locationId || spent || strikes !== '');
  const show = (c: BuyerListColumn) => !hidden.has(c);
  const toggle = (c: BuyerListColumn, on: boolean) => {
    const next = new Set(hidden);
    if (on) next.delete(c);
    else next.add(c);
    setHidden(next);
    void client.savePreferences({ hidden: [...next] }).catch(() => undefined);
  };
  const clear = () => {
    setText('');
    setQ('');
    setLocation('');
    setSpent('');
    setStrikes('');
  };
  async function exportCsv() {
    setExporting(true);
    setProblem('');
    try {
      const file = await client.export(filters);
      const url = URL.createObjectURL(
        new Blob([file.csv], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setProblem(
        Object.values(fieldErrors(failure))[0] ?? 'The export failed.',
      );
    } finally {
      setExporting(false);
    }
  }
  const total = data?.counts[tab];
  const start = (pager.page - 1) * 50 + 1;
  return (
    <section className="lv-buyers" aria-labelledby="lv-buyers-title">
      <header className="lv-setup-head">
        <div>
          <p className="lv-setup-eyebrow">Buyers</p>
          <h1 id="lv-buyers-title">Buyers</h1>
          <p className="lv-buyers-note">
            Phone numbers are masked; staff with permission can reveal one at a
            time (logged).
          </p>
        </div>
        {(canExport || onEmailGroup) && (
          <div className="lv-setup-head-actions">
            {canExport && (
              <Button
                variant="secondary"
                busy={exporting}
                disabled={!online || !rows.length}
                onClick={() => void exportCsv()}
              >
                Export
              </Button>
            )}
            {onEmailGroup && (
              <Button onClick={onEmailGroup}>Email a group</Button>
            )}
          </div>
        )}
      </header>

      <div className="lv-batch-kpis lv-buyers-kpis">
        <div className="lv-batch-kpi">
          <span>Registered buyers</span>
          <b>{count(cards?.registered)}</b>
          <small>
            {cards
              ? `${cards.newThisMonth.toLocaleString('en-NG')} this month`
              : 'Loading'}
          </small>
        </div>
        <div className="lv-batch-kpi">
          <span>Active bidders, 30 days</span>
          <b>{count(cards?.activeBidders30d)}</b>
          <small>
            {cards
              ? cards.registered
                ? `${Math.round((cards.activeBidders30d * 100) / cards.registered)}% of registered`
                : 'No buyers yet'
              : 'Loading'}
          </small>
        </div>
        <div className="lv-batch-kpi">
          <span>Resellers</span>
          <b>{count(cards?.resellers)}</b>
          <small>
            {cards ? `${cards.resellerWins}+ wins a month` : 'Loading'}
          </small>
        </div>
        <div className="lv-batch-kpi">
          <span>Repeat buyers</span>
          <b>
            {cards
              ? cards.repeatPercent === null
                ? '–'
                : `${cards.repeatPercent}%`
              : '–'}
          </b>
          <small>won again within 30 days</small>
        </div>
        <div className="lv-batch-kpi">
          <span>Suspended</span>
          <b>{count(cards?.suspended)}</b>
          <small>3 strikes or fraud</small>
        </div>
      </div>

      <section className="lv-setup-card lv-setup-card--flush">
        <nav className="lv-setup-tabs lv-batch-tabs" aria-label="Buyer tabs">
          {buyerTabs.map((value) => (
            <button
              key={value}
              type="button"
              aria-current={value === tab ? 'page' : undefined}
              onClick={() => setTab(value)}
            >
              {buyerTabLabels[value]}
              <span className="lv-setup-tab-count">
                {data ? data.counts[value].toLocaleString('en-NG') : '–'}
              </span>
            </button>
          ))}
        </nav>
        <div className="lv-setup-table-tools lv-batch-filters lv-buyers-tools">
          <label className="lv-setup-search">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">Search buyers</span>
            <input
              type="search"
              placeholder="Name, phone, email or buyer ID"
              title="Type the whole phone number or email to find it"
              value={text}
              maxLength={120}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <select
            className="agn-input"
            aria-label="Usual hub"
            value={locationId}
            onChange={(e) => setLocation(e.target.value)}
          >
            <option value="">Any hub</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <select
            className="agn-input"
            aria-label="Total spent"
            value={spent}
            onChange={(e) => setSpent(e.target.value as BuyerSpentBand | '')}
          >
            <option value="">Any total spent</option>
            {(Object.keys(buyerSpentBands) as BuyerSpentBand[]).map((b) => (
              <option key={b} value={b}>
                {buyerSpentBandLabels[b]}
              </option>
            ))}
          </select>
          <select
            className="agn-input"
            aria-label="Strikes"
            value={strikes}
            onChange={(e) => setStrikes(e.target.value)}
          >
            <option value="">Any strikes</option>
            <option value="0">No strikes</option>
            <option value="1">1 strike</option>
            <option value="2">2 strikes</option>
            <option value="3">3 strikes</option>
          </select>
          <select
            className="agn-input"
            aria-label="Sort by"
            value={sort}
            onChange={(e) => setSort(e.target.value as BuyerSort)}
          >
            {buyerSorts.map((s) => (
              <option key={s} value={s}>
                Sort by {sortLabels[s]}
              </option>
            ))}
          </select>
          <div className="lv-lots-filter lv-buyers-columns" data-menu>
            <button
              type="button"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <Columns3 size={16} aria-hidden="true" /> Columns
            </button>
            {menu && (
              <div className="lv-lots-menu lv-lots-menu--right">
                {buyerListColumns.map((c) => (
                  <label key={c}>
                    <input
                      type="checkbox"
                      checked={show(c)}
                      onChange={(e) => toggle(c, e.target.checked)}
                    />
                    {buyerListColumnLabels[c]}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
        {problem && (
          <p className="lv-setup-alert" role="alert">
            {problem}
          </p>
        )}
        {(!online || (page.error && data)) && (
          <p className="lv-setup-inline-note" role="status">
            {online
              ? 'Couldn’t refresh. Showing the last list.'
              : 'You’re offline. Showing the last list.'}
          </p>
        )}
        {data && !data.statsReady && (
          <p className="lv-setup-inline-note" role="status">
            Some figures are still being worked out and will update within a few
            minutes.
          </p>
        )}
        {!data ? (
          <LoadState error={page.error} onRetry={page.reload} rows />
        ) : !rows.length ? (
          <div className="lv-setup-state">
            {filtered ? (
              <p>
                No buyers match.{' '}
                <button type="button" className="lv-setup-link" onClick={clear}>
                  Clear filters
                </button>
              </p>
            ) : (
              <p>{emptyText[tab]}</p>
            )}
          </div>
        ) : (
          <div className="lv-setup-scroll">
            <table className="lv-setup-table lv-buyers-table">
              <thead>
                <tr>
                  <th scope="col">Buyer</th>
                  {show('segment') && <th scope="col">Segment</th>}
                  {show('verified') && <th scope="col">Verified</th>}
                  {show('wallet') && (
                    <th scope="col" className="lv-setup-right">
                      Wallet
                    </th>
                  )}
                  {show('won') && (
                    <th scope="col" className="lv-setup-right">
                      Lots won
                    </th>
                  )}
                  {show('spent') && (
                    <th scope="col" className="lv-setup-right">
                      Total spent
                    </th>
                  )}
                  {show('strikes') && <th scope="col">Strikes</th>}
                  {show('active') && <th scope="col">Last active</th>}
                  {show('joined') && <th scope="col">Joined</th>}
                  {show('status') && <th scope="col">Status</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div className="lv-buyer-cell">
                        <span className="lv-buyer-avatar" aria-hidden="true">
                          {r.initials}
                        </span>
                        <div>
                          <a
                            className="lv-buyer-name"
                            href={'/buyers/' + r.id}
                            onClick={(e) => {
                              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                              e.preventDefault();
                              onOpen(r.id);
                            }}
                          >
                            {r.name}
                          </a>
                          <small>
                            {[r.buyerNumber, r.phone, r.hub]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </div>
                      </div>
                    </td>
                    {show('segment') && (
                      <td>
                        <span
                          className="lv-buyer-segment"
                          data-segment={r.segment}
                        >
                          {buyerSegmentLabels[r.segment]}
                        </span>
                      </td>
                    )}
                    {show('verified') && (
                      <td className="lv-batch-nowrap">
                        {buyerVerificationLabels[r.verified]}
                      </td>
                    )}
                    {show('wallet') && (
                      <td className="lv-setup-right lv-buyer-num">
                        {r.walletKobo === null
                          ? '–'
                          : formatNaira(Math.floor(r.walletKobo / 100) * 100)}
                      </td>
                    )}
                    {show('won') && (
                      <td className="lv-setup-right lv-buyer-num">
                        {r.lotsWon.toLocaleString('en-NG')}
                      </td>
                    )}
                    {show('spent') && (
                      <td className="lv-setup-right lv-buyer-num">
                        <b>{wholeNaira(r.totalSpentKobo)}</b>
                      </td>
                    )}
                    {show('strikes') && (
                      <td>
                        <Strikes value={r.activeStrikes} />
                      </td>
                    )}
                    {show('active') && (
                      <td className="lv-batch-nowrap">
                        {lastActive(r.lastActiveAt)}
                      </td>
                    )}
                    {show('joined') && (
                      <td className="lv-batch-nowrap">
                        {monthYear.format(new Date(r.joinedAt))}
                      </td>
                    )}
                    {show('status') && (
                      <td>
                        <StatusBadge status={r.status} />
                        {r.walletFrozen && (
                          <span className="lv-wal-status lv-wal-status--frozen lv-buyer-frozen">
                            Wallet frozen
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && rows.length > 0 && (
          <footer className="lv-buyers-foot">
            <span>
              Showing {start.toLocaleString('en-NG')}–
              {(start + rows.length - 1).toLocaleString('en-NG')}
              {total !== undefined && ` of ${total.toLocaleString('en-NG')}`} ·
              sorted by {sortLabels[sort]}
            </span>
            {(pager.page > 1 || data.nextCursor) && (
              <nav aria-label="Buyer pages">
                <Button
                  variant="secondary"
                  size="small"
                  disabled={pager.page === 1}
                  onClick={pager.previous}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="small"
                  disabled={!data.nextCursor}
                  onClick={() => pager.next(data.nextCursor)}
                >
                  Next
                </Button>
              </nav>
            )}
          </footer>
        )}
      </section>
    </section>
  );
}
