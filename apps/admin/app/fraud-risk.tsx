'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  RISK_RULE_ACTIONS,
  RISK_RULE_INFO,
  RISK_RULE_KEYS,
  type RiskAccount,
  type RiskAccountRow,
  type RiskCounts,
  type RiskFlag,
  type RiskRule,
  type RiskRuleKey,
} from '@auction-ng/shared';
import { createRiskClient } from '@auction-ng/api-client/risk';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { Input } from '@auction-ng/ui/web/input';
import { ShieldAlert } from '@auction-ng/ui/web/icons';

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };
type Client = ReturnType<typeof createRiskClient>;
type Tab = 'flags' | 'watched' | 'held' | 'suspended' | 'strikes' | 'rules';
const REFRESH_EVENTS = ['giddydeal:staff-refresh', 'focus', 'online'] as const;

const ruleLabel = (key: RiskRuleKey) => RISK_RULE_INFO[key].label;
const severityLabel = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const actionLabel = {
  flag: 'Flag only',
  hold_withdrawals: 'Hold withdrawals',
  suspend: 'Suspend account',
} as const;
const autoText = {
  none: 'Flag only',
  held: 'Withdrawal held',
  suspended: 'Suspended',
} as const;
// Withdrawal rules run the moment a withdrawal is confirmed; the others are
// checked by the background scan every minute (2026-11-30).
const WITHDRAWAL_RULES: readonly RiskRuleKey[] = [
  'account_takeover',
  'money_in_out',
];
const unitLabel = { hours: 'hours', days: 'days', percent: '%', count: '' };
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
const problem = (cause: unknown) =>
  cause instanceof ApiError
    ? cause.message || 'That didn’t work. Reload and try again.'
    : 'Check your connection and try again.';
const unauthorized = (cause: unknown) => {
  if (cause instanceof ApiError && cause.status === 401)
    window.dispatchEvent(new Event('giddydeal:staff-unauthorized'));
};

/** Open high and medium flags for the sidebar badge. */
export function useRiskCount(
  { apiUrl, accessToken, deviceId }: Credentials,
  enabled: boolean,
) {
  const [counts, setCounts] = useState<RiskCounts>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const client = createRiskClient(apiUrl, { accessToken, deviceId });
    const read = () => {
      if (document.hidden || !navigator.onLine) return;
      client
        .counts()
        .then((value) => active && setCounts(value))
        .catch(unauthorized);
    };
    read();
    const timer = setInterval(read, 60000);
    for (const e of REFRESH_EVENTS) window.addEventListener(e, read);
    return () => {
      active = false;
      clearInterval(timer);
      for (const e of REFRESH_EVENTS) window.removeEventListener(e, read);
    };
  }, [apiUrl, accessToken, deviceId, enabled]);
  return counts;
}
export function RiskNavBadge({ count }: { count?: number }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setTarget(document.getElementById('overview-count-fraud-and-risk'));
  });
  return target && count
    ? createPortal(
        <b
          className="is-danger"
          title={`${count} open high-risk ${count === 1 ? 'flag' : 'flags'}`}
        >
          {count > 99 ? '99+' : count}
        </b>,
        target,
      )
    : null;
}

export function FraudRisk({
  credentials,
  online,
  canManage,
  canBuyers,
  isAdmin,
}: {
  credentials: Credentials;
  online: boolean;
  /** risk.manage: dismiss flags, watch and hold accounts. */
  canManage: boolean;
  /** buyers.manage: strike, suspend and reactivate. */
  canBuyers: boolean;
  /** Only admins change the rules. */
  isAdmin: boolean;
}) {
  const { apiUrl, accessToken, deviceId } = credentials;
  const client = useMemo(
    () => createRiskClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [tab, setTab] = useState<Tab>('flags');
  const [version, setVersion] = useState(0);
  const [counts, setCounts] = useState<RiskCounts>();
  const [flag, setFlag] = useState<RiskFlag>();
  const [account, setAccount] = useState<string>();
  const [notice, setNotice] = useState('');
  // Live search by buyer name or full email (2026-12-01), applied to the
  // open tab a moment after typing stops.
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const [linkedFlag] = useState(() =>
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('flag'),
  );
  useEffect(() => {
    let active = true;
    client
      .counts()
      .then((value) => active && setCounts(value))
      .catch(unauthorized);
    return () => {
      active = false;
    };
  }, [client, version]);
  const done = (message: string) => {
    setNotice(message);
    setFlag(undefined);
    refresh();
  };
  const tabs: [Tab, string, number | undefined][] = [
    ['flags', 'Flags', counts?.openFlags],
    ['watched', 'Watched', counts?.watched],
    ['held', 'Withdrawals held', counts?.held],
    ['suspended', 'Suspended', counts?.suspended],
    ['strikes', 'Strikes', undefined],
    ['rules', 'Rules', undefined],
  ];
  return (
    <section className="lv-risk" aria-label="Fraud and risk">
      <div className="lv-risk-head">
        <div>
          <p>
            Flags are raised the moment a risky pattern happens. High-risk ones
            can hold a withdrawal or suspend the account straight away, and
            every admin is told.
          </p>
        </div>
        <dl className="lv-risk-counts">
          <div data-tone={counts?.openHigh ? 'danger' : undefined}>
            <dt>Open flags</dt>
            <dd>{counts?.openFlags ?? '–'}</dd>
          </div>
          <div>
            <dt>Watched</dt>
            <dd>{counts?.watched ?? '–'}</dd>
          </div>
          <div>
            <dt>Suspended</dt>
            <dd>{counts?.suspended ?? '–'}</dd>
          </div>
        </dl>
      </div>
      {!online && (
        <p className="lv-risk-offline" role="status">
          You are offline. Showing the last loaded information; actions are
          paused until you reconnect.
        </p>
      )}
      {notice && (
        <p className="lv-risk-notice" role="status">
          {notice}
        </p>
      )}
      <div
        className="lv-staff-tabs lv-risk-tabs"
        role="group"
        aria-label="Fraud and risk sections"
      >
        {tabs.map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setNotice('');
            }}
          >
            {label}
            {count ? <span className="lv-risk-tab-count">{count}</span> : null}
          </button>
        ))}
      </div>
      {tab !== 'rules' && (
        <div className="lv-risk-search">
          <Input
            type="search"
            label="Search buyers"
            placeholder="Name, or full email address"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            hint={
              q
                ? `Showing results for “${q}”.`
                : 'Filters this tab as you type.'
            }
          />
        </div>
      )}
      {tab === 'flags' && (
        <FlagsPanel
          client={client}
          q={q}
          version={version}
          linkedFlag={linkedFlag}
          onOpen={setFlag}
        />
      )}
      {(tab === 'watched' || tab === 'held' || tab === 'suspended') && (
        <AccountsPanel
          key={tab}
          client={client}
          q={q}
          view={tab}
          version={version}
          onOpen={setAccount}
        />
      )}
      {tab === 'strikes' && (
        <StrikesPanel
          client={client}
          q={q}
          version={version}
          online={online}
          canRevoke={canBuyers}
          onDone={(message) => {
            setNotice(message);
            refresh();
          }}
        />
      )}
      {tab === 'rules' && (
        <RulesPanel
          client={client}
          editable={isAdmin && canManage && online}
          onSaved={(message) => {
            setNotice(message);
            refresh();
          }}
        />
      )}
      <Dialog
        open={!!flag}
        title={flag ? ruleLabel(flag.ruleKey) : 'Flag'}
        presentation="sheet"
        className="lv-risk-sheet"
        onClose={() => setFlag(undefined)}
      >
        {flag && (
          <FlagDetail
            flag={flag}
            client={client}
            credentials={credentials}
            online={online}
            canManage={canManage}
            canBuyers={canBuyers}
            onDone={done}
            onOpenAccount={(id) => {
              setFlag(undefined);
              setAccount(id);
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={!!account}
        title="Buyer risk"
        presentation="sheet"
        className="lv-risk-sheet"
        onClose={() => setAccount(undefined)}
      >
        {account && (
          <AccountDetail
            userId={account}
            client={client}
            credentials={credentials}
            online={online}
            canManage={canManage}
            canBuyers={canBuyers}
            version={version}
            onDone={(message) => {
              setNotice(message);
              refresh();
            }}
          />
        )}
      </Dialog>
    </section>
  );
}

function usePage<T extends { nextCursor: string | null }, I>(
  load: (cursor?: string) => Promise<T & { items: I[] }>,
  deps: unknown[],
) {
  const [items, setItems] = useState<I[]>();
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const read = useCallback((cursor?: string) => {
    setLoading(true);
    setError('');
    load(cursor)
      .then((page) => {
        setItems((old) =>
          cursor ? [...(old ?? []), ...page.items] : page.items,
        );
        setNext(page.nextCursor);
      })
      .catch((cause: unknown) => {
        unauthorized(cause);
        setError(problem(cause));
      })
      .finally(() => setLoading(false));
  }, deps);
  useEffect(() => read(), [read]);
  return { items, next, error, loading, read };
}

function ListState({
  items,
  error,
  loading,
  empty,
  onRetry,
}: {
  items?: unknown[];
  error: string;
  loading: boolean;
  empty: string;
  onRetry: () => void;
}) {
  if (error && !items?.length)
    return (
      <div className="lv-risk-state" role="alert">
        <p>{error}</p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  if (!items && loading)
    return <div className="lv-risk-skeleton" aria-label="Loading" />;
  if (items && !items.length)
    return (
      <div className="lv-risk-state">
        <p>{empty}</p>
      </div>
    );
  return null;
}

function FlagsPanel({
  client,
  q,
  version,
  linkedFlag,
  onOpen,
}: {
  client: Client;
  q: string;
  version: number;
  linkedFlag: string | null;
  onOpen: (flag: RiskFlag) => void;
}) {
  const [status, setStatus] = useState<'open' | 'dismissed' | 'actioned'>(
    'open',
  );
  const [severity, setSeverity] = useState<'' | 'high' | 'medium' | 'low'>('');
  const [rule, setRule] = useState<'' | RiskRuleKey>('');
  const page = usePage(
    (cursor) =>
      client.flags({
        status,
        severity: severity || undefined,
        rule: rule || undefined,
        q: q || undefined,
        cursor,
      }),
    [client, status, severity, rule, q, version],
  );
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (opened || !linkedFlag || !page.items) return;
    const found = page.items.find((f) => f.id === linkedFlag);
    if (found) onOpen(found);
    setOpened(true);
  }, [opened, linkedFlag, page.items, onOpen]);
  return (
    <div className="lv-risk-panel">
      <div className="lv-risk-filters">
        <Select
          label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="open">Open</option>
          <option value="actioned">Dealt with</option>
          <option value="dismissed">Dismissed</option>
        </Select>
        <Select
          label="Severity"
          value={severity}
          onChange={(e) => setSeverity(e.target.value as typeof severity)}
        >
          <option value="">All</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <Select
          label="Rule"
          value={rule}
          onChange={(e) => setRule(e.target.value as typeof rule)}
        >
          <option value="">All rules</option>
          {RISK_RULE_KEYS.map((key) => (
            <option key={key} value={key}>
              {ruleLabel(key)}
            </option>
          ))}
        </Select>
      </div>
      <ListState
        items={page.items}
        error={page.error}
        loading={page.loading}
        empty={
          q
            ? `No flags for buyers matching “${q}”.`
            : status === 'open'
              ? 'No open flags. Nothing needs reviewing right now.'
              : 'No flags here yet.'
        }
        onRetry={() => page.read()}
      />
      {!!page.items?.length && (
        <ul className="lv-risk-list">
          {page.items.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                className="lv-risk-row"
                onClick={() => onOpen(f)}
              >
                <span className="lv-risk-chip" data-severity={f.severity}>
                  {severityLabel[f.severity]}
                </span>
                <span className="lv-risk-row-main">
                  <strong>{ruleLabel(f.ruleKey)}</strong>
                  <small>
                    {f.buyer.name} · {f.buyer.email}
                    {f.related.length
                      ? ` · linked to ${f.related.length} other ${f.related.length === 1 ? 'account' : 'accounts'}`
                      : ''}
                  </small>
                </span>
                <span className="lv-risk-row-side">
                  <span data-auto={f.autoAction}>{autoText[f.autoAction]}</span>
                  <small>{when(f.createdAt)}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {page.next && (
        <Button
          variant="secondary"
          disabled={page.loading}
          onClick={() => page.read(page.next ?? undefined)}
        >
          Show more flags
        </Button>
      )}
    </div>
  );
}

function AccountsPanel({
  client,
  q,
  view,
  version,
  onOpen,
}: {
  client: Client;
  q: string;
  view: 'watched' | 'held' | 'suspended';
  version: number;
  onOpen: (userId: string) => void;
}) {
  const page = usePage(
    (cursor) => client.accounts({ view, q: q || undefined, cursor }),
    [client, view, q, version],
  );
  const empty = q
    ? `No buyers matching “${q}” here.`
    : {
        watched: 'No accounts are being watched.',
        held: 'No accounts have withdrawals on hold.',
        suspended: 'No buyer accounts are suspended.',
      }[view];
  return (
    <div className="lv-risk-panel">
      <ListState
        items={page.items}
        error={page.error}
        loading={page.loading}
        empty={empty}
        onRetry={() => page.read()}
      />
      {!!page.items?.length && (
        <ul className="lv-risk-list">
          {page.items.map((a) => (
            <li key={a.buyer.id}>
              <button
                type="button"
                className="lv-risk-row"
                onClick={() => onOpen(a.buyer.id)}
              >
                <span className="lv-risk-row-main">
                  <strong>{a.buyer.name}</strong>
                  <small>{a.buyer.email}</small>
                  <small>{accountLine(a, view)}</small>
                </span>
                <span className="lv-risk-row-side">
                  {a.openFlags > 0 && (
                    <span className="lv-risk-chip" data-severity="medium">
                      {a.openFlags} open
                    </span>
                  )}
                  {a.activeStrikes > 0 && (
                    <small>
                      {a.activeStrikes}{' '}
                      {a.activeStrikes === 1 ? 'strike' : 'strikes'}
                    </small>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {page.next && (
        <Button
          variant="secondary"
          disabled={page.loading}
          onClick={() => page.read(page.next ?? undefined)}
        >
          Show more
        </Button>
      )}
    </div>
  );
}
function accountLine(a: RiskAccountRow, view: string) {
  if (view === 'watched')
    return `Watched${a.watchedBy ? ' by ' + a.watchedBy : ''}${a.watchedAt ? ' · ' + when(a.watchedAt) : ''}${a.watchNote ? ' · ' + a.watchNote : ''}`;
  if (view === 'held')
    return `Withdrawals held${a.withdrawalsHeldAt ? ' since ' + when(a.withdrawalsHeldAt) : ''}${a.withdrawalsHeldReason ? ' · ' + a.withdrawalsHeldReason : ''}`;
  return a.suspendedByRule
    ? 'Suspended automatically: ' + ruleLabel(a.suspendedByRule)
    : 'Suspended by staff';
}

function StrikesPanel({
  client,
  q,
  version,
  online,
  canRevoke,
  onDone,
}: {
  client: Client;
  q: string;
  version: number;
  online: boolean;
  canRevoke: boolean;
  onDone: (message: string) => void;
}) {
  const page = usePage(
    (cursor) => client.strikes({ q: q || undefined, cursor }),
    [client, q, version],
  );
  return (
    <div className="lv-risk-panel">
      <ListState
        items={page.items}
        error={page.error}
        loading={page.loading}
        empty={
          q
            ? `No strikes for buyers matching “${q}”.`
            : 'No strikes have been issued.'
        }
        onRetry={() => page.read()}
      />
      {!!page.items?.length && (
        <ul className="lv-risk-list">
          {page.items.map((s) => (
            <li key={s.id} className="lv-risk-row" data-static>
              <span className="lv-risk-row-main">
                <strong>{s.buyer.name}</strong>
                <small>{s.reason}</small>
                <small>
                  {s.issuedBy ? 'By ' + s.issuedBy + ' · ' : ''}
                  {when(s.createdAt)}
                  {s.revokedAt ? ' · revoked' : ''}
                </small>
                {canRevoke && !s.revokedAt && (
                  <Actions
                    online={online}
                    onDone={onDone}
                    actions={[
                      {
                        label: 'Revoke strike',
                        confirm: 'Revoke strike',
                        run: (note) =>
                          client.revokeStrike({
                            id: s.id,
                            note,
                            idempotencyKey: crypto.randomUUID(),
                          }),
                      },
                    ]}
                  />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {page.next && (
        <Button
          variant="secondary"
          disabled={page.loading}
          onClick={() => page.read(page.next ?? undefined)}
        >
          Show more strikes
        </Button>
      )}
    </div>
  );
}

type Pending = {
  label: string;
  confirm: string;
  danger?: boolean;
  run: (note: string) => Promise<{ message: string }>;
};
function Actions({
  online,
  actions,
  onDone,
}: {
  online: boolean;
  actions: (Pending | false)[];
  onDone: (message: string) => void;
}) {
  const [pending, setPending] = useState<Pending>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = actions.filter((a): a is Pending => !!a);
  if (!list.length) return null;
  if (pending)
    return (
      <form
        className="lv-risk-action-form"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          pending
            .run(note.trim())
            .then((result) => {
              setPending(undefined);
              setNote('');
              onDone(result.message);
            })
            .catch((cause: unknown) => {
              unauthorized(cause);
              setError(problem(cause));
            })
            .finally(() => setBusy(false));
        }}
      >
        <Textarea
          label={`Why? (${pending.label})`}
          hint="At least 5 characters. Saved in the audit log."
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          required
        />
        {error && (
          <p className="agn-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-risk-actions">
          <Button
            type="submit"
            variant={pending.danger ? 'danger' : 'primary'}
            disabled={busy || !online || note.trim().length < 5}
          >
            {pending.confirm}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setPending(undefined);
              setError('');
            }}
          >
            Back
          </Button>
        </div>
      </form>
    );
  return (
    <div className="lv-risk-actions">
      {list.map((a) => (
        <Button
          key={a.label}
          variant={a.danger ? 'danger' : 'secondary'}
          disabled={!online}
          onClick={() => setPending(a)}
        >
          {a.label}
        </Button>
      ))}
    </div>
  );
}

function buyerActions(
  credentials: Credentials,
  buyer: { id: string; status: string; updatedAt: string },
  canBuyers: boolean,
): (Pending | false)[] {
  if (!canBuyers) return [];
  const staff = createStaffAdminClient(credentials.apiUrl, credentials);
  const run =
    (operation: 'strike' | 'suspend' | 'activate', message: string) =>
    async (note: string) => {
      await staff.buyerAction({
        id: buyer.id,
        operation,
        reason: note,
        idempotencyKey: crypto.randomUUID(),
        expectedUpdatedAt: buyer.updatedAt,
      });
      return { message };
    };
  return [
    {
      label: 'Add strike',
      confirm: 'Add strike',
      danger: true,
      run: run(
        'strike',
        'Strike added. Three active strikes suspend the account.',
      ),
    },
    buyer.status !== 'suspended' && {
      label: 'Suspend',
      confirm: 'Suspend account',
      danger: true,
      run: run(
        'suspend',
        'Account suspended. Bidding, Buy Now and withdrawals are blocked.',
      ),
    },
    buyer.status === 'suspended' && {
      label: 'Reactivate',
      confirm: 'Reactivate account',
      run: run('activate', 'Account reactivated.'),
    },
  ];
}

function FlagDetail({
  flag,
  client,
  credentials,
  online,
  canManage,
  canBuyers,
  onDone,
  onOpenAccount,
}: {
  flag: RiskFlag;
  client: Client;
  credentials: Credentials;
  online: boolean;
  canManage: boolean;
  canBuyers: boolean;
  onDone: (message: string) => void;
  onOpenAccount: (userId: string) => void;
}) {
  const account = (operation: 'watch' | 'hold_withdrawals') => (note: string) =>
    client.accountAction({
      userId: flag.buyer.id,
      operation,
      note,
      idempotencyKey: crypto.randomUUID(),
    });
  const resolve = (decision: 'dismissed' | 'actioned') => (note: string) =>
    client.resolveFlag({
      id: flag.id,
      decision,
      note,
      idempotencyKey: crypto.randomUUID(),
    });
  return (
    <div className="lv-risk-detail">
      <p className="lv-risk-meta">
        <span className="lv-risk-chip" data-severity={flag.severity}>
          {severityLabel[flag.severity]}
        </span>{' '}
        {autoText[flag.autoAction]} · {when(flag.createdAt)}
      </p>
      <p>{RISK_RULE_INFO[flag.ruleKey].description}</p>
      <h3>Buyer</h3>
      <p>
        <strong>{flag.buyer.name}</strong> · {flag.buyer.email}
        {flag.buyer.status === 'suspended' ? ' · Suspended' : ''}
      </p>
      <Button variant="secondary" onClick={() => onOpenAccount(flag.buyer.id)}>
        <ShieldAlert size={18} aria-hidden="true" />
        View buyer risk
      </Button>
      {!!flag.related.length && (
        <>
          <h3>Linked accounts</h3>
          <ul className="lv-risk-plain">
            {flag.related.map((r) => (
              <li key={r.id}>
                {r.name} · {r.email}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>What happened</h3>
      <dl className="lv-risk-evidence">
        {flag.evidence.map((e) => (
          <div key={e.label}>
            <dt>{e.label}</dt>
            <dd>
              {/^\d{4}-\d{2}-\d{2}T/.test(e.value) ? when(e.value) : e.value}
            </dd>
          </div>
        ))}
      </dl>
      {flag.autoAction === 'held' && (
        <p className="lv-risk-hint">
          The withdrawal waits in Finance → Withdrawals for approval or
          rejection. Rejecting returns the money to the buyer’s wallet.
        </p>
      )}
      {flag.status === 'open' ? (
        <Actions
          online={online}
          onDone={onDone}
          actions={[
            canManage && {
              label: 'Dismiss as false alarm',
              confirm: 'Dismiss flag',
              run: resolve('dismissed'),
            },
            canManage && {
              label: 'Mark as dealt with',
              confirm: 'Close flag',
              run: resolve('actioned'),
            },
            canManage && {
              label: 'Watch account',
              confirm: 'Watch account',
              run: account('watch'),
            },
            canManage && {
              label: 'Hold withdrawals',
              confirm: 'Hold withdrawals',
              danger: true,
              run: account('hold_withdrawals'),
            },
            ...buyerActions(credentials, flag.buyer, canBuyers),
          ]}
        />
      ) : (
        <p className="lv-risk-hint">
          {flag.status === 'dismissed' ? 'Dismissed' : 'Dealt with'}
          {flag.resolvedBy ? ' by ' + flag.resolvedBy : ''}
          {flag.resolvedAt ? ' · ' + when(flag.resolvedAt) : ''}
          {flag.note ? ' · ' + flag.note : ''}
        </p>
      )}
    </div>
  );
}

function AccountDetail({
  userId,
  client,
  credentials,
  online,
  canManage,
  canBuyers,
  version,
  onDone,
}: {
  userId: string;
  client: Client;
  credentials: Credentials;
  online: boolean;
  canManage: boolean;
  canBuyers: boolean;
  version: number;
  onDone: (message: string) => void;
}) {
  const [data, setData] = useState<RiskAccount>();
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    client
      .account(userId)
      .then((value) => active && setData(value))
      .catch((cause: unknown) => {
        unauthorized(cause);
        if (active) setError(problem(cause));
      });
    return () => {
      active = false;
    };
  }, [client, userId, version, again]);
  if (error)
    return (
      <div className="lv-risk-state" role="alert">
        <p>{error}</p>
        <Button variant="secondary" onClick={() => setAgain((v) => v + 1)}>
          Try again
        </Button>
      </div>
    );
  if (!data) return <div className="lv-risk-skeleton" aria-label="Loading" />;
  const act =
    (operation: 'watch' | 'unwatch' | 'hold_withdrawals' | 'release_hold') =>
    (note: string) =>
      client.accountAction({
        userId,
        operation,
        note,
        idempotencyKey: crypto.randomUUID(),
      });
  return (
    <div className="lv-risk-detail">
      <p>
        <strong>{data.buyer.name}</strong> · {data.buyer.email}
      </p>
      <ul className="lv-risk-plain">
        <li>
          Account:{' '}
          {data.buyer.status === 'suspended'
            ? data.suspendedByRule
              ? 'Suspended automatically (' +
                ruleLabel(data.suspendedByRule) +
                ')'
              : 'Suspended'
            : 'Active'}
        </li>
        <li>
          Withdrawals:{' '}
          {data.withdrawalsHeldAt
            ? 'On hold since ' + when(data.withdrawalsHeldAt)
            : 'Not held'}
        </li>
        <li>
          Watched:{' '}
          {data.watchedAt ? 'Yes, since ' + when(data.watchedAt) : 'No'}
        </li>
        <li>Active strikes: {data.activeStrikes}</li>
      </ul>
      <Actions
        online={online}
        onDone={onDone}
        actions={[
          canManage &&
            !data.watchedAt && {
              label: 'Watch account',
              confirm: 'Watch account',
              run: act('watch'),
            },
          canManage &&
            !!data.watchedAt && {
              label: 'Stop watching',
              confirm: 'Stop watching',
              run: act('unwatch'),
            },
          canManage &&
            !data.withdrawalsHeldAt && {
              label: 'Hold withdrawals',
              confirm: 'Hold withdrawals',
              danger: true,
              run: act('hold_withdrawals'),
            },
          canManage &&
            !!data.withdrawalsHeldAt && {
              label: 'Release withdrawal hold',
              confirm: 'Release hold',
              run: act('release_hold'),
            },
          ...buyerActions(credentials, data.buyer, canBuyers),
        ]}
      />
      <h3>Linked accounts</h3>
      {data.linked.length ? (
        <ul className="lv-risk-plain">
          {data.linked.map((l) => (
            <li key={l.id}>
              {l.name} · {l.email}
              {l.status === 'suspended' ? ' · Suspended' : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-risk-hint">
          No other buyer has signed in on this buyer’s phone or browser.
        </p>
      )}
      <h3>Flags</h3>
      {data.flags.length ? (
        <ul className="lv-risk-plain">
          {data.flags.map((f) => (
            <li key={f.id}>
              {severityLabel[f.severity]} · {ruleLabel(f.ruleKey)} ·{' '}
              {autoText[f.autoAction]} · {when(f.createdAt)}
              {f.status !== 'open'
                ? f.status === 'dismissed'
                  ? ' · dismissed'
                  : ' · dealt with'
                : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-risk-hint">No flags.</p>
      )}
      <h3>Strikes</h3>
      {data.strikes.length ? (
        <ul className="lv-risk-plain">
          {data.strikes.map((s) => (
            <li key={s.id}>
              {s.reason} · {when(s.createdAt)}
              {s.revokedAt ? ' · revoked' : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className="lv-risk-hint">No strikes.</p>
      )}
    </div>
  );
}

function RulesPanel({
  client,
  editable,
  onSaved,
}: {
  client: Client;
  editable: boolean;
  onSaved: (message: string) => void;
}) {
  const [rules, setRules] = useState<RiskRule[]>();
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    client
      .rules()
      .then((value) => active && setRules(value.items))
      .catch((cause: unknown) => {
        unauthorized(cause);
        if (active) setError(problem(cause));
      });
    return () => {
      active = false;
    };
  }, [client, again]);
  if (error)
    return (
      <div className="lv-risk-state" role="alert">
        <p>{error}</p>
        <Button variant="secondary" onClick={() => setAgain((v) => v + 1)}>
          Try again
        </Button>
      </div>
    );
  if (!rules) return <div className="lv-risk-skeleton" aria-label="Loading" />;
  return (
    <div className="lv-risk-panel">
      {!editable && (
        <p className="lv-risk-hint">Only admins can change these rules.</p>
      )}
      <ul className="lv-risk-rules">
        {rules.map((rule) => (
          <RuleCard
            key={rule.key + rule.revision}
            rule={rule}
            editable={editable}
            onSave={async (input) => {
              await client.saveRule(input);
              onSaved(ruleLabel(rule.key) + ' saved.');
              setAgain((v) => v + 1);
            }}
          />
        ))}
      </ul>
    </div>
  );
}

function RuleCard({
  rule,
  editable,
  onSave,
}: {
  rule: RiskRule;
  editable: boolean;
  onSave: (input: Parameters<Client['saveRule']>[0]) => Promise<void>;
}) {
  const info = RISK_RULE_INFO[rule.key];
  const [enabled, setEnabled] = useState(rule.enabled);
  const [severity, setSeverity] = useState(rule.severity);
  const [action, setAction] = useState(rule.action);
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(rule.params).map(([k, v]) => [k, String(v)]),
    ),
  );
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed =
    enabled !== rule.enabled ||
    severity !== rule.severity ||
    action !== rule.action ||
    Object.entries(params).some(([k, v]) => String(rule.params[k]) !== v);
  return (
    <li className="lv-risk-rule">
      <div className="lv-risk-rule-head">
        <div>
          <h3>{info.label}</h3>
          <p>{info.description}</p>
          {!WITHDRAWAL_RULES.includes(rule.key) && (
            <p className="lv-risk-soon">Checked every minute</p>
          )}
        </div>
        <label className="lv-risk-switch">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!editable}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {enabled ? 'On' : 'Off'}
        </label>
      </div>
      <div className="lv-risk-rule-fields">
        <Select
          label="Severity"
          hint="High tells every admin at once."
          value={severity}
          disabled={!editable}
          onChange={(e) => setSeverity(e.target.value as typeof severity)}
        >
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <Select
          label="Automatic action"
          value={action}
          disabled={!editable}
          onChange={(e) => setAction(e.target.value as typeof action)}
        >
          {RISK_RULE_ACTIONS[rule.key].map((a) => (
            <option key={a} value={a}>
              {actionLabel[a]}
            </option>
          ))}
        </Select>
        {Object.entries(info.params).map(([name, spec]) => (
          <Input
            key={name}
            label={`${spec.label}${unitLabel[spec.unit] ? ` (${unitLabel[spec.unit]})` : ''}`}
            inputMode="numeric"
            value={params[name] ?? ''}
            disabled={!editable}
            hint={`${spec.min} to ${spec.max}`}
            onChange={(e) =>
              setParams((p) => ({
                ...p,
                [name]: e.target.value.replace(/\D/g, '').slice(0, 4),
              }))
            }
          />
        ))}
      </div>
      {editable && changed && (
        <form
          className="lv-risk-action-form"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            onSave({
              key: rule.key,
              enabled,
              severity,
              action,
              params: Object.fromEntries(
                Object.entries(params).map(([k, v]) => [k, Number(v)]),
              ),
              expectedRevision: rule.revision,
              reason: reason.trim(),
              idempotencyKey: crypto.randomUUID(),
            })
              .catch((cause: unknown) => {
                unauthorized(cause);
                setError(
                  cause instanceof Error && !(cause instanceof ApiError)
                    ? 'Check the numbers: each must be a whole number in its range.'
                    : problem(cause),
                );
              })
              .finally(() => setBusy(false));
          }}
        >
          <Input
            label="Why are you changing this rule?"
            value={reason}
            maxLength={240}
            onChange={(e) => setReason(e.target.value)}
            required
          />
          {error && (
            <p className="agn-field-error" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || reason.trim().length < 5}>
            Save rule
          </Button>
        </form>
      )}
      {rule.updatedBy && (
        <p className="lv-risk-hint">
          Last changed by {rule.updatedBy} · {when(rule.updatedAt)}
        </p>
      )}
    </li>
  );
}

/**
 * A buyer's risk sheet (flags, strikes, linked accounts and the Strike,
 * Suspend and Reactivate actions), opened from other pages such as Buyers.
 */
export function RiskAccountSheet({
  userId,
  credentials,
  online,
  canManage,
  canBuyers,
  onClose,
  onDone,
}: {
  userId: string | undefined;
  credentials: Credentials;
  online: boolean;
  canManage: boolean;
  canBuyers: boolean;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const { apiUrl, accessToken, deviceId } = credentials;
  const client = useMemo(
    () => createRiskClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [version, setVersion] = useState(0);
  return (
    <Dialog
      open={!!userId}
      title="Buyer risk"
      presentation="sheet"
      className="lv-risk-sheet"
      onClose={onClose}
    >
      {userId && (
        <AccountDetail
          userId={userId}
          client={client}
          credentials={credentials}
          online={online}
          canManage={canManage}
          canBuyers={canBuyers}
          version={version}
          onDone={(message) => {
            setVersion((v) => v + 1);
            onDone?.(message);
          }}
        />
      )}
    </Dialog>
  );
}
