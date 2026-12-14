export const STAFF_PERMISSIONS = [
  'dashboard.view',
  'inventory.read',
  'inventory.write',
  'auctions.manage',
  'bids.read',
  'storage.manage',
  'storage.adjust',
  'pickup.manage',
  'buyers.read',
  'buyers.manage',
  'support.manage',
  'finance.read',
  'refunds.manage',
  'withdrawals.manage',
  'wallet.manage',
  'fees.manage',
  'bids.cancel',
  'audit.read',
  'records.archive',
  'staff.manage',
  'setup.manage',
  // Read-only access to Lot setup (categories, locations, bins, conditions,
  // suppliers, brands) for roles that pick these values on lots.
  'setup.read',
  'records.purge',
  // Relist unsold items from Unsold review (owner decision 2026-11-13).
  'lots.relist',
  // Delete lots (soft delete, restorable by an admin for 30 days).
  'lots.delete',
  // Inventory batches (T15e): names and item counts; mark received; add, edit,
  // close and write off; and what stock cost and earned.
  'batches.read',
  'batches.receive',
  'batches.manage',
  'batches.costs',
  // Supplier contacts and totals, and their bank details.
  'suppliers.read',
  'suppliers.bank',
  // What one lot cost.
  'lots.cost',
  // Invoices (T15f): see; resend, note; ask for a refund (refunds.manage
  // approves it, once, and never your own request; 2026-12-02); company
  // details printed on invoices.
  'invoices.read',
  'invoices.manage',
  'refunds.request',
  'company.manage',
  // Fraud and risk (2026-11-30): see flags and accounts; act on them.
  'risk.read',
  'risk.manage',
  // Buyers module (2026-12-01): see full phone numbers and email addresses
  // (and reveal a phone); export the list; email one buyer; write group
  // emails; approve group emails sent by someone else. Admins hold them all.
  'buyers.contact',
  'buyers.export',
  'buyers.email',
  'buyers.email_group',
  'buyers.email_approve',
  // Edit the email templates staff start from (Settings › Email templates).
  'email.templates',
  // Expenses (Finance part 2, 2026-12-02): see them; record them; approve
  // large ones (never your own); set budgets, categories and thresholds.
  'expenses.read',
  'expenses.record',
  'expenses.approve',
  'expenses.budget',
  // Paystack reconciliation (Finance part 4, 2026-12-03): explain or apply
  // exceptions and close days. Viewing needs finance.read. Admins hold it and
  // can give it to others; no role has it by default.
  'reconciliation.manage',
  // One buyer's wallet page (Finance › Wallets and ledger, 2026-12-03):
  // support and ops managers answer wallet questions with it. The float,
  // the full ledger and exports still need finance.read.
  'wallets.read',
  // Freeze and unfreeze a buyer's wallet (Wallets and ledger part 2,
  // 2026-12-04): admins and finance by default.
  'wallets.freeze',
  // Support team lead (tickets, 2026-12-05): assign and transfer tickets,
  // bulk actions and support settings. Ops managers and admins by default.
  'support.lead',
  // Insights › Reports (2026-12-10): Sales, Auctions, Inventory, Buyers and
  // Operations. Finance also needs finance.read; Support needs support.lead.
  'reports.view',
  // Scheduled email reports and the custom export builder. Admins only by
  // default; an admin can give it to any role or staff member.
  'reports.manage',
  // Owner decision 2026-12-11: every function an admin has can be given to
  // any role. These replace checks that used to name a role.
  // Pause, extend or close one item from Live monitor (managers by default).
  'lots.control',
  // Pause and resume all bidding at once (admins only by default).
  'auctions.control_all',
  // See buyers' full names on lots and in bid history (managers by default).
  'buyers.names',
  // Post reconciliation corrections and reopen a closed day (admins only).
  'reconciliation.correct',
  // Change fraud and risk rules (admins only by default).
  'risk.rules',
  // Run the ledger checks now (admins only by default).
  'ledger.check',
  // Engineering › System health (2026-12-14): service status, queues, bid
  // speed and server use. Admins only by default.
  'system.view',
] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];
const staff = ['admin', 'manager', 'intake', 'warehouse', 'finance', 'support'];
const defaults: Record<string, readonly StaffPermission[]> = {
  manager: [
    'dashboard.view',
    'inventory.read',
    'inventory.write',
    'auctions.manage',
    'pickup.manage',
    'records.archive',
    'setup.manage',
    'setup.read',
    'lots.relist',
    'lots.delete',
    'batches.read',
    'batches.receive',
    'batches.manage',
    'batches.costs',
    'suppliers.read',
    'invoices.read',
    'invoices.manage',
    'refunds.request',
    'refunds.manage',
    'expenses.read',
    'wallets.read',
    'support.manage',
    'support.lead',
    'reports.view',
    'lots.control',
    'buyers.names',
  ],
  support: [
    'dashboard.view',
    'buyers.read',
    'support.manage',
    'setup.read',
    'invoices.read',
    'invoices.manage',
    'refunds.request',
    'wallets.read',
  ],
  intake: [
    'inventory.read',
    'inventory.write',
    'setup.read',
    'batches.read',
    'batches.receive',
  ],
  warehouse: ['pickup.manage', 'setup.read', 'batches.read', 'batches.receive'],
  finance: [
    'finance.read',
    'withdrawals.manage',
    'setup.read',
    'batches.read',
    'batches.costs',
    'suppliers.read',
    'suppliers.bank',
    'lots.cost',
    'invoices.read',
    'invoices.manage',
    'refunds.request',
    'expenses.read',
    'expenses.record',
    'wallets.read',
    'wallets.freeze',
    'reports.view',
  ],
};
export function staffPermissionsFor(
  role: string,
  assigned?: readonly string[],
): StaffPermission[] {
  if (!staff.includes(role)) return [];
  if (role === 'admin') return [...STAFF_PERMISSIONS];
  const granted = assigned ?? defaults[role] ?? [];
  // Anyone who can change Lot setup can also read it.
  return [
    ...new Set(
      granted.includes('setup.manage') ? [...granted, 'setup.read'] : granted,
    ),
  ].filter((value): value is StaffPermission =>
    STAFF_PERMISSIONS.some((p) => p === value),
  );
}

/**
 * Admin-only by default (owner decision 2026-12-11). An admin may give them
 * to another role; only an admin can grant, change or remove them, and only
 * an admin acts on an admin account.
 */
export const ROOT_STAFF_PERMISSIONS = [
  'staff.manage',
  'records.purge',
] as const satisfies readonly StaffPermission[];
export const holdsRootPermission = (permissions: readonly string[]) =>
  permissions.some((p) =>
    (ROOT_STAFF_PERMISSIONS as readonly string[]).includes(p),
  );
