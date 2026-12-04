'use client';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  buyerDetailTabLabels,
  buyerDetailTabs,
  buyerSegmentLabels,
  formatNaira,
  type BuyerDetail,
  type BuyerDetailTab,
  type BuyerRecordTab,
  type BuyerTabRow,
  type StrikeReasonOption,
} from '@auction-ng/shared';
import type { BuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import type { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import type { createLedgerExplorerClient } from '@auction-ng/api-client/ledger-explorer';
import { FreezeDialog } from '../finance/wallet-page';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  fieldErrors,
  LoadState,
  Pager,
  useBatchLoad,
  useCursor,
} from '../batches/batch-ui';
import { openStaffPage } from '../batches/batches-area';
import { lastActive } from './buyers-list';
import { EmailViewDialog, SendEmailDialog } from './send-email-dialog';

/** Exact Naira to the nearest naira, like ₦174,510 (owner, 2026-12-02). */
const wholeNaira = (kobo: number) => formatNaira(Math.round(kobo / 100) * 100);
const noteFieldId = (buyerId: string) => 'lv-buyer-note-' + buyerId;

/** Buyer page data refreshes quietly this often while open (real time). */
const LIVE_MS = 15_000;

type StaffClient = ReturnType<typeof createStaffAdminClient>;

const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});
const dayYear = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** Bar labels like the mockup: ₦142k, ₦1.2M. */
const barLabel = (kobo: number) => {
  const naira = kobo / 100;
  if (naira >= 1_000_000)
    return '₦' + (Math.round(naira / 100_000) / 10).toString() + 'M';
  if (naira >= 1_000) return '₦' + Math.round(naira / 1_000).toString() + 'k';
  return formatNaira(kobo);
};
const monthName = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
});
const monthYearName = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});
const when = (iso: string) => {
  const at = new Date(iso);
  return `${day.format(at)} ${time.format(at)}`;
};
const naira = (kobo: number | null) =>
  kobo === null ? '–' : formatNaira(kobo);
const signed = (kobo: number) =>
  kobo > 0
    ? '+' + formatNaira(kobo)
    : kobo < 0
      ? '−' + formatNaira(-kobo)
      : '–';
const plain = (value: string) => {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const words: Record<string, string> = {
  pending: 'Unpaid',
  paid: 'Paid',
  refunded: 'Refunded',
  booked: 'Booked',
  ready: 'Ready',
  collected: 'Collected',
  cancelled: 'Cancelled',
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  topup: 'Top-up',
  hold: 'Money held for a bid',
  release: 'Hold released',
  debit: 'Win paid',
  refund: 'Refund',
  payout: 'Withdrawal',
  storage_receipt: 'Storage fee',
  queued: 'Queued',
  sent: 'Sent',
  delivered: 'Delivered',
  opened: 'Opened',
  clicked: 'Clicked',
  bounced: 'Bounced',
  complained: 'Marked as spam',
  failed: 'Failed',
  suppressed: 'Not sent',
};
const word = (value: string) => words[value] ?? plain(value);
const tone = (value: string) =>
  ['paid', 'collected', 'delivered', 'opened', 'clicked', 'resolved'].includes(
    value,
  )
    ? 'good'
    : ['bounced', 'complained', 'failed', 'pending', 'cancelled'].includes(
          value,
        )
      ? 'bad'
      : 'plain';
function Chip({ value, label }: { value: string; label?: string }) {
  return (
    <span className="lv-buyer-chip" data-tone={tone(value)}>
      {label ?? word(value)}
    </span>
  );
}

export function buyerPagePath(id: string, tab: BuyerDetailTab = 'overview') {
  return '/buyers/' + id + (tab === 'overview' ? '' : '/' + tab);
}

/** Buyer page (owner decisions 2026-12-01): /buyers/:id and /buyers/:id/:tab. */
export function BuyerPage({
  id,
  tab,
  client,
  staff,
  ledger,
  permissions,
  online,
  go,
  onOpenRisk,
  onNotice,
}: {
  id: string;
  tab: BuyerDetailTab;
  client: BuyersAdminClient;
  staff: StaffClient;
  /** Wallet freeze state and actions, for staff with wallets.freeze. */
  ledger?: ReturnType<typeof createLedgerExplorerClient>;
  permissions: readonly string[];
  online: boolean;
  go: (path: string) => void;
  onOpenRisk?: () => void;
  onNotice: (message: string) => void;
}) {
  const [version, setVersion] = useState(0);
  const head = useBatchLoad(
    () => client.detail(id),
    [client, id, version],
    LIVE_MS,
  );
  const [action, setAction] = useState<
    'strike' | 'suspend' | 'activate' | undefined
  >();
  const [phone, setPhone] = useState<string>();
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState('');
  const canManage = permissions.includes('buyers.manage');
  const canEmail = permissions.includes('buyers.email');
  const [emailing, setEmailing] = useState(false);
  const canReveal = permissions.includes('buyers.contact');
  // Freeze and unfreeze live with the wallet (Wallets and ledger part 2);
  // the buyer page offers them too, only to staff who may use them.
  const canFreeze = Boolean(ledger) && permissions.includes('wallets.freeze');
  const wallet = useBatchLoad(
    () => (canFreeze && ledger ? ledger.wallet(id) : Promise.resolve(null)),
    [canFreeze, ledger, id, version],
    LIVE_MS,
  );
  const [freezing, setFreezing] = useState<'freeze' | 'unfreeze'>();
  const b = head.data;
  const changed = (message: string) => {
    setAction(undefined);
    setVersion((v) => v + 1);
    onNotice(message);
  };
  async function reveal() {
    setRevealing(true);
    setRevealError('');
    try {
      const r = await client.revealPhone(id);
      setPhone(r.phone ?? 'No phone number');
    } catch (failure) {
      setRevealError(
        Object.values(fieldErrors(failure))[0] ?? 'Couldn’t reveal it.',
      );
    } finally {
      setRevealing(false);
    }
  }
  if (!b)
    return (
      <section className="lv-buyer-page" aria-label="Buyer">
        <Crumbs go={go} />
        <LoadState error={head.error} onRetry={head.reload} />
      </section>
    );
  return (
    <section className="lv-buyer-page" aria-labelledby="lv-buyer-name">
      <Crumbs go={go} name={b.name} />
      <header className="lv-buyer-head">
        <span
          className="lv-buyer-avatar lv-buyer-avatar--large"
          aria-hidden="true"
        >
          {b.initials}
        </span>
        <div className="lv-buyer-title">
          <h1 id="lv-buyer-name">{b.name}</h1>
          <p className="lv-buyer-facts">
            <span>{b.buyerNumber}</span>
            <span className="lv-buyer-status" data-status={b.status}>
              {b.status === 'suspended'
                ? b.suspendedUntil
                  ? `Suspended until ${dayYear.format(new Date(b.suspendedUntil))}`
                  : 'Suspended'
                : b.status === 'flagged'
                  ? 'Flagged'
                  : 'Active'}
            </span>
            {wallet.data?.frozen && (
              <span className="lv-wal-status lv-wal-status--frozen">
                Wallet frozen
              </span>
            )}
            <span className="lv-buyer-plain">
              {buyerSegmentLabels[b.segment]} buyer
            </span>
            {b.verified.bvn && (
              <span className="lv-buyer-segment" data-segment="reseller">
                BVN verified
              </span>
            )}
            {b.phone && (
              <span className="lv-buyer-num">
                {phone ?? b.phone}
                {canReveal && !phone && (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="lv-buyer-link"
                      disabled={!online || revealing}
                      onClick={() => void reveal()}
                    >
                      Reveal
                    </button>{' '}
                    <small>(logged)</small>
                  </>
                )}
              </span>
            )}
          </p>
          {revealError && (
            <p className="agn-field-error" role="alert">
              {revealError}
            </p>
          )}
        </div>
        <div className="lv-buyer-actions">
          {canEmail && (
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => setEmailing(true)}
            >
              Send email
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              if (tab !== 'overview') go(buyerPagePath(id));
              setTimeout(
                () => document.getElementById(noteFieldId(id))?.focus(),
                50,
              );
            }}
          >
            Add note
          </Button>
          {onOpenRisk && (
            <Button variant="secondary" onClick={onOpenRisk}>
              Risk
            </Button>
          )}
          {wallet.data?.can.freeze && (
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => setFreezing('freeze')}
            >
              Freeze wallet
            </Button>
          )}
          {wallet.data?.can.unfreeze && (
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => setFreezing('unfreeze')}
            >
              Unfreeze wallet
            </Button>
          )}
          {canManage && (
            <>
              <Button
                variant="secondary"
                disabled={!online}
                onClick={() => setAction('strike')}
              >
                Add strike
              </Button>
              {b.status === 'suspended' ? (
                <Button
                  disabled={!online}
                  onClick={() => setAction('activate')}
                >
                  Reactivate
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  className="lv-buyer-danger"
                  disabled={!online}
                  onClick={() => setAction('suspend')}
                >
                  Suspend
                </Button>
              )}
            </>
          )}
        </div>
      </header>

      {freezing && wallet.data && ledger && (
        <FreezeDialog
          wallet={wallet.data}
          action={freezing}
          client={ledger}
          online={online}
          onClose={() => setFreezing(undefined)}
          onDone={(message) => {
            setFreezing(undefined);
            setVersion((v) => v + 1);
            onNotice(message);
          }}
        />
      )}
      <Cards b={b} canOpenWallet={permissions.includes('wallets.read')} />

      <nav className="lv-setup-tabs lv-buyer-tabs" aria-label="Buyer page">
        {buyerDetailTabs
          .filter(
            (t) => t !== 'tickets' || permissions.includes('support.manage'),
          )
          .map((t) => {
            const n =
              t === 'overview' || t === 'wallet' || t === 'activity'
                ? undefined
                : b.counts[t];
            return (
              <a
                key={t}
                href={buyerPagePath(id, t)}
                aria-current={t === tab ? 'page' : undefined}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  go(buyerPagePath(id, t));
                }}
              >
                {buyerDetailTabLabels[t]}
                {n !== undefined && (
                  <span className="lv-setup-tab-count">
                    {n.toLocaleString('en-NG')}
                  </span>
                )}
              </a>
            );
          })}
      </nav>

      {tab === 'overview' ? (
        <Overview
          b={b}
          client={client}
          go={go}
          online={online}
          version={version}
          canSupport={permissions.includes('support.manage')}
          onNote={() => setVersion((v) => v + 1)}
        />
      ) : (
        <RecordTab
          key={tab + version}
          id={id}
          tab={tab}
          client={client}
          online={online}
          canEmail={canEmail}
          onNote={() => setVersion((v) => v + 1)}
        />
      )}

      {canEmail && (
        <SendEmailDialog
          open={emailing}
          b={b}
          client={client}
          online={online}
          onClose={() => setEmailing(false)}
          onSent={(message) => {
            setEmailing(false);
            changed(message);
          }}
        />
      )}
      <ActionDialog
        action={action}
        b={b}
        staff={staff}
        client={client}
        online={online}
        onClose={() => setAction(undefined)}
        onDone={changed}
      />
    </section>
  );
}

function Crumbs({ go, name }: { go: (path: string) => void; name?: string }) {
  return (
    <nav className="lv-buyer-crumbs" aria-label="Breadcrumb">
      <a
        href="/buyers"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          go('/buyers');
        }}
      >
        Buyers
      </a>
      {name && (
        <>
          <span aria-hidden="true"> › </span>
          <span aria-current="page">{name}</span>
        </>
      )}
    </nav>
  );
}

function Cards({
  b,
  canOpenWallet,
}: {
  b: BuyerDetail;
  canOpenWallet: boolean;
}) {
  const c = b.cards;
  const percent = (part: number, whole: number) =>
    whole ? `${Math.round((part * 1000) / whole) / 10}%` : '–';
  return (
    <div className="lv-batch-kpis lv-buyer-cards">
      <div className="lv-batch-kpi">
        <span>Wallet</span>
        <b className="lv-buyer-num">{naira(c.walletAvailableKobo)}</b>
        <small>
          {c.walletHeldKobo === null
            ? 'Couldn’t be read'
            : c.walletHeldKobo
              ? `${formatNaira(c.walletHeldKobo)} held for bids`
              : 'nothing held'}
        </small>
        {canOpenWallet && (
          <a
            className="lv-buyer-wallet-link"
            href={`/finance/wallets/${b.id}`}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              openStaffPage('finance', `/finance/wallets/${b.id}`);
            }}
          >
            Open wallet
          </a>
        )}
      </div>
      <div className="lv-batch-kpi">
        <span>Lots won</span>
        <b className="lv-buyer-num">{c.lotsWon.toLocaleString('en-NG')}</b>
        <small>of {c.lotsBidOn.toLocaleString('en-NG')} bid on</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Total spent</span>
        <b className="lv-buyer-num">{wholeNaira(c.totalSpentKobo)}</b>
        <small>
          {c.firstWinAt
            ? `since ${monthName.format(new Date(c.firstWinAt))} ${new Date(c.firstWinAt).getUTCFullYear()}`
            : 'no wins yet'}
        </small>
      </div>
      <div className="lv-batch-kpi">
        <span>Average win</span>
        <b className="lv-buyer-num">{naira(c.averageWinKobo)}</b>
        <small>hammer price</small>
      </div>
      <div className="lv-batch-kpi">
        <span>Collected within 5 days</span>
        <b className="lv-buyer-num">{percent(c.pickupsOnTime, c.pickupsDue)}</b>
        <small>
          {c.pickupsDue
            ? `${c.pickupsOnTime} of ${c.pickupsDue}`
            : 'nothing due yet'}
        </small>
      </div>
    </div>
  );
}

function Overview({
  b,
  client,
  go,
  online,
  version,
  canSupport,
  onNote,
}: {
  canSupport: boolean;
  b: BuyerDetail;
  client: BuyersAdminClient;
  go: (path: string) => void;
  online: boolean;
  version: number;
  onNote: () => void;
}) {
  const id = b.id;
  const spend = useBatchLoad(() => client.spend(id), [client, id], LIVE_MS);
  const invoices = useBatchLoad(
    () => client.records(id, 'invoices', { limit: 5 }),
    [client, id],
    LIVE_MS,
  );
  const wallet = useBatchLoad(
    () => client.records(id, 'wallet', { limit: 5 }),
    [client, id],
    LIVE_MS,
  );
  const notes = useBatchLoad(
    () => client.records(id, 'notes', { limit: 3 }),
    [client, id, version],
    LIVE_MS,
  );
  const tickets = useBatchLoad(
    () =>
      canSupport
        ? client.records(id, 'tickets', { limit: 3 })
        : Promise.resolve({ items: [], nextCursor: null }),
    [client, id, canSupport],
    LIVE_MS,
  );
  const strikes = useBatchLoad(
    () => client.records(id, 'strikes', { limit: 5 }),
    [client, id, version],
    LIVE_MS,
  );
  return (
    <div className="lv-buyer-overview">
      <div className="lv-buyer-main">
        <section className="lv-setup-card lv-buyer-panel">
          <h2>Spend per month</h2>
          {spend.data ? (
            <SpendChart months={spend.data.months} />
          ) : (
            <LoadState error={spend.error} onRetry={spend.reload} />
          )}
        </section>

        <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
          <div className="lv-buyer-panel-head">
            <h2>Recent invoices</h2>
            {b.counts.invoices > 0 && (
              <PanelLink onClick={() => go(buyerPagePath(id, 'invoices'))}>
                All {b.counts.invoices.toLocaleString('en-NG')}
              </PanelLink>
            )}
          </div>
          {invoices.data ? (
            invoices.data.items.length ? (
              <InvoiceTable rows={invoices.data.items} />
            ) : (
              <p className="lv-buyer-empty">No invoices yet.</p>
            )
          ) : (
            <LoadState error={invoices.error} onRetry={invoices.reload} rows />
          )}
        </section>

        <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
          <div className="lv-buyer-panel-head">
            <h2>Wallet movements</h2>
            <PanelLink onClick={() => go(buyerPagePath(id, 'wallet'))}>
              Full ledger
            </PanelLink>
          </div>
          {wallet.data ? (
            wallet.data.items.length ? (
              <WalletTable rows={wallet.data.items} />
            ) : (
              <p className="lv-buyer-empty">No wallet movements yet.</p>
            )
          ) : (
            <LoadState error={wallet.error} onRetry={wallet.reload} rows />
          )}
        </section>
      </div>

      <aside className="lv-buyer-side" aria-label="About this buyer">
        <section className="lv-setup-card lv-buyer-panel">
          <h2>Profile and identity</h2>
          <dl className="lv-buyer-profile">
            <dt>Phone</dt>
            <dd>
              {b.phone ?? '–'}
              {b.phone && b.verified.phone ? ' · verified' : ''}
            </dd>
            <dt>Email</dt>
            <dd>
              <span className="lv-buyer-break">{b.email ?? '–'}</span>
              {b.emailStatus !== 'ok' ? (
                <span className="lv-buyer-bad">
                  {' · '}
                  {b.emailStatus === 'bounced'
                    ? 'not reachable (bounced)'
                    : 'not reachable (marked as spam)'}
                </span>
              ) : b.verified.email ? (
                ' · verified'
              ) : (
                ' · not verified'
              )}
            </dd>
            <dt>BVN</dt>
            <dd>{b.bvn ?? 'Not added'}</dd>
            <dt>Top-up account</dt>
            <dd>
              {b.topUpAccount
                ? `${b.topUpAccount.bank} ${b.topUpAccount.number}`
                : 'Not opened'}
            </dd>
            <dt>Usual hub</dt>
            <dd>{b.usualHub ?? '–'}</dd>
            <dt>Device</dt>
            <dd>{b.device ?? '–'}</dd>
            <dt>News and offers</dt>
            <dd>{b.newsAndOffers ? 'Yes' : 'No'}</dd>
            <dt>Last active</dt>
            <dd>{lastActive(b.lastActiveAt)}</dd>
            <dt>Joined</dt>
            <dd>{dayYear.format(new Date(b.joinedAt))}</dd>
          </dl>
        </section>

        <section className="lv-setup-card lv-buyer-panel">
          <div className="lv-buyer-panel-head lv-buyer-panel-head--tight">
            <h2>Notes</h2>
            {b.counts.notes > 3 && (
              <PanelLink onClick={() => go(buyerPagePath(id, 'notes'))}>
                All {b.counts.notes}
              </PanelLink>
            )}
          </div>
          {notes.data ? (
            <NoteList rows={notes.data.items} />
          ) : (
            <LoadState error={notes.error} onRetry={notes.reload} rows />
          )}
          <NoteForm
            buyerId={id}
            client={client}
            online={online}
            onSaved={onNote}
          />
        </section>

        {canSupport && (
          <section className="lv-setup-card lv-buyer-panel">
            <div className="lv-buyer-panel-head lv-buyer-panel-head--tight">
              <h2>Support</h2>
              {b.counts.tickets > 0 && (
                <PanelLink onClick={() => go(buyerPagePath(id, 'tickets'))}>
                  All {b.counts.tickets}
                </PanelLink>
              )}
            </div>
            {tickets.data ? (
              tickets.data.items.length ? (
                <ul className="lv-buyer-list">
                  {tickets.data.items.map((t) => (
                    <li key={t.id}>
                      <Chip value={t.status} />
                      <div>
                        <button
                          type="button"
                          className="lv-buyer-link lv-buyer-strong"
                          onClick={() =>
                            openStaffPage(
                              'support',
                              '/?section=support&conversation=' + t.id,
                            )
                          }
                        >
                          {t.subject || t.number}
                        </button>
                        <small>
                          {plain(t.topic)}
                          {t.assignee
                            ? ` · assigned to ${t.assignee}`
                            : ''} · {lastActive(t.updatedAt)}
                        </small>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="lv-buyer-hint">No support tickets.</p>
              )
            ) : (
              <LoadState error={tickets.error} onRetry={tickets.reload} rows />
            )}
          </section>
        )}

        <section className="lv-setup-card lv-buyer-panel">
          <h2>Strikes</h2>
          {strikes.data ? (
            strikes.data.items.some((s) => !s.revokedAt) ? (
              <ul className="lv-buyer-list">
                {strikes.data.items
                  .filter((s) => !s.revokedAt)
                  .map((s) => (
                    <li key={s.id}>
                      <div>
                        <span className="lv-buyer-strong">
                          {s.reasonLabel ?? 'Strike'}
                        </span>
                        <small>
                          {dayYear.format(new Date(s.createdAt))}
                          {s.issuedBy ? ` · ${s.issuedBy}` : ''}
                        </small>
                      </div>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="lv-buyer-hint">No active strikes.</p>
            )
          ) : (
            <LoadState error={strikes.error} onRetry={strikes.reload} rows />
          )}
        </section>
      </aside>
    </div>
  );
}

function PanelLink({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="lv-buyer-link" onClick={onClick}>
      {children}
    </button>
  );
}

function SpendChart({
  months,
}: {
  months: { month: string; totalKobo: number }[];
}) {
  const top = Math.max(...months.map((m) => m.totalKobo), 1);
  const label = (month: string) => new Date(month + '-01T00:00:00Z');
  const first = months[0];
  const last = months.at(-1);
  return (
    <>
      <p className="lv-buyer-sub">
        Paid invoices
        {first && last
          ? `, ${monthYearName.format(label(first.month))} to ${monthYearName.format(label(last.month))}`
          : ''}
      </p>
      <div
        className="lv-buyer-chart"
        role="img"
        aria-label={
          'Spend per month: ' +
          months
            .map(
              (m) =>
                `${monthName.format(label(m.month))} ${formatNaira(m.totalKobo)}`,
            )
            .join(', ')
        }
      >
        {months.map((m) => (
          <div key={m.month} className="lv-buyer-bar">
            <small className="lv-buyer-num">
              {m.totalKobo ? barLabel(m.totalKobo) : ''}
            </small>
            <span
              style={{
                height: `${Math.max((m.totalKobo / top) * 100, m.totalKobo ? 2 : 0)}%`,
              }}
            />
            <em>{monthName.format(label(m.month))}</em>
          </div>
        ))}
      </div>
    </>
  );
}

function InvoiceTable({ rows }: { rows: BuyerTabRow<'invoices'>[] }) {
  return (
    <div className="lv-setup-table-wrap">
      <table className="lv-setup-table lv-buyer-table">
        <thead>
          <tr>
            <th scope="col">Invoice</th>
            <th scope="col">Lots</th>
            <th scope="col" className="lv-setup-right">
              Total
            </th>
            <th scope="col">Payment</th>
            <th scope="col">Pickup</th>
            <th scope="col">Date</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <a
                  className="lv-buyer-link lv-buyer-strong"
                  href={'/orders/invoices/' + encodeURIComponent(r.number)}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                    e.preventDefault();
                    openStaffPage(
                      'invoices',
                      '/orders/invoices/' + encodeURIComponent(r.number),
                    );
                  }}
                >
                  {r.number}
                </a>
              </td>
              <td>{r.lots === 1 ? '1 lot' : `${r.lots} lots`}</td>
              <td className="lv-setup-right lv-buyer-num">
                {formatNaira(r.totalKobo)}
              </td>
              <td>
                <Chip value={r.status} />
              </td>
              <td>{r.pickup ? <Chip value={r.pickup} /> : '–'}</td>
              <td className="lv-batch-nowrap">
                {day.format(new Date(r.createdAt))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WalletTable({ rows }: { rows: BuyerTabRow<'wallet'>[] }) {
  return (
    <div className="lv-setup-table-wrap">
      <table className="lv-setup-table lv-buyer-table">
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Type</th>
            <th scope="col">Reference</th>
            <th scope="col" className="lv-setup-right">
              Available
            </th>
            <th scope="col" className="lv-setup-right">
              Held
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="lv-batch-nowrap">{when(r.createdAt)}</td>
              <td>{word(r.type)}</td>
              <td className="lv-buyer-ref">{r.reference}</td>
              <td
                className="lv-setup-right lv-buyer-num"
                data-sign={Math.sign(r.availableKobo)}
              >
                {signed(r.availableKobo)}
              </td>
              <td className="lv-setup-right lv-buyer-num">
                {signed(r.heldKobo)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NoteList({ rows }: { rows: BuyerTabRow<'notes'>[] }) {
  if (!rows.length)
    return <p className="lv-buyer-hint">No notes yet. Add one below.</p>;
  return (
    <ul className="lv-buyer-notes">
      {rows.map((n) => (
        <li key={n.id}>
          <p>{n.body}</p>
          <small>
            {n.author} · {dayYear.format(new Date(n.createdAt))}
            {n.mentions.length ? ` · told ${n.mentions.join(', ')}` : ''}
          </small>
        </li>
      ))}
    </ul>
  );
}

/** Note box with @mentions of staff who can see buyers. */
function NoteForm({
  buyerId,
  client,
  online,
  onSaved,
}: {
  buyerId: string;
  client: BuyersAdminClient;
  online: boolean;
  onSaved: () => void;
}) {
  const [text, setText] = useState('');
  const [staff, setStaff] = useState<{ id: string; name: string }[]>();
  const [query, setQuery] = useState<string>();
  const [picked, setPicked] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  useEffect(() => {
    if (query === undefined || staff) return;
    void client
      .mentionStaff()
      .then((r) => setStaff(r.items))
      .catch(() => setStaff([]));
  }, [query, staff, client]);
  const matches = useMemo(
    () =>
      query === undefined
        ? []
        : (staff ?? [])
            .filter((s) => s.name.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 6),
    [staff, query],
  );
  function track(value: string, caret: number) {
    setText(value);
    const m = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    setQuery(m ? (m[1] ?? '') : undefined);
  }
  function pick(person: { id: string; name: string }) {
    const el = document.getElementById(
      noteFieldId(buyerId),
    ) as HTMLTextAreaElement | null;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([^\s@]{0,40})$/, '');
    const next = `${before}@${person.name} ${text.slice(caret)}`;
    setText(next);
    setPicked((p) => (p.some((x) => x.id === person.id) ? p : [...p, person]));
    setQuery(undefined);
    setTimeout(() => el?.focus(), 0);
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    setError('');
    try {
      await client.addNote(buyerId, {
        idempotencyKey: key.current,
        body,
        // Only people still named in the text are told.
        mentions: picked
          .filter((p) => body.includes('@' + p.name))
          .map((p) => p.id),
      });
      key.current = crypto.randomUUID();
      setText('');
      setPicked([]);
      onSaved();
    } catch (failure) {
      setError(
        Object.values(fieldErrors(failure))[0] ?? 'The note wasn’t saved.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="lv-buyer-note-form" onSubmit={(e) => void save(e)}>
      <div className="lv-buyer-mention">
        <Textarea
          id={noteFieldId(buyerId)}
          label="Add a note for the team"
          hint="Type @ to tell a colleague. Notes are only seen by staff."
          value={text}
          maxLength={2000}
          rows={3}
          onChange={(e) =>
            track(
              e.target.value,
              e.target.selectionStart ?? e.target.value.length,
            )
          }
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery(undefined);
            if (e.key === 'Enter' && matches[0] && query !== undefined) {
              e.preventDefault();
              pick(matches[0]);
            }
          }}
        />
        {query !== undefined && matches.length > 0 && (
          <ul
            className="lv-buyer-mentions"
            role="listbox"
            aria-label="Mention a colleague"
          >
            {matches.map((s) => (
              <li key={s.id} role="option" aria-selected={false}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(s)}
                >
                  {s.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && (
        <p className="agn-field-error" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        variant="secondary"
        busy={busy}
        disabled={!online || !text.trim()}
      >
        Save note
      </Button>
    </form>
  );
}

const tabEmpty: Record<BuyerRecordTab, string> = {
  bids: 'This buyer hasn’t bid on anything yet.',
  invoices: 'No invoices yet.',
  wallet: 'No wallet movements yet.',
  pickups: 'Nothing to collect yet.',
  tickets: 'No support tickets.',
  strikes: 'No strikes. Good.',
  emails: 'No emails sent to this buyer yet.',
  notes: 'No notes yet.',
  activity: 'Nothing recorded yet.',
};

function RecordTab({
  id,
  tab,
  client,
  online,
  canEmail,
  onNote,
}: {
  id: string;
  tab: BuyerRecordTab;
  client: BuyersAdminClient;
  online: boolean;
  canEmail: boolean;
  onNote: () => void;
}) {
  const pager = useCursor();
  const [viewing, setViewing] = useState<string>();
  const page = useBatchLoad(
    () => client.records(id, tab, { cursor: pager.cursor, limit: 20 }),
    [client, id, tab, pager.cursor],
    LIVE_MS,
  );
  const rows = page.data?.items ?? [];
  return (
    <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
      <div className="lv-buyer-panel-head">
        <h2>{buyerDetailTabLabels[tab]}</h2>
      </div>
      {tab === 'notes' && (
        <div className="lv-buyer-pad">
          <NoteForm
            buyerId={id}
            client={client}
            online={online}
            onSaved={onNote}
          />
        </div>
      )}
      {!page.data ? (
        <LoadState error={page.error} onRetry={page.reload} rows />
      ) : !rows.length ? (
        <p className="lv-buyer-empty">{tabEmpty[tab]}</p>
      ) : (
        <TabRows
          tab={tab}
          rows={rows}
          onOpenEmail={canEmail ? setViewing : undefined}
        />
      )}
      {tab === 'emails' && canEmail && (
        <EmailViewDialog
          buyerId={id}
          emailId={viewing}
          client={client}
          onClose={() => setViewing(undefined)}
        />
      )}
      <div className="lv-buyer-pad">
        <Pager
          page={pager.page}
          next={!!page.data?.nextCursor}
          onPrevious={pager.previous}
          onNext={() => pager.next(page.data?.nextCursor)}
          label={buyerDetailTabLabels[tab] + ' pages'}
        />
      </div>
    </section>
  );
}

function TabRows({
  tab,
  rows,
  onOpenEmail,
}: {
  tab: BuyerRecordTab;
  rows: unknown[];
  onOpenEmail?: (id: string) => void;
}) {
  switch (tab) {
    case 'invoices':
      return <InvoiceTable rows={rows as BuyerTabRow<'invoices'>[]} />;
    case 'wallet':
      return <WalletTable rows={rows as BuyerTabRow<'wallet'>[]} />;
    case 'notes':
      return (
        <div className="lv-buyer-pad">
          <NoteList rows={rows as BuyerTabRow<'notes'>[]} />
        </div>
      );
    case 'bids':
      return (
        <Table
          head={['Lot', 'Bids', 'Highest bid', 'Last bid', 'Result']}
          right={[1, 2]}
          rows={(rows as BuyerTabRow<'bids'>[]).map((r) => [
            r.lotId,
            <a
              key="lot"
              className="lv-buyer-link lv-buyer-strong"
              href={'/lots/' + r.lotId}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                openStaffPage('inventory', '/lots/' + r.lotId);
              }}
            >
              {r.title}
              <small>{r.lotNumber}</small>
            </a>,
            r.bids.toLocaleString('en-NG'),
            formatNaira(r.topBidKobo),
            when(r.lastBidAt),
            r.result === 'won' ? (
              <Chip
                key="r"
                value="paid"
                label={`Won · ${naira(r.hammerKobo)}`}
              />
            ) : r.result === 'lost' ? (
              <Chip key="r" value="plain" label="Lost" />
            ) : (
              <Chip key="r" value="open" label="Still open" />
            ),
          ])}
        />
      );
    case 'pickups':
      return (
        <Table
          head={['Invoice', 'Hub', 'Status', 'Slot', 'Collected']}
          rows={(rows as BuyerTabRow<'pickups'>[]).map((r) => [
            r.id,
            r.invoiceNumber,
            r.hub,
            <Chip key="s" value={r.status} />,
            r.slotAt ? when(r.slotAt) : '–',
            r.collectedAt ? when(r.collectedAt) : '–',
          ])}
        />
      );
    case 'tickets':
      return (
        <Table
          head={[
            'Ticket',
            'Subject',
            'Topic',
            'Assigned to',
            'Status',
            'Updated',
          ]}
          rows={(rows as BuyerTabRow<'tickets'>[]).map((r) => [
            r.id,
            <button
              key="t"
              type="button"
              className="lv-buyer-link lv-buyer-strong"
              onClick={() =>
                openStaffPage(
                  'support',
                  '/?section=support&conversation=' + r.id,
                )
              }
            >
              {r.number}
            </button>,
            r.subject,
            plain(r.topic),
            r.assignee ?? '–',
            <Chip key="s" value={r.status} />,
            when(r.updatedAt),
          ])}
        />
      );
    case 'strikes':
      return (
        <Table
          head={['Reason', 'Note', 'Given by', 'Date', 'Status']}
          rows={(rows as BuyerTabRow<'strikes'>[]).map((r) => [
            r.id,
            r.reasonLabel ?? 'Not given',
            r.note || '–',
            r.issuedBy ?? 'System',
            dayYear.format(new Date(r.createdAt)),
            r.revokedAt ? (
              <Chip key="s" value="plain" label="Revoked" />
            ) : (
              <Chip key="s" value="bounced" label="Active" />
            ),
          ])}
        />
      );
    case 'emails':
      return (
        <Table
          head={['Date', 'Subject', 'Type', 'Sent by', 'Status']}
          rows={(rows as BuyerTabRow<'emails'>[]).map((r) => [
            r.id,
            when(r.createdAt),
            onOpenEmail ? (
              <button
                key="s"
                type="button"
                className="lv-buyer-link lv-buyer-strong"
                onClick={() => onOpenEmail(r.id)}
              >
                {r.subject}
              </button>
            ) : (
              r.subject
            ),
            r.kind === 'news' ? 'News and offers' : 'Service',
            r.sentBy ?? 'System',
            <Chip key="s" value={r.status} />,
          ])}
        />
      );
    case 'activity':
      return (
        <Table
          head={['When', 'What happened', 'By']}
          rows={(rows as BuyerTabRow<'activity'>[]).map((r) => [
            r.id,
            when(r.createdAt),
            r.label,
            r.actor ?? 'System or the buyer',
          ])}
        />
      );
  }
}

function Table({
  head,
  rows,
  right = [],
}: {
  head: string[];
  /** Each row starts with its key. */
  rows: [string, ...ReactNode[]][];
  right?: number[];
}) {
  return (
    <div className="lv-setup-table-wrap">
      <table className="lv-setup-table lv-buyer-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={right.includes(i) ? 'lv-setup-right' : undefined}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([key, ...cells]) => (
            <tr key={key}>
              {cells.map((cell, i) => (
                <td
                  key={i}
                  className={
                    right.includes(i)
                      ? 'lv-setup-right lv-buyer-num'
                      : undefined
                  }
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Lagos date (YYYY-MM-DD) a number of days from now. */
function lagosDate(days: number) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}

function ActionDialog({
  action,
  b,
  staff,
  client,
  online,
  onClose,
  onDone,
}: {
  action: 'strike' | 'suspend' | 'activate' | undefined;
  b: BuyerDetail;
  staff: StaffClient;
  client: BuyersAdminClient;
  online: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  // The list staff edit in Fees and rules (2026-12-02).
  const [reasons, setReasons] = useState<StrikeReasonOption[]>([]);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (action !== 'strike') return;
    let active = true;
    client
      .strikeReasons()
      .then((r) => {
        if (!active) return;
        setReasons(r.items);
        setReason((current) => current || r.items[0]?.code || '');
      })
      .catch(() => active && setReasons([]));
    return () => {
      active = false;
    };
  }, [action, client]);
  const [note, setNote] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const key = useRef(crypto.randomUUID());
  useEffect(() => {
    setNote('');
    setUntil('');
    setErrors({});
    key.current = crypto.randomUUID();
  }, [action]);
  if (!action) return null;
  const strikeNumber = b.activeStrikes + 1;
  const title =
    action === 'strike'
      ? 'Add a strike'
      : action === 'suspend'
        ? `Suspend ${b.name}`
        : `Reactivate ${b.name}`;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await staff.buyerAction({
        id: b.id,
        operation: action === 'activate' ? 'activate' : (action ?? 'strike'),
        idempotencyKey: key.current,
        reason: note.trim(),
        expectedUpdatedAt: b.updatedAt,
        ...(action === 'strike' ? { reasonCode: reason } : {}),
        // 9:00 in Lagos on the chosen day.
        ...(action === 'suspend' && until
          ? { until: `${until}T08:00:00.000Z` }
          : {}),
      });
      onDone(
        action === 'strike'
          ? strikeNumber >= 3
            ? 'Strike added. That’s 3 strikes, so the account is now suspended.'
            : `Strike added (${strikeNumber} of 3).`
          : action === 'suspend'
            ? 'Account suspended. We emailed the buyer to say it’s paused.'
            : 'Account reactivated.',
      );
    } catch (failure) {
      setErrors(fieldErrors(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={title}>
      <form className="lv-buyer-dialog" onSubmit={(e) => void submit(e)}>
        {action === 'strike' && (
          <>
            <Select
              label="Reason"
              value={reason}
              error={errors.reasonCode}
              onChange={(e) => setReason(e.target.value)}
            >
              {reasons.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </Select>
            <p className="lv-buyer-hint">
              This will be strike {Math.min(strikeNumber, 3)} of 3.
              {strikeNumber >= 3
                ? ' A third strike suspends bidding, Buy Now and withdrawals straight away.'
                : ' Three active strikes suspend the account.'}
            </p>
          </>
        )}
        {action === 'suspend' && (
          <>
            <p className="lv-buyer-hint">
              Bidding, Buy Now and withdrawals stop and the buyer is signed out.
              We email them to say the account is paused; your note isn’t
              included.
            </p>
            <Input
              type="date"
              label="Ends on (optional)"
              hint="Leave empty to keep it suspended until someone reactivates it. It reopens at 9:00 Lagos time."
              value={until}
              min={lagosDate(1)}
              max={lagosDate(365)}
              error={errors.until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </>
        )}
        {action === 'activate' && (
          <p className="lv-buyer-hint">
            The buyer can sign in, bid and withdraw again.
            {b.activeStrikes >= 3
              ? ' They have 3 active strikes, so revoke one in Fraud and risk first.'
              : ''}
          </p>
        )}
        <Textarea
          label={action === 'strike' ? 'Note' : 'Why?'}
          hint="At least 5 characters. Staff only; saved in the audit log."
          value={note}
          maxLength={1000}
          rows={3}
          required
          onChange={(e) => setNote(e.target.value)}
        />
        {errors.form && (
          <p className="agn-field-error" role="alert">
            {errors.form}
          </p>
        )}
        <div className="lv-buyer-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={action === 'activate' ? 'primary' : 'danger'}
            busy={busy}
            disabled={
              !online ||
              note.trim().length < 5 ||
              (action === 'strike' && !reason)
            }
          >
            {action === 'strike'
              ? 'Add strike'
              : action === 'suspend'
                ? 'Suspend account'
                : 'Reactivate account'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
