'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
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
import { Info, ShieldAlert } from '@auction-ng/ui/web/icons';
import { oneAtATime } from '../lib/one-at-a-time';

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
    const read = oneAtATime(async () => {
      if (document.hidden || !navigator.onLine) return;
      await client
        .counts()
        .then((value) => active && setCounts(value))
        .catch(unauthorized);
    });
    void read();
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
        <Button variant="primary" onClick={onRetry}>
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

/** Cursor pages of 20; says how many are shown once all are loaded. */
function MoreButton({
  page,
  noun,
}: {
  page: {
    items?: unknown[];
    next: string | null;
    loading: boolean;
    read: (cursor?: string) => void;
  };
  noun: string;
}) {
  if (!page.items?.length) return null;
  return (
    <div className="lv-risk-more">
      <span>
        Showing {page.items.length}{' '}
        {page.items.length === 1 ? noun.slice(0, -1) : noun}
      </span>
      {page.next && (
        <Button
          variant="ghost"
          disabled={page.loading}
          onClick={() => page.read(page.next ?? undefined)}
        >
          {page.loading ? 'Loading…' : 'Show 20 more'}
        </Button>
      )}
    </div>
  );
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
      <MoreButton page={page} noun="flags" />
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
      <MoreButton page={page} noun="accounts" />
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
                    groups={[
                      {
                        actions: [
                          {
                            label: 'Revoke strike',
                            confirm: 'Revoke strike',
                            tone: 'success',
                            run: (note) =>
                              client.revokeStrike({
                                id: s.id,
                                note,
                                idempotencyKey: crypto.randomUUID(),
                              }),
                          },
                        ],
                      },
                    ]}
                  />
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <MoreButton page={page} noun="strikes" />
    </div>
  );
}

// Action colours (owner, 2026-12-03): no white buttons. Solid indigo moves
// work forward, green restores, red restricts, ghost backs off quietly.
type Tone = 'primary' | 'ghost' | 'danger' | 'success';
type Pending = {
  label: string;
  confirm: string;
  tone: Tone;
  run: (note: string) => Promise<{ message: string }>;
};
type Group = { label?: string; actions: (Pending | false)[] };
function Actions({
  online,
  groups,
  onDone,
  footer = false,
}: {
  online: boolean;
  groups: Group[];
  onDone: (message: string) => void;
  footer?: boolean;
}) {
  const [pending, setPending] = useState<Pending>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = groups
    .map((g) => ({
      ...g,
      actions: g.actions.filter((a): a is Pending => !!a),
    }))
    .filter((g) => g.actions.length);
  if (!shown.length) return null;
  const className = footer ? 'lv-risk-footer' : 'lv-risk-inline';
  if (pending)
    return (
      <form
        className={className}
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
        <div className="lv-risk-buttons">
          <Button
            type="submit"
            variant={pending.tone === 'ghost' ? 'primary' : pending.tone}
            disabled={busy || !online || note.trim().length < 5}
          >
            {pending.confirm}
          </Button>
          <Button
            type="button"
            variant="ghost"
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
    <div className={className}>
      {shown.map((g) => (
        <div className="lv-risk-group" key={g.label ?? 'actions'}>
          {g.label && <span className="lv-risk-group-label">{g.label}</span>}
          <div className="lv-risk-buttons">
            {g.actions.map((a) => (
              <Button
                key={a.label}
                variant={a.tone}
                disabled={!online}
                onClick={() => setPending(a)}
              >
                {a.label}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function buyerActions(
  credentials: Credentials,
  buyer: { id: string; status: string; updatedAt: string },
  canBuyers: boolean,
): Pending[] {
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
      tone: 'danger',
      run: run(
        'strike',
        'Strike added. Three active strikes suspend the account.',
      ),
    },
    buyer.status === 'suspended'
      ? {
          label: 'Reactivate',
          confirm: 'Reactivate account',
          tone: 'success',
          run: run('activate', 'Account reactivated.'),
        }
      : {
          label: 'Suspend',
          confirm: 'Suspend account',
          tone: 'danger',
          run: run(
            'suspend',
            'Account suspended. Bidding, Buy Now and withdrawals are blocked.',
          ),
        },
  ];
}

/**
 * Account and buyer actions from the account's current state, shared by both
 * pop-ups so neither offers a change that is already in place (2026-12-03).
 */
function accountGroups(
  client: Client,
  credentials: Credentials,
  data: RiskAccount,
  canManage: boolean,
  canBuyers: boolean,
): Group[] {
  const act =
    (operation: 'watch' | 'unwatch' | 'hold_withdrawals' | 'release_hold') =>
    (note: string) =>
      client.accountAction({
        userId: data.buyer.id,
        operation,
        note,
        idempotencyKey: crypto.randomUUID(),
      });
  return [
    {
      label: 'Account',
      actions: canManage
        ? [
            data.watchedAt
              ? {
                  label: 'Stop watching',
                  confirm: 'Stop watching',
                  tone: 'ghost',
                  run: act('unwatch'),
                }
              : {
                  label: 'Watch account',
                  confirm: 'Watch account',
                  tone: 'primary',
                  run: act('watch'),
                },
            data.withdrawalsHeldAt
              ? {
                  label: 'Release withdrawal hold',
                  confirm: 'Release hold',
                  tone: 'success',
                  run: act('release_hold'),
                }
              : {
                  label: 'Hold withdrawals',
                  confirm: 'Hold withdrawals',
                  tone: 'danger',
                  run: act('hold_withdrawals'),
                },
          ]
        : [],
    },
    {
      label: 'Buyer',
      actions: buyerActions(credentials, data.buyer, canBuyers),
    },
  ];
}

function useRiskAccount(client: Client, userId: string, version: number) {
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
  return { data, error, retry: () => setAgain((v) => v + 1) };
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';

function Identity({
  buyer,
  children,
}: {
  buyer: { name: string; email: string };
  children?: ReactNode;
}) {
  return (
    <div className="lv-risk-identity">
      <span className="lv-risk-avatar" aria-hidden="true">
        {initials(buyer.name)}
      </span>
      <span className="lv-risk-identity-text">
        <strong>{buyer.name}</strong>
        <small>{buyer.email}</small>
      </span>
      {children}
    </div>
  );
}

function StatusTiles({ data }: { data: RiskAccount }) {
  const suspended = data.buyer.status === 'suspended';
  const tiles: [string, string, 'good' | 'bad' | 'neutral', string?][] = [
    [
      'Account',
      suspended ? 'Suspended' : 'Active',
      suspended ? 'bad' : 'good',
      suspended && data.suspendedByRule
        ? 'By rule: ' + ruleLabel(data.suspendedByRule)
        : undefined,
    ],
    [
      'Withdrawals',
      data.withdrawalsHeldAt ? 'On hold' : 'Not held',
      data.withdrawalsHeldAt ? 'bad' : 'good',
      data.withdrawalsHeldAt
        ? 'Since ' + when(data.withdrawalsHeldAt)
        : undefined,
    ],
    [
      'Watched',
      data.watchedAt ? 'Yes' : 'No',
      data.watchedAt ? 'bad' : 'neutral',
      data.watchedAt ? 'Since ' + when(data.watchedAt) : undefined,
    ],
    [
      'Strikes',
      `${data.activeStrikes} of 3`,
      data.activeStrikes ? 'bad' : 'neutral',
      'Three suspend the account',
    ],
  ];
  return (
    <dl className="lv-risk-tiles">
      {tiles.map(([label, value, tone, note]) => (
        <div key={label} data-tone={tone}>
          <dt>{label}</dt>
          <dd>
            <span className="lv-risk-dot" aria-hidden="true" />
            {value}
          </dd>
          {note && <dd className="lv-risk-tile-note">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function AccountState({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return error ? (
    <div className="lv-risk-callout" data-tone="danger" role="alert">
      <p>{error}</p>
      <Button variant="ghost" onClick={onRetry}>
        Try again
      </Button>
    </div>
  ) : (
    <div
      className="lv-risk-skeleton lv-risk-skeleton--tiles"
      aria-label="Loading account"
    />
  );
}

/** A list inside a pop-up: scrolls on its own, says when it's capped. */
function SheetList({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
}) {
  return (
    <section className="lv-risk-section">
      <h3>
        {title}
        <span className="lv-risk-tab-count">{count}</span>
      </h3>
      {count ? (
        <>
          <ul className="lv-risk-sheet-list" tabIndex={0} aria-label={title}>
            {children}
          </ul>
          {count >= 20 && (
            <p className="lv-risk-hint">Showing the latest 20.</p>
          )}
        </>
      ) : (
        <p className="lv-risk-hint">{empty}</p>
      )}
    </section>
  );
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
  const account = useRiskAccount(client, flag.buyer.id, 0);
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
        </span>
        <span>
          {autoText[flag.autoAction]} · {when(flag.createdAt)}
        </span>
      </p>
      <p className="lv-risk-lead">{RISK_RULE_INFO[flag.ruleKey].description}</p>
      <Identity buyer={flag.buyer}>
        <Button variant="ghost" onClick={() => onOpenAccount(flag.buyer.id)}>
          <ShieldAlert size={18} aria-hidden="true" />
          View buyer risk
        </Button>
      </Identity>
      {account.data ? (
        <StatusTiles data={account.data} />
      ) : (
        <AccountState error={account.error} onRetry={account.retry} />
      )}
      <section className="lv-risk-section">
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
      </section>
      {flag.autoAction === 'held' && (
        <div className="lv-risk-callout">
          <Info size={20} aria-hidden="true" />
          <p>
            The withdrawal waits in Finance → Waiting for approval. Rejecting it
            returns the money to the buyer’s wallet.
          </p>
        </div>
      )}
      {!!flag.related.length && (
        <SheetList title="Linked accounts" count={flag.related.length} empty="">
          {flag.related.map((r) => (
            <li key={r.id}>
              <strong>{r.name}</strong>
              <small>{r.email}</small>
            </li>
          ))}
        </SheetList>
      )}
      {flag.status !== 'open' && (
        <div className="lv-risk-callout" data-tone="neutral">
          <p>
            {flag.status === 'dismissed' ? 'Dismissed' : 'Dealt with'}
            {flag.resolvedBy ? ' by ' + flag.resolvedBy : ''}
            {flag.resolvedAt ? ' · ' + when(flag.resolvedAt) : ''}
            {flag.note ? ' · ' + flag.note : ''}
          </p>
        </div>
      )}
      <Actions
        footer
        online={online}
        onDone={onDone}
        groups={[
          {
            label: 'Flag',
            actions:
              flag.status === 'open' && canManage
                ? [
                    {
                      label: 'Mark as dealt with',
                      confirm: 'Close flag',
                      tone: 'primary',
                      run: resolve('actioned'),
                    },
                    {
                      label: 'Dismiss as false alarm',
                      confirm: 'Dismiss flag',
                      tone: 'ghost',
                      run: resolve('dismissed'),
                    },
                  ]
                : [],
          },
          ...(account.data
            ? accountGroups(
                client,
                credentials,
                account.data,
                canManage,
                canBuyers,
              )
            : []),
        ]}
      />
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
  const { data, error, retry } = useRiskAccount(client, userId, version);
  if (!data)
    return (
      <div className="lv-risk-detail">
        <AccountState error={error} onRetry={retry} />
      </div>
    );
  return (
    <div className="lv-risk-detail">
      <Identity buyer={data.buyer} />
      <StatusTiles data={data} />
      {(data.withdrawalsHeldReason || data.watchNote) && (
        <div className="lv-risk-callout" data-tone="neutral">
          <Info size={20} aria-hidden="true" />
          <p>
            {data.withdrawalsHeldReason
              ? 'Hold reason: ' + data.withdrawalsHeldReason
              : ''}
            {data.withdrawalsHeldReason && data.watchNote ? ' · ' : ''}
            {data.watchNote ? 'Watch note: ' + data.watchNote : ''}
          </p>
        </div>
      )}
      <SheetList
        title="Linked accounts"
        count={data.linked.length}
        empty="No other buyer has signed in on this buyer’s phone or browser."
      >
        {data.linked.map((l) => (
          <li key={l.id}>
            <strong>{l.name}</strong>
            <small>
              {l.email}
              {l.status === 'suspended' ? ' · Suspended' : ''}
            </small>
          </li>
        ))}
      </SheetList>
      <SheetList title="Flags" count={data.flags.length} empty="No flags.">
        {data.flags.map((f) => (
          <li key={f.id} data-row="chip">
            <span className="lv-risk-chip" data-severity={f.severity}>
              {severityLabel[f.severity]}
            </span>
            <span>
              <strong>{ruleLabel(f.ruleKey)}</strong>
              <small>
                {autoText[f.autoAction]} · {when(f.createdAt)}
                {f.status !== 'open'
                  ? f.status === 'dismissed'
                    ? ' · dismissed'
                    : ' · dealt with'
                  : ''}
              </small>
            </span>
          </li>
        ))}
      </SheetList>
      <SheetList
        title="Strikes"
        count={data.strikes.length}
        empty="No strikes."
      >
        {data.strikes.map((s) => (
          <li key={s.id}>
            <strong>{s.reason}</strong>
            <small>
              {when(s.createdAt)}
              {s.revokedAt ? ' · revoked' : ''}
            </small>
          </li>
        ))}
      </SheetList>
      <Actions
        footer
        online={online}
        onDone={onDone}
        groups={accountGroups(client, credentials, data, canManage, canBuyers)}
      />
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
        <Button variant="primary" onClick={() => setAgain((v) => v + 1)}>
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
