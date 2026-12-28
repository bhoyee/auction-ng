'use client';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { createWithdrawalClient } from '@auction-ng/api-client/withdrawals';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  formatNaira,
  STAFF_PERMISSIONS,
  STAFF_PERMISSION_GROUPS,
  holdsRootPermission,
  type StaffRow,
  type StaffMember,
  type StaffRecordQuery,
  type StaffPermission,
  type TokenResponse,
} from '@auction-ng/shared';
import {
  StaffShell,
  StaffHeading,
  StaffPickupDeskAction,
  StaffInventoryNavigation,
  StaffMessage,
  StaffBadge,
  StaffSearch,
  staffNavigation,
  staffSectionAllowed,
  type StaffSection,
  type StaffQuickResult,
} from '@auction-ng/ui/web/staff-dashboard-view';
import { OverviewDashboard } from './overview-dashboard';
import { recordVisit } from '../lib/record-visit';
import { UnsoldNavBadge, UnsoldReview, useUnsoldCount } from './unsold-review';
import { FraudRisk, RiskNavBadge, useRiskCount } from './fraud-risk';
import { NavCounts } from './nav-counts';
import { RelistSettingsCard } from './relist-settings';
import { LotsArea } from './lots/lots-area';
import { createInvoicesClient } from '@auction-ng/api-client/invoices';
import { InvoicesArea } from './invoices/invoices-area';
import { BuyersArea } from './buyers/buyers-area';
import { EmailTemplatesSettings } from './buyers/email-templates';
import { ExpensesArea } from './expenses/expenses-area';
import { FinanceOverview } from './finance/finance-overview';
import { ReconciliationArea } from './finance/reconciliation';
import { LedgerArea } from './finance/ledger';
import { WalletRoute } from './finance/wallet-page';
import { RefundsPayoutsArea } from './finance/refunds-payouts';
import { StrikeReasonsSettings } from './buyers/strike-reasons-settings';
import { CompanySettings } from './invoices/company-details';
import { BatchesArea } from './batches/batches-area';
import { LiveMonitor } from './live-monitor';
import { StaffMemberPage } from './staff/staff-member-page';
import { StaffSessions } from './staff/staff-sessions';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { IconAction } from '@auction-ng/ui/web/icon-action';
import {
  Archive,
  Check,
  Copy,
  Send,
  Pencil,
  Trash2,
  UserCheck,
  UserCog,
  UserX,
} from '@auction-ng/ui/web/icons';
import { InventoryIntake, InventoryCsv } from './inventory-intake';
import { PickupArrivals } from './pickup-arrivals';
import { BidReview } from './bid-review';
import { CheckInBuyer } from './check-in-buyer';
import type { PickupVisit } from '@auction-ng/shared/pickup-visit-schemas';
import { SupportArea } from './support/support-area';
import { ReportsArea } from './reports/reports-area';
import { SystemHealthPage } from './system-health';
import { SystemLogsPage } from './system-logs';
import { MobileLogsPage } from './mobile-logs';
import { DatabaseBackupsPage } from './database-backups';
import { StaffNotificationBell } from '@auction-ng/ui/web/staff-notification-bell';
import { connectStaffActivity } from '@auction-ng/api-client/staff-admin';
import { WalletControlsSettings } from './wallet-controls';
import { PayoutRulesSettings } from './finance/payout-rules-settings';
import { RecordRetentionCard } from './records/record-retention';
import { AuctionFeeSettings } from './auction-fees';
import { LotSetupWorkspace } from './lot-setup/workspace';
import { lotSetupTabs, type LotSetupTab } from '@auction-ng/shared';
import { StaffPersonalSettings } from './staff-personal-settings';
import { StaffHubPicker } from './staff/staff-hub-picker';
import { StaffLiveStatus } from './staff-live-status';
import { askStaffVersionCheck } from './staff-version';
function errorText(cause: unknown) {
  // Not an answer from the API: no connection, or this page is older than
  // the server after a deploy. The version check offers a reload.
  if (!(cause instanceof ApiError)) askStaffVersionCheck();
  // A plain-language reason the API chose to show (FIELD_ERROR "form").
  if (cause instanceof ApiError && cause.code === 'FIELD_ERROR' && cause.detail)
    return cause.detail;
  return cause instanceof ApiError
    ? ({
        400: 'Check the fields and try again.',
        401: 'Your staff session expired. Sign in again.',
        403: 'Your permissions no longer allow this action.',
        404: 'This record is no longer available.',
        409: 'This record changed or is protected by linked history. Reload it before trying again.',
        429: 'Too many requests. Please wait before retrying.',
      }[cause.status] ??
        'The server could not confirm the result. Retry this same action.')
    : 'The request could not be confirmed. Check your connection, or reload the page if a new version is ready, then retry.';
}
// A dropped connection, a server restart (deploys) or a slow answer.
const transient = (cause: unknown) =>
  !(cause instanceof ApiError) || cause.status >= 500 || cause.status === 429;
function useStaffRead<T>(
  load: () => Promise<T>,
  enabled: boolean,
  key: string,
  every = 5000,
) {
  const latest = useRef(load);
  latest.current = load;
  const [snapshot, setSnapshot] = useState<{ key: string; value: T }>(),
    [error, setError] = useState(''),
    [reconnecting, setReconnecting] = useState(false),
    [revision, setRevision] = useState(0);
  const shown = useRef<string | undefined>(undefined);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let active = true,
      running = false,
      failures = 0;
    const read = async () => {
      if (!active || running || document.hidden || !navigator.onLine) return;
      running = true;
      try {
        const value = await latest.current();
        if (active) {
          setSnapshot({ key, value });
          shown.current = key;
          failures = 0;
          setError('');
          setReconnecting(false);
        }
      } catch (cause) {
        // A "not signed in" answer from any page asks the session watchdog
        // to confirm and, if the session ended, show sign-in straight away.
        // "Not signed in" usually means the short-lived pass expired a moment
        // before its silent renewal (owner report 2026-12-01: a red
        // "session expired" flash). Ask the session watchdog to renew and
        // show nothing; if renewal truly fails, it opens sign-in itself.
        if (cause instanceof ApiError && cause.status === 401) {
          window.dispatchEvent(new Event('giddydeal:staff-unauthorized'));
          return;
        }
        // Not an answer from the API: maybe this page is older than the
        // server after a deploy, so the reload bar can show.
        if (!(cause instanceof ApiError)) askStaffVersionCheck();
        if (active && transient(cause)) {
          // A background refresh that misses keeps the last good data on
          // screen with no red message (owner request 2026-11-30): after a
          // few misses a calm "reconnecting" line shows; with nothing on
          // screen yet, it retries quickly before showing an error.
          failures += 1;
          if (shown.current === key) {
            if (failures >= 3) setReconnecting(true);
          } else if (failures >= 3) setError(errorText(cause));
          else setTimeout(() => void read(), 1500 * failures);
        } else if (active) {
          setError(errorText(cause));
          setReconnecting(false);
          if (
            cause instanceof ApiError &&
            [401, 403, 404].includes(cause.status)
          ) {
            setSnapshot(undefined);
            shown.current = undefined;
          }
        }
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), every);
    window.addEventListener('focus', read);
    window.addEventListener('online', read);
    window.addEventListener('giddydeal:staff-refresh', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('online', read);
      window.removeEventListener('giddydeal:staff-refresh', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [enabled, key, revision, every]);
  return {
    data: enabled && snapshot?.key === key ? snapshot.value : undefined,
    error,
    reconnecting: enabled && reconnecting,
    refresh,
  };
}
type Action = {
  kind:
    | 'role'
    | 'invite'
    | 'assign'
    | 'rename'
    | 'reinvite'
    | 'archive'
    | 'buyer'
    | 'withdrawal'
    | 'intake'
    | 'csv';
  row?: StaffRow;
  operation?: string;
};
/** A staff list row for the shared role, name and deactivate dialogs. */
function memberRow(m: StaffMember): StaffRow {
  return {
    id: m.id,
    title: m.name,
    reference: m.id.slice(0, 8).toUpperCase(),
    status: m.status === 'deactivated' ? 'suspended' : m.status,
    createdAt: m.joinedAt,
    updatedAt: m.updatedAt,
    detail: m.role?.name ?? m.accountRole,
    ...(m.role ? { roleId: m.role.id } : {}),
    email: m.email,
  };
}
type Props = {
  apiUrl: string;
  session: TokenResponse;
  deviceId: string;
  online: boolean;
  onSession: (s: TokenResponse) => void;
  onUnauthorized: (token: string) => void;
  onSignOut: () => void;
  onSecurity: () => void;
  /** Account-level notice shown above the page, such as the 2FA reminder. */
  notice?: ReactNode;
};
const descriptions: Record<StaffSection, string> = {
  reports: 'Reports with filters, comparisons and exports.',
  'system-health':
    'Live status of the services, queues and server behind GiddyDeal.',
  'system-logs': 'Warnings and errors from every service, kept for 30 days.',
  'mobile-logs': 'Crashes and errors from the app on people’s phones.',
  'database-backups':
    'When the database was last backed up, tested and copied off the server.',
  invoices: 'What buyers paid, refunds and pickups.',
  batches: 'Stock you bought, what it cost and how much has come back.',
  overview: 'A clear view of today’s auctions, sales and warehouse work.',
  'live-monitor':
    'Follow individual auctions and confirmed activity in real time.',
  categories: 'Organise item categories and preserve their listing history.',
  centres: 'Manage pickup addresses, opening hours and collection capacity.',
  'lot-setup':
    'Categories, pickup locations, bins, conditions, suppliers and brands.',
  inventory:
    'Prepare stock, add accurate photos and keep your catalogue organised.',
  auctions:
    'Relist items that ended with no bids, at the same price or a new one.',
  'bid-review':
    'Verify auction participation, bidder history and final results.',
  pickup: 'Scan buyer passes and confirm exactly which items leave the centre.',
  buyers: 'Find buyer accounts and review access and account strikes.',
  fraud:
    'Review risky patterns, held withdrawals and suspended accounts, and set the rules.',
  support: 'Keep conversations moving and help buyers resolve their questions.',
  finance: 'Review paid orders, wallet refunds and withdrawal requests.',
  staff: 'Manage your team and decide exactly what each role can do.',
  audit: 'A permanent record of staff actions and operational changes.',
  trash:
    'Restore archived records. Permanently remove only safe unused records.',
};
export function AdminDashboard({
  apiUrl,
  session,
  deviceId,
  online,
  onSession,
  onSignOut,
  onSecurity,
  onUnauthorized,
  notice,
}: Props) {
  const client = useMemo(
    () =>
      createStaffAdminClient(apiUrl, {
        accessToken: session.accessToken,
        deviceId,
      }),
    [apiUrl, session.accessToken, deviceId],
  );
  const owner = session.user.id;
  const [checkInOpen, setCheckInOpen] = useState(false);
  const [arrival, setArrival] = useState<PickupVisit>();
  const [personal, setPersonal] = useState<'profile' | 'preferences'>(),
    [auditId, setAuditId] = useState<string>();
  const preferences = useStaffRead(
    () => client.preferences(),
    true,
    owner + ':preferences',
    60000,
  );
  const auditDetail = useStaffRead(
    () => client.auditDetail(auditId ?? ''),
    !!auditId,
    owner + ':audit:' + auditId,
  );
  useEffect(() => {
    document.documentElement.dataset.staffCompact = String(
      preferences.data?.compactTables ?? false,
    );
    document.documentElement.dataset.staffReduceMotion = String(
      preferences.data?.reduceMotion ?? false,
    );
    return () => {
      delete document.documentElement.dataset.staffCompact;
      delete document.documentElement.dataset.staffReduceMotion;
    };
  }, [owner, preferences.data?.compactTables, preferences.data?.reduceMotion]);
  const [connected, setConnected] = useState(false),
    [noticeCursor, setNoticeCursor] = useState<string>(),
    [noticePages, setNoticePages] = useState<(string | undefined)[]>([]),
    [noticeBusy, setNoticeBusy] = useState(false),
    [noticeError, setNoticeError] = useState(''),
    [conversationId, setConversationId] = useState('');
  useEffect(
    () =>
      connectStaffActivity(
        process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001',
        { accessToken: session.accessToken, deviceId },
        () => window.dispatchEvent(new Event('giddydeal:staff-refresh')),
        (value) => {
          setConnected(value);
          if (value) window.dispatchEvent(new Event('giddydeal:staff-refresh'));
        },
        () => window.dispatchEvent(new Event('giddydeal:staff-unauthorized')),
      ),
    [session.accessToken, deviceId],
  );
  const [section, setSection] = useState<StaffSection>('overview'),
    [chosenTab, setTab] = useState('main'),
    [memberId, setMemberId] = useState<string>(),
    [memberRevision, setMemberRevision] = useState(0),
    [trashKind, setTrashKind] = useState<'lots' | 'buyers' | 'staff' | 'roles'>(
      'lots',
    ),
    [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    // Lots list filters opened from Lot setup › Bins.
    [lotFilter, setLotFilter] = useState<{ location?: string; bin?: string }>(
      {},
    ),
    [status, setStatus] = useState(''),
    [cursor, setCursor] = useState<string>(),
    [pages, setPages] = useState<(string | undefined)[]>([]),
    [action, setAction] = useState<Action>(),
    [name, setName] = useState(''),
    [email, setEmail] = useState(''),
    [roleId, setRoleId] = useState(''),
    [hubIds, setHubIds] = useState<string[]>([]),
    [permissions, setPermissions] = useState<StaffPermission[]>([]),
    [reason, setReason] = useState(''),
    [confirmWord, setConfirmWord] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [invitation, setInvitation] = useState(''),
    [copied, setCopied] = useState(false);
  const inviteLink = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 3000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const actionKey = useRef(crypto.randomUUID()),
    pending = useRef<
      | (() => Promise<{
          id: string;
          message: string;
          invitationToken?: string;
        }>)
      | undefined
    >(undefined);
  const access = useStaffRead(
    async () => {
      try {
        return await client.me();
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401)
          onUnauthorized(session.accessToken);
        throw cause;
      }
    },
    true,
    owner + ':access',
  );
  const noticePermissionKey =
    access.data?.permissions.slice().sort().join(',') ?? '';
  useEffect(() => {
    setNoticeCursor(undefined);
    setNoticePages([]);
  }, [owner, noticePermissionKey]);
  const inbox = useStaffRead(
    () => client.notifications(noticeCursor),
    !!access.data,
    owner +
      ':notifications:' +
      noticePermissionKey +
      ':' +
      (noticeCursor ?? ''),
  );
  async function readNotices(ids: string[]) {
    if (!ids.length) return;
    setNoticeBusy(true);
    setNoticeError('');
    try {
      await client.readNotifications(ids);
      inbox.refresh();
    } catch (cause) {
      setNoticeError(errorText(cause));
      throw cause;
    } finally {
      setNoticeBusy(false);
    }
  }
  const can = (p: StaffPermission) =>
    access.data?.permissions.includes(p) ?? false;
  const navigation = staffNavigation.filter((n) =>
    staffSectionAllowed(n, access.data?.permissions ?? []),
  );
  // Finance opens on the first tab this person may see.
  const tab =
    section !== 'finance' ||
    [
      'overview',
      'withdrawals',
      'settings',
      'wallet-controls',
      'expenses',
      'reconciliation',
      'ledger',
      'wallet',
      'company',
      'email-templates',
    ].includes(chosenTab)
      ? chosenTab
      : can('finance.read')
        ? 'overview'
        : can('expenses.read')
          ? 'expenses'
          : can('company.manage')
            ? 'company'
            : 'email-templates';
  const lastPage = useRef('');
  // Retries use the newest sign-in pass, not the one that just expired.
  const visitClient = useRef(client);
  visitClient.current = client;
  useEffect(() => {
    if (
      !access.data ||
      !navigation.some((n) => n.id === section) ||
      lastPage.current === owner + ':' + section
    )
      return;
    lastPage.current = owner + ':' + section;
    void recordVisit((key) => visitClient.current.visit(section, key));
  }, [owner, section, access.data]);
  // A message belongs to the page it appeared on.
  useEffect(() => setError(''), [section]);
  const navigate = useCallback((requested: StaffSection) => {
    const next =
      requested === 'categories' || requested === 'centres'
        ? 'lot-setup'
        : requested;
    setSection(next);
    setLotFilter({});
    setCursor(undefined);
    setPages([]);
    setStatus('');
    setMemberId(undefined);
    setQuery('');
    setSearch('');
    if (next === 'lot-setup') {
      const setupTab = requested === 'centres' ? 'locations' : 'categories';
      setTab(setupTab);
      history.replaceState(null, '', '/?section=lot-setup&tab=' + setupTab);
      return;
    }
    setTab('main');
    if (next === 'batches' || next === 'invoices' || next === 'buyers') {
      history.pushState(
        null,
        '',
        next === 'batches'
          ? '/batches'
          : next === 'buyers'
            ? '/buyers'
            : '/orders/invoices',
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
      return;
    }
    if (next === 'reports') {
      history.pushState(null, '', '/reports');
      window.dispatchEvent(new PopStateEvent('popstate'));
      return;
    }
    if (next === 'inventory') {
      // Lots has its own pages (/lots, /lots/new, /lots/:id); tell an open
      // Lots area to go back to the list.
      history.pushState(null, '', '/lots');
      window.dispatchEvent(new PopStateEvent('popstate'));
      return;
    }
    history.replaceState(null, '', '/?section=' + next);
  }, []);
  // Lots links to the Live monitor and Unsold review without reloading the
  // page (they set the address, then ask for the section here).
  useEffect(() => {
    const open = (event: Event) => {
      const next = (event as CustomEvent<string>).detail as StaffSection;
      if (!staffNavigation.some((n) => n.id === next)) return;
      setSection(next);
      // A link can name the tab too, e.g. Finance › Expenses.
      const linked = new URLSearchParams(window.location.search).get('tab');
      if (window.location.pathname.startsWith('/finance/wallets/'))
        setTab('wallet');
      else if (window.location.pathname.startsWith('/finance/refunds-payouts'))
        setTab('withdrawals');
      else if (linked) setTab(linked);
    };
    window.addEventListener('giddydeal:open-section', open);
    return () => window.removeEventListener('giddydeal:open-section', open);
  }, []);
  const searchOverview = useCallback(
    async (term: string): Promise<StaffQuickResult[]> => {
      const jobs: Promise<StaffQuickResult[]>[] = [];
      const request = (
        permission: StaffPermission,
        kind: StaffRecordQuery['kind'],
        target: StaffSection,
        label: string,
        targetTab?: string,
      ) => {
        if (!access.data?.permissions.includes(permission)) return;
        jobs.push(
          client.records({ kind, search: term, limit: 5 }).then((page) =>
            page.items.map((row) => ({
              id: row.id,
              label: row.title,
              hint: label + ' · ' + row.reference + ' · ' + row.status,
              tab: targetTab,
              section: target,
              search: (['buyers', 'staff', 'roles'].includes(kind)
                ? row.title
                : kind === 'audit'
                  ? term
                  : row.reference
              ).slice(0, 120),
            })),
          ),
        );
      };
      request('inventory.read', 'lots', 'inventory', 'Item');
      request('buyers.read', 'buyers', 'buyers', 'Buyer');
      if (access.data?.permissions.includes('invoices.read'))
        jobs.push(
          createInvoicesClient(apiUrl, {
            accessToken: session.accessToken,
            deviceId,
          })
            .list({ search: term })
            .then((page) =>
              page.items.slice(0, 5).map((row) => ({
                id: row.id,
                label: row.number,
                hint: 'Invoice · ' + row.buyerName,
                section: 'invoices' as const,
                search: row.number,
              })),
            ),
        );
      request(
        'finance.read',
        'withdrawals',
        'finance',
        'Withdrawal',
        'withdrawals',
      );
      request('staff.manage', 'staff', 'staff', 'Staff member', 'main');
      request('staff.manage', 'roles', 'staff', 'Role', 'roles');
      request('audit.read', 'audit', 'audit', 'Activity');
      if (access.data?.permissions.includes('setup.manage')) {
        for (const kind of ['category', 'location'] as const) {
          jobs.push(
            client.setup({ kind, search: term, limit: 5 }).then((page) =>
              page.items.map((row) => ({
                id: row.id,
                label: row.name,
                hint:
                  (kind === 'category' ? 'Category' : 'Pickup centre') +
                  ' · ' +
                  row.key,
                section: 'lot-setup' as const,
                tab: kind === 'category' ? 'categories' : 'locations',
                search: row.name,
              })),
            ),
          );
        }
      }
      const settled = await Promise.allSettled(jobs);
      const rejection = settled.find((result) => result.status === 'rejected');
      if (
        rejection?.status === 'rejected' &&
        rejection.reason instanceof ApiError &&
        rejection.reason.status === 401
      )
        onUnauthorized(session.accessToken);
      if (
        settled.length &&
        settled.every((result) => result.status === 'rejected')
      )
        throw new Error('Record search unavailable');
      const records = settled.flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
      const pages: StaffQuickResult[] = staffNavigation
        .filter(
          (item) =>
            staffSectionAllowed(item, access.data?.permissions ?? []) &&
            item.label.toLowerCase().includes(term.toLowerCase()),
        )
        .map((item) => ({
          id: 'page-' + item.id,
          label: item.label,
          hint: 'Page',
          section: item.id,
          search: '',
        }));
      const tools: {
        label: string;
        permission: StaffPermission;
        section: StaffSection;
        tab?: string;
      }[] = [
        {
          label: 'Invoices and refunds',
          permission: 'invoices.read',
          section: 'invoices',
        },
        {
          label: 'Finance overview',
          permission: 'finance.read',
          section: 'finance',
          tab: 'overview',
        },
        {
          label: 'Refunds and payouts',
          permission: 'finance.read',
          section: 'finance',
          tab: 'withdrawals',
        },
        {
          label: 'Fees and rules',
          permission: 'fees.manage',
          section: 'finance',
          tab: 'settings',
        },
        {
          label: 'Wallet controls: pause top-ups or withdrawals',
          permission: 'wallet.manage',
          section: 'finance',
          tab: 'wallet-controls',
        },
        {
          label: 'Roles and permissions',
          permission: 'staff.manage',
          section: 'staff',
          tab: 'roles',
        },
        {
          label: 'Support tickets',
          permission: 'support.manage',
          section: 'support',
        },
      ];
      pages.push(
        ...tools
          .filter(
            (item) =>
              access.data?.permissions.includes(item.permission) &&
              item.label.toLowerCase().includes(term.toLowerCase()),
          )
          .map((item) => ({
            id: 'tool-' + item.label,
            label: item.label,
            hint: 'Page',
            section: item.section,
            tab: item.tab,
            search: '',
          })),
      );
      return [...records, ...pages];
    },
    [client, access.data, onUnauthorized, session.accessToken, deviceId],
  );
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get('section');
    if (window.location.pathname.startsWith('/lots')) setSection('inventory');
    else if (window.location.pathname.startsWith('/orders/invoices'))
      setSection('invoices');
    else if (window.location.pathname.startsWith('/batches'))
      setSection('batches');
    else if (window.location.pathname.startsWith('/buyers'))
      setSection('buyers');
    else if (window.location.pathname.startsWith('/reports'))
      setSection('reports');
    else if (window.location.pathname.startsWith('/finance/wallets/')) {
      setSection('finance');
      setTab('wallet');
    } else if (
      window.location.pathname.startsWith('/finance/refunds-payouts')
    ) {
      setSection('finance');
      setTab('withdrawals');
    } else if (s === 'buyers') {
      // Older links open the Buyers list (2026-12-01), keeping a search;
      // bell notices (note mentions) open one buyer's page and tab.
      const params = new URLSearchParams(window.location.search);
      const old = params.get('search');
      const buyer = params.get('buyer') ?? '';
      const tab = params.get('tab') ?? '';
      const group = params.get('group') ?? '';
      history.replaceState(
        null,
        '',
        /^[0-9a-f-]{36}$/i.test(group)
          ? '/buyers/email-group/' + group
          : /^[0-9a-f-]{36}$/i.test(buyer)
            ? '/buyers/' + buyer + (/^[a-z]{3,10}$/.test(tab) ? '/' + tab : '')
            : '/buyers' + (old ? '?q=' + encodeURIComponent(old) : ''),
      );
      setSection('buyers');
    } else if (s === 'inventory') {
      // Older links (e.g. from Lot setup bins) open the new Lots page with
      // the same filters.
      const old = new URLSearchParams(window.location.search);
      old.delete('section');
      history.replaceState(null, '', '/lots' + (old.size ? '?' + old : ''));
      setSection('inventory');
    } else if (s === 'categories' || s === 'centres') {
      setSection('lot-setup');
      setTab(s === 'centres' ? 'locations' : 'categories');
    } else if (staffNavigation.some((n) => n.id === s))
      setSection(s as StaffSection);
    const params = new URLSearchParams(window.location.search);
    const initialSearch = params.get('search');
    if (initialSearch && initialSearch.length <= 120) {
      setSearch(initialSearch);
      setQuery(initialSearch);
    }
    const initialTab = params.get('tab');
    if (
      initialTab &&
      [
        'overview',
        'withdrawals',
        'settings',
        'wallet-controls',
        'expenses',
        'reconciliation',
        'ledger',
        'wallet',
        'company',
        'email-templates',
        'roles',
        ...lotSetupTabs,
      ].includes(initialTab)
    )
      setTab(initialTab);
    const targetSearch = params.get('search');
    if (targetSearch && targetSearch.length <= 120) {
      setSearch(targetSearch);
      setQuery(targetSearch);
    }
    setConversationId(params.get('conversation') ?? '');
    const uuid = /^[0-9a-f-]{36}$/i;
    const location = params.get('location') ?? '';
    const bin = params.get('bin') ?? '';
    if (uuid.test(location) || uuid.test(bin) || bin === 'none')
      setLotFilter({
        ...(uuid.test(location) ? { location } : {}),
        ...(uuid.test(bin) || bin === 'none' ? { bin } : {}),
      });
  }, []);
  useEffect(() => {
    if (
      access.data &&
      !navigation.some((n) => n.id === section) &&
      navigation[0]
    )
      navigate(navigation[0].id);
  }, [access.data, section, navigate]);
  const kind: StaffRecordQuery['kind'] =
    section === 'inventory'
      ? 'lots'
      : section === 'buyers'
        ? 'buyers'
        : section === 'staff'
          ? tab === 'roles'
            ? 'roles'
            : 'staff'
          : section === 'audit'
            ? 'audit'
            : section === 'trash'
              ? trashKind
              : 'withdrawals';
  // Finance › Refunds and payouts has its own page (2026-12-04).
  const staffElsewhere =
    section === 'staff' && (tab === 'sessions' || !!memberId);
  const isTable =
    ['staff', 'audit', 'trash'].includes(section) && !staffElsewhere;
  const records = useStaffRead(
    () =>
      client.records({
        kind,
        view: section === 'trash' ? 'archived' : 'active',
        limit: 20,
        cursor,
        status: status || undefined,
        search: query || undefined,
        ...(kind === 'lots' ? lotFilter : {}),
      }),
    !!access.data && isTable,
    JSON.stringify([owner, kind, section, query, status, cursor, lotFilter]),
  );
  const roleOptions = useStaffRead(
    () => client.records({ kind: 'roles', limit: 50 }),
    can('staff.manage') &&
      (section === 'staff' ||
        (!!action && ['invite', 'assign'].includes(action.kind))),
    owner + ':role-options',
  );
  // Hubs for the invite form (staff part 4).
  const hubOptions = useStaffRead(
    () => client.staffHubOptions(),
    can('staff.manage') && action?.kind === 'invite',
    owner + ':hub-options',
    60_000,
  );
  function resetPages() {
    setCursor(undefined);
    setPages([]);
  }
  function open(next: Action) {
    if (busy) return;
    setError('');
    setMessage('');
    setAction(next);
    setName(
      next.kind === 'role' || next.kind === 'rename'
        ? (next.row?.title ?? '')
        : '',
    );
    setPermissions(next.row?.permissions ?? []);
    setRoleId(next.row?.roleId ?? roleOptions.data?.items[0]?.id ?? '');
    setEmail(next.kind === 'rename' ? (next.row?.email ?? '') : '');
    setReason('');
    setConfirmWord('');
    setInvitation('');
    setHubIds([]);
    setCopied(false);
    actionKey.current = crypto.randomUUID();
    pending.current = undefined;
  }
  async function submit() {
    if (!action) return;
    setBusy(true);
    setError('');
    const common = { reason, idempotencyKey: actionKey.current };
    const row = action.row;
    try {
      if (!pending.current) {
        if (action.kind === 'role')
          pending.current = () =>
            client.saveRole({
              ...common,
              id: row?.id,
              name,
              permissions,
              expectedRevision: row?.revision,
            });
        else if (action.kind === 'invite')
          pending.current = () =>
            client.invite({
              ...common,
              name,
              email,
              roleId,
              ...(hubIds.length ? { locationIds: hubIds } : {}),
            });
        else if (action.kind === 'rename' && row)
          pending.current = () =>
            client.rename({
              ...common,
              id: row.id,
              name,
              // Invites not yet set up: a changed email gets a new link.
              ...(row.status === 'invited' && email ? { email } : {}),
              expectedUpdatedAt: row.updatedAt,
            });
        else if (action.kind === 'reinvite' && row)
          pending.current = () =>
            client.reinvite({
              ...common,
              id: row.id,
              expectedUpdatedAt: row.updatedAt,
            });
        else if (action.kind === 'assign' && row)
          pending.current = () =>
            client.assign({
              ...common,
              id: row.id,
              roleId,
              expectedUpdatedAt: row.updatedAt,
            });
        else if (action.kind === 'archive' && row)
          pending.current = () =>
            client.archive({
              ...common,
              id: row.id,
              entity:
                kind === 'lots' ? 'lot' : kind === 'roles' ? 'role' : 'user',
              operation: action.operation as 'archive' | 'restore' | 'purge',
              expectedUpdatedAt: row.updatedAt,
            });
        else if (action.kind === 'buyer' && row)
          pending.current = () =>
            client.buyerAction({
              ...common,
              id: row.id,
              operation: action.operation as 'strike' | 'activate' | 'suspend',
              expectedUpdatedAt: row.updatedAt,
            });
        else if (action.kind === 'withdrawal' && row)
          pending.current = async () => {
            const r = await createWithdrawalClient(apiUrl, {
              accessToken: session.accessToken,
              deviceId,
            }).review(row.id, {
              approve: action.operation === 'approve',
              reason,
            });
            return {
              id: r.id,
              message:
                'Withdrawal review recorded. Final bank status updates automatically.',
            };
          };
      }
      if (!pending.current) return;
      const result = await pending.current();
      setMessage(result.message);
      pending.current = undefined;
      if (result.invitationToken)
        setInvitation(
          window.location.origin + '/enroll#' + result.invitationToken,
        );
      else setAction(undefined);
      records.refresh();
      setMemberRevision((v) => v + 1);
      roleOptions.refresh();
      access.refresh();
    } catch (cause) {
      setError(errorText(cause));
      if (
        cause instanceof ApiError &&
        [400, 401, 403, 404, 409, 429].includes(cause.status)
      ) {
        pending.current = undefined;
        actionKey.current = crypto.randomUUID();
      }
    } finally {
      setBusy(false);
    }
  }
  const credentials = {
    apiUrl,
    accessToken: session.accessToken,
    deviceId,
    online,
  };
  const unsoldCount = useUnsoldCount(credentials, can('lots.relist'));
  const riskCounts = useRiskCount(credentials, can('risk.read'));
  const title =
    staffNavigation.find((n) => n.id === section)?.label ?? 'Workspace';
  return (
    <StaffShell
      // A buyer's wallet sits under Wallets and ledger in the sidebar.
      currentTab={tab === 'wallet' ? 'ledger' : tab}
      overviewStatus={
        can('auctions.manage') ? (
          <StaffLiveStatus
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
          />
        ) : undefined
      }
      onOverviewSearch={searchOverview}
      onOverviewSelect={(result) => {
        if (!navigation.some((item) => item.id === result.section)) return;
        navigate(result.section);
        if (result.section === 'buyers') {
          history.replaceState(
            null,
            '',
            '/buyers' +
              (result.search ? '?q=' + encodeURIComponent(result.search) : ''),
          );
          window.dispatchEvent(new PopStateEvent('popstate'));
          return;
        }
        if (result.section === 'invoices' && result.search) {
          history.replaceState(
            null,
            '',
            '/orders/invoices?invoice=' + encodeURIComponent(result.search),
          );
          window.dispatchEvent(new PopStateEvent('popstate'));
          return;
        }
        if (result.tab) setTab(result.tab);
        setSearch(result.search);
        setQuery(result.search);
        const params = new URLSearchParams(window.location.search);
        if (result.tab) params.set('tab', result.tab);
        params.set('search', result.search);
        history.replaceState(null, '', '?' + params);
      }}
      onOverviewNavigate={(next, nextTab, nextAction) => {
        navigate(next);
        if (nextTab) {
          setTab(nextTab);
          const params = new URLSearchParams(window.location.search);
          params.set('tab', nextTab);
          history.replaceState(null, '', '?' + params);
        }
        if (nextAction === 'intake' && can('inventory.write')) {
          history.pushState(null, '', '/lots/new');
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
      }}
      name={session.user.name}
      email={session.user.email}
      section={section}
      permissions={access.data?.permissions ?? []}
      onNavigate={navigate}
      onSignOut={onSignOut}
      onSecurity={() => {
        void client.visit('security').catch(() => {});
        onSecurity();
      }}
      onProfile={() => {
        void client.visit('profile').catch(() => {});
        setPersonal('profile');
      }}
      onPreferences={() => {
        void client.visit('preferences').catch(() => {});
        setPersonal('preferences');
      }}
      notifications={
        <StaffNotificationBell
          online={online}
          data={inbox.data}
          error={noticeError || inbox.error}
          busy={noticeBusy}
          connected={connected}
          onRead={readNotices}
          onOpen={(href) => {
            const params = new URL(href, window.location.origin).searchParams;
            const target = params.get('section');
            if (navigation.some((n) => n.id === target)) {
              navigate(target as StaffSection);
              const noticeTab = params.get('tab');
              if (
                noticeTab === 'withdrawals' ||
                noticeTab === 'expenses' ||
                noticeTab === 'reconciliation'
              )
                setTab(noticeTab);
              setConversationId(params.get('conversation') ?? '');
              history.replaceState(null, '', href);
              // An open Refunds and payouts page picks up the linked item.
              if (noticeTab === 'withdrawals')
                window.dispatchEvent(new PopStateEvent('popstate'));
            }
          }}
          onRetry={() => {
            setNoticeError('');
            inbox.refresh();
          }}
          hasPrevious={noticePages.length > 0}
          onNext={() => {
            if (inbox.data?.nextCursor) {
              setNoticePages((p) => [...p, noticeCursor]);
              setNoticeCursor(inbox.data.nextCursor);
            }
          }}
          onPrevious={() => {
            setNoticeCursor(noticePages.at(-1));
            setNoticePages((p) => p.slice(0, -1));
          }}
        />
      }
    >
      {section !== 'overview' &&
        section !== 'live-monitor' &&
        section !== 'lot-setup' &&
        section !== 'inventory' &&
        section !== 'batches' &&
        section !== 'buyers' &&
        section !== 'invoices' &&
        // Support has its own Inbox and All tickets headings (2026-12-05).
        section !== 'support' &&
        // Each report has its own heading (2026-12-10).
        section !== 'reports' &&
        // Engineering pages have their own headings with a Refresh button.
        section !== 'system-health' &&
        section !== 'system-logs' &&
        section !== 'mobile-logs' &&
        section !== 'database-backups' &&
        // Wallets and ledger, the wallet page, Refunds and payouts and
        // Reconciliation have their own headings.
        !(
          section === 'finance' &&
          (tab === 'ledger' ||
            tab === 'wallet' ||
            tab === 'withdrawals' ||
            tab === 'reconciliation' ||
            // Expenses has its own Finance › Expenses heading (2026-12-28).
            tab === 'expenses')
        ) && (
          <StaffHeading title={title} description={descriptions[section]}>
            {section === 'pickup' && can('pickup.manage') && (
              <StaffPickupDeskAction
                prominent={false}
                onClick={() => setCheckInOpen(true)}
              />
            )}
            {section === 'staff' && (
              <>
                <Button
                  variant="secondary"
                  onClick={() => open({ kind: 'role' })}
                >
                  Create role
                </Button>
                <Button onClick={() => open({ kind: 'invite' })}>
                  Invite staff
                </Button>
              </>
            )}
          </StaffHeading>
        )}
      {section === 'inventory' && can('inventory.read') && access.data && (
        <LotsArea
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
          permissions={access.data.permissions}
        />
      )}
      {section === 'invoices' &&
        (can('invoices.read') || can('pickup.manage')) &&
        access.data && (
          <InvoicesArea
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
            permissions={access.data.permissions}
          />
        )}
      {section === 'buyers' && can('buyers.read') && access.data && (
        <BuyersArea
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
          permissions={access.data.permissions}
        />
      )}
      {section === 'batches' && can('batches.read') && access.data && (
        <BatchesArea
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
          permissions={access.data.permissions}
          onSuppliers={() => {
            navigate('lot-setup');
            setTab('suppliers');
            history.replaceState(null, '', '/?section=lot-setup&tab=suppliers');
          }}
        />
      )}
      <StaffInventoryNavigation
        section={section}
        permissions={access.data?.permissions ?? []}
        onNavigate={navigate}
      />
      {section === 'lot-setup' && can('setup.read') && (
        <LotSetupWorkspace
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
          canManage={can('setup.manage')}
          canSeeSuppliers={can('suppliers.read') || can('setup.manage')}
          onUnauthorized={onUnauthorized}
          tab={
            lotSetupTabs.includes(tab as LotSetupTab)
              ? (tab as LotSetupTab)
              : 'categories'
          }
          onTab={(next) => {
            setTab(next);
            const params = new URLSearchParams(window.location.search);
            params.set('tab', next);
            params.delete('id');
            params.delete('bins');
            history.replaceState(null, '', '?' + params.toString());
          }}
        />
      )}
      <Dialog
        open={!!personal}
        title={personal === 'profile' ? 'Profile' : 'Preferences'}
        onClose={() => setPersonal(undefined)}
      >
        {personal && (preferences.data || personal === 'profile') ? (
          <StaffPersonalSettings
            key={personal}
            mode={personal}
            session={session}
            apiUrl={apiUrl}
            deviceId={deviceId}
            online={online}
            preferences={
              preferences.data ?? { compactTables: false, reduceMotion: false }
            }
            onSession={onSession}
            onSaved={() => {
              preferences.refresh();
              access.refresh();
            }}
          />
        ) : preferences.error ? (
          <StaffMessage>
            {preferences.error}
            <Button onClick={preferences.refresh}>Retry</Button>
          </StaffMessage>
        ) : (
          <p role="status">Loading preferences…</p>
        )}
      </Dialog>
      <Dialog
        open={!!auditId}
        title="Activity details"
        onClose={() => setAuditId(undefined)}
      >
        {auditDetail.error ? (
          <StaffMessage>{auditDetail.error}</StaffMessage>
        ) : auditDetail.data ? (
          <div className="lv-staff-audit-detail">
            <dl>
              <dt>Action</dt>
              <dd>{auditDetail.data.action}</dd>
              <dt>Staff member</dt>
              <dd>{auditDetail.data.actorName}</dd>
              <dt>Staff ID</dt>
              <dd>{auditDetail.data.actorId ?? 'System'}</dd>
              <dt>Record</dt>
              <dd>
                {auditDetail.data.entityType} · {auditDetail.data.entityId}
              </dd>
              <dt>Date and time</dt>
              <dd>
                {new Date(auditDetail.data.createdAt).toLocaleString('en-NG', {
                  timeZone: 'Africa/Lagos',
                  dateStyle: 'full',
                  timeStyle: 'long',
                })}{' '}
                (WAT)
              </dd>
              <dt>Activity ID</dt>
              <dd>{auditDetail.data.id}</dd>
            </dl>
            <h3>Before</h3>
            <pre>{auditDetail.data.before ?? 'No previous value'}</pre>
            <h3>After</h3>
            <pre>{auditDetail.data.after ?? 'No new value'}</pre>
            <p className="lv-staff-hint">
              Passwords, codes and personal contact details are redacted.
            </p>
          </div>
        ) : (
          <p role="status">Loading activity…</p>
        )}
      </Dialog>
      {notice}
      {!online && (
        <StaffMessage tone="warning">
          You are offline. Last confirmed records are shown; reconnect before
          saving.
        </StaffMessage>
      )}
      {access.data?.biddingPausedSince && (
        <StaffMessage>
          <strong>Bidding is paused by the system</strong> since{' '}
          {new Date(access.data.biddingPausedSince).toLocaleString('en-NG', {
            timeZone: 'Africa/Lagos',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })}{' '}
          WAT. Buyers can’t bid and auctions won’t close until it restarts. Held
          funds stay protected. Nobody on the team paused it, so “Resume all
          bidding” won’t restart it: it needs a technical review.
          {can('system.view') && section !== 'system-health' && (
            <>
              {' '}
              <button
                type="button"
                className="lv-staff-message-link"
                onClick={() => navigate('system-health')}
              >
                Open System health
              </button>
            </>
          )}
        </StaffMessage>
      )}
      {(access.reconnecting || records.reconnecting) &&
        !access.error &&
        !records.error && (
          <StaffMessage tone="warning">
            Reconnecting… showing your last update. It refreshes by itself when
            the connection is back.
          </StaffMessage>
        )}
      {(error || access.error) && !action && (
        <StaffMessage>{error || access.error}</StaffMessage>
      )}
      {message && !action && (
        <StaffMessage tone="success">{message}</StaffMessage>
      )}
      <UnsoldNavBadge count={unsoldCount} />
      <RiskNavBadge count={riskCounts?.openHigh} />
      <NavCounts
        apiUrl={apiUrl}
        accessToken={session.accessToken}
        deviceId={deviceId}
        enabled={can('dashboard.view')}
        queueEnabled={
          can('finance.read') ||
          can('refunds.manage') ||
          can('withdrawals.manage')
        }
      />
      {!access.data && !access.error && (
        <section className="lv-staff-panel" role="status">
          Loading your workspace…
        </section>
      )}
      {section === 'overview' && access.data && (
        <OverviewDashboard
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          name={session.user.name}
          role={access.data.roleName}
          permissions={access.data.permissions}
          onNavigate={navigate}
          onCheckIn={() => setCheckInOpen(true)}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'live-monitor' && can('auctions.manage') && (
        <LiveMonitor
          key={session.accessToken}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          isAdmin={can('auctions.control_all')}
          canOpenLot={can('inventory.read')}
          canControlLot={can('lots.control') && can('auctions.manage')}
          systemPaused={!!access.data?.biddingPausedSince}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'pickup' && can('pickup.manage') && (
        <PickupArrivals
          canAdjustStorage={can('storage.adjust')}
          canConfigureStorage={can('storage.manage')}
          arrival={arrival}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'bid-review' && can('bids.read') && (
        <BidReview
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
        />
      )}
      {checkInOpen && can('pickup.manage') && (
        <CheckInBuyer
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
          onClose={() => setCheckInOpen(false)}
          onRegistered={(visit) => {
            setArrival(visit);
            setCheckInOpen(false);
            navigate('pickup');
          }}
        />
      )}
      {section === 'support' && can('support.manage') && (
        <SupportArea
          key={conversationId}
          canReviewCancellation={can('bids.cancel')}
          session={session}
          deviceId={deviceId}
          onSession={onSession}
          online={online}
        />
      )}
      {section === 'reports' &&
        access.data &&
        staffSectionAllowed(
          {
            permission: 'reports.view',
            alsoPermission: ['finance.read', 'support.lead'],
          },
          access.data.permissions,
        ) && (
          <ReportsArea
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
            permissions={access.data.permissions}
          />
        )}
      {section === 'system-health' && can('system.view') && (
        <SystemHealthPage
          key={owner}
          credentials={credentials}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'system-logs' && can('system.view') && (
        <SystemLogsPage
          key={owner}
          credentials={credentials}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'mobile-logs' && can('system.view') && (
        <MobileLogsPage
          key={owner}
          credentials={credentials}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'database-backups' && can('system.view') && (
        <DatabaseBackupsPage
          key={owner}
          credentials={credentials}
          onUnauthorized={onUnauthorized}
        />
      )}
      {section === 'fraud' && can('risk.read') && (
        <FraudRisk
          credentials={credentials}
          online={online}
          canManage={can('risk.manage')}
          canBuyers={can('buyers.manage')}
          isAdmin={can('risk.rules')}
        />
      )}
      {section === 'auctions' && can('lots.relist') && (
        <UnsoldReview
          credentials={credentials}
          online={online}
          canSetBuyNow={can('auctions.manage')}
        />
      )}
      {section === 'staff' && memberId && (
        <StaffMemberPage
          client={client}
          id={memberId}
          online={online}
          revision={memberRevision}
          canDeactivate={can('records.archive') && memberId !== owner}
          onBack={() => setMemberId(undefined)}
          onChangeRole={(m) => open({ kind: 'assign', row: memberRow(m) })}
          onRename={(m) => open({ kind: 'rename', row: memberRow(m) })}
          onDeactivate={(m) =>
            open({ kind: 'archive', row: memberRow(m), operation: 'archive' })
          }
          {...(can('audit.read') ? { onOpenAudit: setAuditId } : {})}
        />
      )}
      {section === 'staff' && !memberId && (
        <div className="lv-staff-tabs" role="tablist" aria-label="Team records">
          {[
            ['main', 'Staff members'],
            ['roles', 'Roles & permissions'],
            ['sessions', 'Active sessions'],
          ].map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id ?? 'main');
                resetPages();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {section === 'staff' && !memberId && tab === 'sessions' && (
        <StaffSessions
          client={client}
          online={online}
          onOpenMember={setMemberId}
        />
      )}
      {/* Finance pages are chosen from the sidebar (owner, 2026-12-03). */}
      {section === 'finance' && tab === 'overview' && can('finance.read') && (
        <FinanceOverview
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'finance' &&
        tab === 'reconciliation' &&
        can('finance.read') && (
          <ReconciliationArea
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
          />
        )}
      {section === 'finance' &&
        tab === 'withdrawals' &&
        (can('finance.read') ||
          can('refunds.manage') ||
          can('refunds.request') ||
          can('withdrawals.manage')) && (
          <RefundsPayoutsArea
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
          />
        )}
      {section === 'finance' && tab === 'ledger' && can('finance.read') && (
        <LedgerArea
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'finance' &&
        tab === 'wallet' &&
        (can('finance.read') || can('wallets.read')) && (
          <WalletRoute
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
            canOpenLedger={can('finance.read')}
          />
        )}
      {section === 'finance' && tab === 'expenses' && can('expenses.read') && (
        <ExpensesArea
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'finance' &&
        tab === 'email-templates' &&
        can('email.templates') && (
          <EmailTemplatesSettings
            key={owner}
            apiUrl={apiUrl}
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
            canApprove={can('buyers.email_approve')}
          />
        )}
      {section === 'finance' && tab === 'company' && can('company.manage') && (
        <CompanySettings
          key={owner}
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'finance' && tab === 'settings' && (
        <>
          {can('fees.manage') && (
            <StrikeReasonsSettings
              apiUrl={apiUrl}
              accessToken={session.accessToken}
              deviceId={deviceId}
              online={online}
            />
          )}
          {can('fees.manage') && (
            <RelistSettingsCard
              accessToken={session.accessToken}
              deviceId={deviceId}
              online={online}
            />
          )}
          {can('fees.manage') && (
            <AuctionFeeSettings
              accessToken={session.accessToken}
              deviceId={deviceId}
              online={online}
            />
          )}
          {can('wallet.manage') && (
            <PayoutRulesSettings
              accessToken={session.accessToken}
              deviceId={deviceId}
              online={online}
            />
          )}
        </>
      )}
      {section === 'finance' &&
        tab === 'wallet-controls' &&
        can('wallet.manage') && (
          <WalletControlsSettings
            accessToken={session.accessToken}
            deviceId={deviceId}
            online={online}
          />
        )}
      {section === 'trash' && can('records.purge') && (
        <RecordRetentionCard
          apiUrl={apiUrl}
          accessToken={session.accessToken}
          deviceId={deviceId}
          online={online}
        />
      )}
      {section === 'trash' && (
        <div
          className="lv-staff-tabs"
          role="tablist"
          aria-label="Archived record type"
        >
          {(['lots', 'buyers', 'staff', 'roles'] as const)
            .filter((k) => k === 'lots' || can('staff.manage'))
            .map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={trashKind === k}
                onClick={() => {
                  setTrashKind(k);
                  resetPages();
                }}
              >
                {k === 'lots'
                  ? 'Inventory'
                  : k === 'buyers'
                    ? 'Buyers'
                    : k === 'staff'
                      ? 'Staff accounts'
                      : 'Custom roles'}
              </button>
            ))}
        </div>
      )}
      {isTable && access.data && (
        <>
          <div className="lv-staff-toolbar">
            <StaffSearch
              value={search}
              onChange={setSearch}
              onSearch={(next) => {
                if (next === query) return;
                setQuery(next);
                resetPages();
              }}
              placeholder={
                kind === 'lots'
                  ? 'Search item name or full reference'
                  : kind === 'audit'
                    ? 'Search staff name, action or record ID'
                    : kind === 'withdrawals'
                      ? 'Search transfer reference'
                      : 'Search name'
              }
            />
            {['lots', 'withdrawals', 'buyers', 'staff'].includes(kind) && (
              <select
                aria-label="Filter status"
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  resetPages();
                }}
              >
                <option value="">All statuses</option>
                {(kind === 'lots'
                  ? [
                      'draft',
                      'scheduled',
                      'open',
                      'closing',
                      'closed',
                      'cancelled',
                    ]
                  : kind === 'withdrawals'
                    ? [
                        'review',
                        'queued',
                        'processing',
                        'pending',
                        'success',
                        'failed',
                        'cancelled',
                      ]
                    : ['active', 'suspended']
                ).map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            )}
          </div>
          {records.error && <StaffMessage>{records.error}</StaffMessage>}
          {!records.data && !records.error ? (
            <section className="lv-staff-panel" role="status">
              Loading records…
            </section>
          ) : records.data?.items.length === 0 ? (
            <section className="lv-staff-panel lv-staff-empty">
              <h3>No matching records</h3>
              <p>
                {query || status
                  ? 'Try another search or remove the status filter.'
                  : 'New records will appear here as your team works.'}
              </p>
            </section>
          ) : (
            records.data && (
              <div className="lv-staff-table-wrap">
                <table className="lv-staff-table">
                  <thead>
                    <tr>
                      <th>
                        {kind === 'lots'
                          ? 'Item'
                          : kind === 'audit'
                            ? 'Action'
                            : 'Record'}
                      </th>
                      <th>{kind === 'audit' ? 'Record type' : 'Status'}</th>
                      <th>
                        {['withdrawals', 'lots'].includes(kind)
                          ? 'Amount'
                          : kind === 'audit'
                            ? 'Staff member'
                            : 'Details'}
                      </th>
                      <th>Updated (WAT)</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.data.items.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <div className="lv-staff-record">
                            {row.imageUrl && (
                              <img
                                src={row.imageUrl}
                                alt=""
                                width={48}
                                height={48}
                              />
                            )}
                            <div>
                              {kind === 'staff' ? (
                                // The name opens the staff member page.
                                <button
                                  type="button"
                                  className="lv-buyer-link lv-buyer-strong"
                                  aria-label={`Open ${row.title}`}
                                  onClick={() => setMemberId(row.id)}
                                >
                                  {row.title}
                                </button>
                              ) : (
                                <strong>{row.title}</strong>
                              )}
                              <small>{row.reference}</small>
                            </div>
                          </div>
                        </td>
                        <td>
                          <StaffBadge status={row.status} />
                        </td>
                        <td>
                          {row.amountKobo !== undefined ? (
                            <>
                              <strong className="lv-staff-amount">
                                {formatNaira(row.amountKobo)}
                              </strong>
                              <div>
                                <small>{row.detail}</small>
                              </div>
                              {row.bin !== undefined && (
                                <span
                                  className="lv-lot-bin"
                                  data-missing={row.bin === null || undefined}
                                >
                                  {row.bin ?? 'no bin'}
                                </span>
                              )}
                            </>
                          ) : kind === 'staff' ? (
                            <>
                              {row.detail}
                              {row.status !== 'invited' && (
                                <small className="lv-staff-member-sub">
                                  {row.hubs?.length
                                    ? row.hubs.join(', ')
                                    : 'All hubs'}
                                  {' · '}
                                  {row.twoFactor
                                    ? 'Two-step on'
                                    : 'Two-step not set up'}
                                  {' · '}
                                  {row.lastSignInAt
                                    ? 'last sign-in ' +
                                      new Date(row.lastSignInAt).toLocaleString(
                                        'en-NG',
                                        {
                                          timeZone: 'Africa/Lagos',
                                          day: 'numeric',
                                          month: 'short',
                                          hour: 'numeric',
                                          minute: '2-digit',
                                        },
                                      )
                                    : 'never signed in'}
                                </small>
                              )}
                            </>
                          ) : (
                            row.detail
                          )}
                        </td>
                        <td>
                          {new Date(row.updatedAt).toLocaleString('en-NG', {
                            timeZone: 'Africa/Lagos',
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                        <td>
                          <div className="lv-staff-row-actions">
                            {section === 'trash' ? (
                              <>
                                <Button
                                  size="small"
                                  onClick={() =>
                                    open({
                                      kind: 'archive',
                                      row,
                                      operation: 'restore',
                                    })
                                  }
                                >
                                  Restore
                                </Button>
                                {can('records.purge') &&
                                  ((kind === 'lots' &&
                                    row.status === 'draft') ||
                                    (kind === 'roles' &&
                                      row.status === 'Custom role')) && (
                                    <Button
                                      size="small"
                                      variant="danger"
                                      onClick={() =>
                                        open({
                                          kind: 'archive',
                                          row,
                                          operation: 'purge',
                                        })
                                      }
                                    >
                                      Delete permanently
                                    </Button>
                                  )}
                              </>
                            ) : (
                              <>
                                {kind === 'audit' && (
                                  <Button
                                    size="small"
                                    onClick={() => setAuditId(row.id)}
                                  >
                                    View changes
                                  </Button>
                                )}
                                {kind === 'buyers' &&
                                  row.id !== owner &&
                                  can('staff.manage') &&
                                  can('records.archive') && (
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      onClick={() =>
                                        open({
                                          kind: 'archive',
                                          row,
                                          operation: 'archive',
                                        })
                                      }
                                    >
                                      Archive
                                    </Button>
                                  )}
                                {kind === 'lots' &&
                                  row.status === 'draft' &&
                                  can('inventory.write') && (
                                    <Button
                                      size="small"
                                      onClick={() =>
                                        open({ kind: 'intake', row })
                                      }
                                    >
                                      Edit draft
                                    </Button>
                                  )}
                                {kind === 'lots' &&
                                  ['draft', 'closed', 'cancelled'].includes(
                                    row.status,
                                  ) &&
                                  can('records.archive') && (
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      onClick={() =>
                                        open({
                                          kind: 'archive',
                                          row,
                                          operation: 'archive',
                                        })
                                      }
                                    >
                                      Archive
                                    </Button>
                                  )}
                                {kind === 'roles' &&
                                  row.reference !== 'admin' && (
                                    <Button
                                      size="small"
                                      onClick={() =>
                                        open({ kind: 'role', row })
                                      }
                                    >
                                      Edit permissions
                                    </Button>
                                  )}
                                {kind === 'roles' &&
                                  row.status === 'Custom role' && (
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      onClick={() =>
                                        open({
                                          kind: 'archive',
                                          row,
                                          operation: 'archive',
                                        })
                                      }
                                    >
                                      Archive
                                    </Button>
                                  )}
                                {kind === 'staff' && (
                                  <span className="lv-icon-actions">
                                    <IconAction
                                      label="Edit name"
                                      icon={Pencil}
                                      tone="primary"
                                      onClick={() =>
                                        open({ kind: 'rename', row })
                                      }
                                    />
                                    {row.status === 'invited' && (
                                      <IconAction
                                        label="Resend invite"
                                        icon={Send}
                                        tone="primary"
                                        onClick={() =>
                                          open({ kind: 'reinvite', row })
                                        }
                                      />
                                    )}
                                    {row.status === 'invited' ? (
                                      // Not set up yet: it turns active by
                                      // itself when setup is finished.
                                      <IconAction
                                        label="Delete invite"
                                        icon={Trash2}
                                        tone="danger"
                                        onClick={() =>
                                          open({
                                            kind: 'archive',
                                            row,
                                            operation: 'purge',
                                          })
                                        }
                                      />
                                    ) : (
                                      <IconAction
                                        label="Change role"
                                        icon={UserCog}
                                        tone="primary"
                                        onClick={() =>
                                          open({ kind: 'assign', row })
                                        }
                                      />
                                    )}
                                    {row.id !== owner &&
                                      row.status !== 'invited' && (
                                        <IconAction
                                          label={
                                            row.status === 'active'
                                              ? 'Suspend'
                                              : 'Activate'
                                          }
                                          icon={
                                            row.status === 'active'
                                              ? UserX
                                              : UserCheck
                                          }
                                          tone={
                                            row.status === 'active'
                                              ? 'danger'
                                              : 'success'
                                          }
                                          onClick={() =>
                                            open({
                                              kind: 'buyer',
                                              row,
                                              operation:
                                                row.status === 'active'
                                                  ? 'suspend'
                                                  : 'activate',
                                            })
                                          }
                                        />
                                      )}
                                    {row.id !== owner &&
                                      row.status !== 'invited' &&
                                      can('staff.manage') &&
                                      can('records.archive') && (
                                        <IconAction
                                          label="Archive"
                                          icon={Archive}
                                          tone="neutral"
                                          onClick={() =>
                                            open({
                                              kind: 'archive',
                                              row,
                                              operation: 'archive',
                                            })
                                          }
                                        />
                                      )}
                                  </span>
                                )}
                                {kind === 'buyers' && can('buyers.manage') && (
                                  <>
                                    <Button
                                      size="small"
                                      variant={
                                        row.status === 'active'
                                          ? 'danger'
                                          : 'primary'
                                      }
                                      onClick={() =>
                                        open({
                                          kind: 'buyer',
                                          row,
                                          operation:
                                            row.status === 'active'
                                              ? 'suspend'
                                              : 'activate',
                                        })
                                      }
                                    >
                                      {row.status === 'active'
                                        ? 'Suspend'
                                        : 'Activate'}
                                    </Button>
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      onClick={() =>
                                        open({
                                          kind: 'buyer',
                                          row,
                                          operation: 'strike',
                                        })
                                      }
                                    >
                                      Add strike
                                    </Button>
                                  </>
                                )}
                                {kind === 'withdrawals' &&
                                  row.status === 'review' &&
                                  can('withdrawals.manage') && (
                                    <>
                                      <Button
                                        size="small"
                                        variant="success"
                                        onClick={() =>
                                          open({
                                            kind: 'withdrawal',
                                            row,
                                            operation: 'approve',
                                          })
                                        }
                                      >
                                        Approve
                                      </Button>
                                      <Button
                                        size="small"
                                        variant="danger"
                                        onClick={() =>
                                          open({
                                            kind: 'withdrawal',
                                            row,
                                            operation: 'reject',
                                          })
                                        }
                                      >
                                        Reject
                                      </Button>
                                    </>
                                  )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
          <nav className="lv-staff-pagination" aria-label="Record pages">
            <Button
              variant="secondary"
              disabled={!pages.length}
              onClick={() => {
                setCursor(pages.at(-1));
                setPages((p) => p.slice(0, -1));
              }}
            >
              Previous
            </Button>
            <span>Page {pages.length + 1}</span>
            <Button
              variant="secondary"
              disabled={!records.data?.nextCursor}
              onClick={() => {
                setPages((p) => [...p, cursor]);
                setCursor(records.data?.nextCursor ?? undefined);
              }}
            >
              Next
            </Button>
          </nav>
        </>
      )}
      <Dialog
        open={!!action}
        title={
          action?.kind === 'role'
            ? action.row
              ? 'Edit role permissions'
              : 'Create a custom role'
            : action?.kind === 'invite'
              ? 'Invite a staff member'
              : action?.kind === 'assign'
                ? 'Change staff role'
                : action?.kind === 'rename'
                  ? 'Edit staff member'
                  : action?.kind === 'reinvite'
                    ? 'Send a new setup link'
                    : action?.kind === 'intake'
                      ? 'Item intake'
                      : action?.kind === 'csv'
                        ? 'Bulk CSV intake'
                        : action?.kind === 'archive'
                          ? action.operation === 'purge'
                            ? action.row?.status === 'invited'
                              ? 'Delete invitation'
                              : 'Permanently delete record'
                            : action.operation === 'restore'
                              ? 'Restore record'
                              : 'Archive record'
                          : action?.kind === 'withdrawal'
                            ? 'Review withdrawal'
                            : 'Review account action'
        }
        onClose={() => {
          if (!busy && !pending.current) setAction(undefined);
        }}
      >
        {action?.kind === 'intake' ? (
          <InventoryIntake
            {...credentials}
            row={action.row}
            onSaved={records.refresh}
          />
        ) : action?.kind === 'csv' ? (
          <InventoryCsv {...credentials} onSaved={records.refresh} />
        ) : (
          <div className="lv-staff-form">
            {error && <StaffMessage>{error}</StaffMessage>}
            {message && <StaffMessage tone="success">{message}</StaffMessage>}
            {invitation ? (
              <>
                <p>
                  We’ve emailed this private setup link to the staff member. You
                  can also copy it and send it another way. It works once and
                  expires in 24 hours; they choose their own password.
                </p>
                <p className="lv-staff-invite-link" ref={inviteLink}>
                  {invitation}
                </p>
                <Button
                  variant={copied ? 'success' : 'primary'}
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(invitation)
                      .then(() => {
                        setError('');
                        setCopied(true);
                      })
                      .catch(() => {
                        // Copying blocked: select the link to copy by hand.
                        const node = inviteLink.current;
                        const selection = window.getSelection();
                        if (node && selection) {
                          const range = document.createRange();
                          range.selectNodeContents(node);
                          selection.removeAllRanges();
                          selection.addRange(range);
                        }
                        setError(
                          'Your browser blocked copying. The link is selected: press Ctrl+C to copy it.',
                        );
                      })
                  }
                >
                  {copied ? (
                    <>
                      <Check size={18} aria-hidden="true" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy size={18} aria-hidden="true" /> Copy setup link
                    </>
                  )}
                </Button>
                <span className="agn-sr-only" role="status">
                  {copied ? 'Setup link copied.' : ''}
                </span>
              </>
            ) : (
              <>
                <fieldset disabled={busy || !!pending.current}>
                  {action?.row && (
                    <p>
                      <strong>{action.row.title}</strong>
                      <br />
                      {action.row.reference}
                    </p>
                  )}
                  {(action?.kind === 'role' ||
                    action?.kind === 'invite' ||
                    action?.kind === 'rename') && (
                    <Input
                      label={action.kind === 'role' ? 'Role name' : 'Full name'}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  )}
                  {action?.kind === 'role' && (
                    <fieldset>
                      <legend>
                        Allowed functions ({permissions.length} of{' '}
                        {STAFF_PERMISSIONS.length})
                      </legend>
                      {STAFF_PERMISSION_GROUPS.map((group) => (
                        <fieldset
                          key={group.key}
                          className="lv-staff-permission-group"
                        >
                          <legend>{group.title}</legend>
                          <div className="lv-staff-permissions">
                            {group.items.map((info) => {
                              // Only an admin gives these (2026-12-11).
                              const locked =
                                session.user.role !== 'admin' &&
                                holdsRootPermission([info.permission]);
                              return (
                                <label key={info.permission}>
                                  <input
                                    type="checkbox"
                                    disabled={locked}
                                    checked={permissions.includes(
                                      info.permission,
                                    )}
                                    onChange={(e) =>
                                      setPermissions((old) =>
                                        e.target.checked
                                          ? [...old, info.permission]
                                          : old.filter(
                                              (v) => v !== info.permission,
                                            ),
                                      )
                                    }
                                  />
                                  <span>
                                    {info.label}
                                    <small>{info.description}</small>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </fieldset>
                      ))}
                    </fieldset>
                  )}
                  {(action?.kind === 'invite' ||
                    (action?.kind === 'rename' &&
                      action.row?.status === 'invited')) && (
                    <Input
                      label="Staff email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      hint={
                        action.kind === 'rename'
                          ? 'Changing the email sends a new setup link to the new address.'
                          : undefined
                      }
                    />
                  )}
                  {action?.kind === 'reinvite' && (
                    <p>
                      A new setup link will be emailed to{' '}
                      <strong>{action.row?.email ?? 'this person'}</strong>. Any
                      older link stops working.
                    </p>
                  )}
                  {(action?.kind === 'invite' || action?.kind === 'assign') && (
                    <label>
                      Role
                      <select
                        value={roleId}
                        onChange={(e) => setRoleId(e.target.value)}
                      >
                        <option value="">Select a role</option>
                        {roleOptions.data?.items.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {action?.kind === 'invite' &&
                    (roleOptions.data?.items.find((r) => r.id === roleId)
                      ?.reference === 'admin' ? (
                      <p>Admins always work across all hubs.</p>
                    ) : (
                      <StaffHubPicker
                        options={hubOptions.data}
                        value={hubIds}
                        onChange={setHubIds}
                        disabled={busy}
                      />
                    ))}
                  {action?.kind === 'archive' &&
                    action.operation === 'purge' && (
                      <>
                        <StaffMessage tone="warning">
                          This cannot be undone. Linked bids, payments, invoices
                          and audit history cannot be deleted.
                        </StaffMessage>
                        <Input
                          label="Type DELETE to confirm"
                          value={confirmWord}
                          onChange={(e) => setConfirmWord(e.target.value)}
                        />
                      </>
                    )}
                  <label>
                    Reason
                    <textarea
                      value={reason}
                      minLength={5}
                      maxLength={1000}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Explain why this action is needed."
                    />
                  </label>
                </fieldset>
                <Button
                  variant={
                    action?.operation === 'purge' ||
                    action?.operation === 'suspend'
                      ? 'danger'
                      : 'primary'
                  }
                  busy={busy}
                  disabled={
                    !online ||
                    reason.trim().length < 5 ||
                    (action?.operation === 'purge' && confirmWord !== 'DELETE')
                  }
                  onClick={() => void submit()}
                >
                  {pending.current ? 'Retry same action' : 'Confirm action'}
                </Button>
              </>
            )}
          </div>
        )}
      </Dialog>
    </StaffShell>
  );
}
