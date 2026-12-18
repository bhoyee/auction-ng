'use client';
import {
  Activity,
  Archive,
  Layers,
  BarChart3,
  Building2,
  ClipboardList,
  Headphones,
  LayoutDashboard,
  Package,
  ScanLine,
  Settings,
  SlidersHorizontal,
  ShieldCheck,
  ShieldAlert,
  ScrollText,
  Truck,
  Users,
  Wallet,
  Mail,
  Undo2,
  HeartPulse,
  DatabaseBackup,
  FileWarning,
  Smartphone,
} from 'lucide-react';
import type { StaffSection } from '../web/staff-dashboard-view';

type Entry = {
  label: string;
  section?: StaffSection;
  permission: string;
  /** Other permissions that also open this entry. */
  alsoPermission?: string | readonly string[];
  icon: typeof Package;
  tab?: string;
  action?: string;
};
const groups: { label: string; items: Entry[] }[] = [
  {
    label: '',
    items: [
      {
        label: 'Overview',
        section: 'overview',
        permission: 'dashboard.view',
        icon: LayoutDashboard,
      },
    ],
  },
  {
    label: 'Auctions',
    items: [
      {
        label: 'Live monitor',
        section: 'live-monitor',
        permission: 'auctions.manage',
        icon: Activity,
      },
      {
        // Unsold items to relist, plus Top Deals and prices.
        label: 'Unsold review',
        section: 'auctions',
        permission: 'lots.relist',
        icon: ClipboardList,
      },
      {
        label: 'Lots',
        section: 'inventory',
        permission: 'inventory.read',
        icon: Package,
      },
      {
        label: 'Inventory batches',
        section: 'batches',
        permission: 'batches.read',
        icon: Layers,
      },
    ],
  },
  {
    label: 'Orders',
    items: [
      {
        label: 'Invoices',
        section: 'invoices',
        permission: 'invoices.read',
        icon: ClipboardList,
      },
      {
        label: 'Pickup desk',
        section: 'pickup',
        permission: 'pickup.manage',
        icon: ScanLine,
      },
      { label: 'Deliveries', permission: 'pickup.manage', icon: Truck },
    ],
  },
  {
    label: 'Buyers',
    items: [
      {
        label: 'Buyers',
        section: 'buyers',
        permission: 'buyers.read',
        icon: Users,
      },
      {
        label: 'Fraud and risk',
        section: 'fraud',
        permission: 'risk.read',
        icon: ShieldAlert,
      },
    ],
  },
  {
    label: 'Finance',
    items: [
      {
        label: 'Finance overview',
        section: 'finance',
        permission: 'finance.read',
        icon: BarChart3,
      },
      {
        label: 'Wallets and ledger',
        section: 'finance',
        tab: 'ledger',
        permission: 'finance.read',
        icon: Wallet,
      },
      {
        label: 'Refunds and payouts',
        section: 'finance',
        tab: 'withdrawals',
        permission: 'finance.read',
        // Refund requesters (support) follow their own requests here.
        alsoPermission: [
          'refunds.manage',
          'withdrawals.manage',
          'refunds.request',
        ],
        icon: Undo2,
      },
      {
        label: 'Expenses',
        section: 'finance',
        tab: 'expenses',
        permission: 'expenses.read',
        icon: ClipboardList,
      },
      {
        label: 'Reconciliation',
        section: 'finance',
        tab: 'reconciliation',
        permission: 'finance.read',
        icon: ShieldCheck,
      },
    ],
  },
  {
    label: 'Support',
    items: [
      {
        label: 'Tickets',
        section: 'support',
        permission: 'support.manage',
        icon: Headphones,
      },
    ],
  },
  {
    label: 'Insights',
    items: [
      {
        label: 'Reports',
        section: 'reports',
        permission: 'reports.view',
        alsoPermission: ['finance.read', 'support.lead'],
        icon: BarChart3,
      },
    ],
  },
  {
    label: 'Settings',
    items: [
      // One entry: categories, locations, bins, conditions, suppliers, brands
      // and Deleted items are tabs inside the Lot setup page.
      {
        label: 'Lot setup',
        section: 'lot-setup',
        permission: 'setup.read',
        icon: SlidersHorizontal,
      },
      {
        label: 'Staff and roles',
        section: 'staff',
        permission: 'staff.manage',
        icon: Users,
      },
      {
        label: 'Audit log',
        section: 'audit',
        permission: 'audit.read',
        icon: ScrollText,
      },
      {
        label: 'Fees and rules',
        section: 'finance',
        tab: 'settings',
        permission: 'fees.manage',
        alsoPermission: 'wallet.manage',
        icon: Settings,
      },
      {
        // Its own entry (2026-12-17) so staff can find it quickly in a problem.
        label: 'Wallet controls',
        section: 'finance',
        tab: 'wallet-controls',
        permission: 'wallet.manage',
        icon: Wallet,
      },
      {
        label: 'Company details',
        section: 'finance',
        tab: 'company',
        permission: 'company.manage',
        icon: Building2,
      },
      {
        label: 'Email templates',
        section: 'finance',
        tab: 'email-templates',
        permission: 'email.templates',
        icon: Mail,
      },
      {
        label: 'Archived records',
        section: 'trash',
        permission: 'records.archive',
        icon: Archive,
      },
    ],
  },
  {
    // Engineering (2026-12-14).
    label: 'Engineering',
    items: [
      {
        label: 'System health',
        section: 'system-health',
        permission: 'system.view',
        icon: HeartPulse,
      },
      {
        label: 'System logs',
        section: 'system-logs',
        permission: 'system.view',
        icon: FileWarning,
      },
      {
        label: 'Mobile logs',
        section: 'mobile-logs',
        permission: 'system.view',
        icon: Smartphone,
      },
      {
        label: 'Database backups',
        section: 'database-backups',
        permission: 'system.view',
        icon: DatabaseBackup,
      },
    ],
  },
];
function allowed(item: Entry, permissions: readonly string[]) {
  const also =
    typeof item.alsoPermission === 'string'
      ? [item.alsoPermission]
      : (item.alsoPermission ?? []);
  return (
    permissions.includes(item.permission) ||
    also.some((p) => permissions.includes(p))
  );
}
export function StaffNavigation({
  permissions,
  onNavigate,
  currentSection = 'overview',
  currentTab,
}: {
  currentSection?: StaffSection;
  currentTab?: string;
  permissions: readonly string[];
  onNavigate: (section: StaffSection, tab?: string, action?: string) => void;
}) {
  return (
    <nav aria-label="Staff navigation">
      {groups.map((group) => {
        const items = group.items.filter((item) => allowed(item, permissions));
        if (!items.length) return null;
        return (
          <div className="lv-staff-nav-group" key={group.label}>
            {group.label && <p className="lv-staff-nav-label">{group.label}</p>}
            {items.map((item) => (
              <button
                type="button"
                key={item.label}
                title={
                  item.section
                    ? item.label
                    : item.label + ' · not available yet'
                }
                aria-label={item.label}
                aria-current={
                  !item.action &&
                  (item.section === currentSection ||
                    (item.section === 'lot-setup' &&
                      ['categories', 'centres'].includes(currentSection))) &&
                  (item.tab
                    ? item.tab === currentTab
                    : item.section !== 'finance' ||
                      !groups.some((group) =>
                        group.items.some(
                          (candidate) =>
                            candidate.section === 'finance' &&
                            candidate.tab === currentTab &&
                            allowed(candidate, permissions),
                        ),
                      ))
                    ? 'page'
                    : undefined
                }
                disabled={!item.section}
                onClick={() =>
                  item.section &&
                  onNavigate(item.section, item.tab, item.action)
                }
              >
                <item.icon size={18} />
                <span>{item.label}</span>
                {item.section && (
                  <span
                    className="lv-admin-nav-count"
                    id={
                      'overview-count-' +
                      item.label.toLowerCase().replaceAll(' ', '-')
                    }
                  />
                )}
                {!item.section && (
                  <small className="lv-admin-nav-planned">Later</small>
                )}
              </button>
            ))}
          </div>
        );
      })}
    </nav>
  );
}
