import type { StaffPermission } from './staff-permissions';

export type StaffPermissionInfo = {
  permission: StaffPermission;
  label: string;
  description: string;
};
export type StaffPermissionGroup = {
  key: string;
  title: string;
  items: readonly StaffPermissionInfo[];
};

const item = (
  permission: StaffPermission,
  label: string,
  description: string,
): StaffPermissionInfo => ({ permission, label, description });

/**
 * Every staff permission in plain words, grouped for the role form. A test
 * checks that each permission appears here exactly once.
 */
export const STAFF_PERMISSION_GROUPS: readonly StaffPermissionGroup[] = [
  {
    key: 'overview',
    title: 'Overview and reports',
    items: [
      item('dashboard.view', 'See the overview', 'Daily figures and alerts.'),
      item(
        'reports.view',
        'See reports',
        'Sales, auctions, inventory, buyers and operations reports.',
      ),
      item(
        'reports.manage',
        'Schedule reports and build exports',
        'Email reports on a schedule and make custom exports.',
      ),
      item('audit.read', 'See the activity log', 'Who changed what, and when.'),
    ],
  },
  {
    key: 'items',
    title: 'Items and stock',
    items: [
      item('inventory.read', 'See items', 'Lots, photos and their history.'),
      item(
        'inventory.write',
        'Add and edit items',
        'Create drafts, edit details and upload photos.',
      ),
      item(
        'lots.delete',
        'Delete items',
        'Move items to Deleted, where an admin can restore them.',
      ),
      item('lots.cost', 'See what an item cost', 'The cost of each lot.'),
      item(
        'lots.relist',
        'Relist unsold items',
        'Put items from Unsold review back on sale.',
      ),
      item('batches.read', 'See batches', 'Batch names and item counts.'),
      item(
        'batches.receive',
        'Receive batches',
        'Mark a delivery as received.',
      ),
      item(
        'batches.manage',
        'Manage batches',
        'Add, edit, close and write off batches.',
      ),
      item(
        'batches.costs',
        'See batch costs',
        'What stock cost and what it earned.',
      ),
      item('suppliers.read', 'See suppliers', 'Supplier contacts and totals.'),
      item(
        'suppliers.bank',
        'See supplier bank details',
        'Account numbers used to pay suppliers.',
      ),
      item(
        'setup.read',
        'See lot setup',
        'Categories, locations, bins, conditions and brands.',
      ),
      item(
        'setup.manage',
        'Change lot setup',
        'Add and edit categories, locations, bins, conditions and brands.',
      ),
    ],
  },
  {
    key: 'auctions',
    title: 'Auctions and bids',
    items: [
      item(
        'auctions.manage',
        'Run auctions',
        'Schedule items and watch Live monitor.',
      ),
      item(
        'lots.control',
        'Control one item',
        'Pause, extend or close one item from Live monitor.',
      ),
      item(
        'auctions.control_all',
        'Pause all bidding',
        'Pause and resume bidding on every item at once.',
      ),
      item('bids.read', 'See bids', 'Bid history on each item.'),
      item(
        'bids.cancel',
        'Cancel bids',
        'Approve a buyer’s request to cancel a bid.',
      ),
      item(
        'fees.manage',
        'Change auction fees',
        'Buyer premium, lot fee and service charges.',
      ),
    ],
  },
  {
    key: 'warehouse',
    title: 'Warehouse and pickup',
    items: [
      item(
        'pickup.manage',
        'Run the pickup desk',
        'Check passes and hand items to buyers.',
      ),
      item('storage.manage', 'Manage storage', 'Move items between bins.'),
      item(
        'storage.adjust',
        'Adjust storage',
        'Correct stock counts and storage records.',
      ),
    ],
  },
  {
    key: 'buyers',
    title: 'Buyers',
    items: [
      item('buyers.read', 'See buyers', 'The buyers list and each profile.'),
      item(
        'buyers.names',
        'See buyers’ full names',
        'Full names on items and in bid history; others see initials.',
      ),
      item(
        'buyers.contact',
        'See phone numbers and emails',
        'Full contact details instead of masked ones.',
      ),
      item(
        'buyers.manage',
        'Act on buyer accounts',
        'Suspend, restore and give strikes.',
      ),
      item('buyers.export', 'Export buyers', 'Download the buyers list.'),
      item('buyers.email', 'Email one buyer', 'Send a message to one buyer.'),
      item(
        'buyers.email_group',
        'Write group emails',
        'Write emails to a group of buyers.',
      ),
      item(
        'buyers.email_approve',
        'Approve group emails',
        'Approve group emails written by someone else.',
      ),
      item(
        'email.templates',
        'Edit email templates',
        'The templates staff start from.',
      ),
      item('risk.read', 'See fraud flags', 'Flagged accounts and why.'),
      item(
        'risk.manage',
        'Act on fraud flags',
        'Clear, hold or escalate flagged accounts.',
      ),
      item('risk.rules', 'Change fraud rules', 'What raises a fraud flag.'),
    ],
  },
  {
    key: 'support',
    title: 'Support',
    items: [
      item(
        'support.manage',
        'Answer support',
        'Reply to buyers’ chats and tickets.',
      ),
      item(
        'support.lead',
        'Lead the support team',
        'Assign, transfer and close anyone’s tickets; support settings.',
      ),
    ],
  },
  {
    key: 'money',
    title: 'Money',
    items: [
      item(
        'finance.read',
        'See finance',
        'Finance overview, the full ledger and exports.',
      ),
      item(
        'wallets.read',
        'See one wallet',
        'A buyer’s balance and recent activity.',
      ),
      item(
        'wallets.freeze',
        'Freeze wallets',
        'Freeze and unfreeze a buyer’s wallet.',
      ),
      item(
        'wallet.manage',
        'Adjust wallets',
        'Make wallet adjustments through the ledger.',
      ),
      item('invoices.read', 'See invoices', 'Invoices and their status.'),
      item(
        'invoices.manage',
        'Manage invoices',
        'Resend invoices and add notes.',
      ),
      item(
        'refunds.request',
        'Ask for refunds',
        'Request a refund for someone else to approve.',
      ),
      item(
        'refunds.manage',
        'Approve refunds',
        'Approve or reject refunds, never your own request.',
      ),
      item(
        'withdrawals.manage',
        'Review withdrawals',
        'Approve or reject withdrawals held for review.',
      ),
      item('expenses.read', 'See expenses', 'Expenses and budgets.'),
      item('expenses.record', 'Record expenses', 'Add and edit expenses.'),
      item(
        'expenses.approve',
        'Approve expenses',
        'Approve large expenses, never your own.',
      ),
      item(
        'expenses.budget',
        'Set expense rules',
        'Budgets, categories and approval limits.',
      ),
      item(
        'reconciliation.manage',
        'Reconcile payments',
        'Explain differences and close days.',
      ),
      item(
        'reconciliation.correct',
        'Correct and reopen days',
        'Post corrections and reopen a closed day.',
      ),
      item(
        'ledger.check',
        'Run ledger checks',
        'Check every wallet against the ledger now.',
      ),
      item(
        'company.manage',
        'Change company details',
        'The details printed on invoices.',
      ),
    ],
  },
  {
    key: 'admin',
    title: 'Administration',
    items: [
      item(
        'records.archive',
        'Archive records',
        'Archive and restore records.',
      ),
      item(
        'staff.manage',
        'Manage staff and roles',
        'Invite staff, change roles and deactivate accounts. Only an admin can give this.',
      ),
      item(
        'records.purge',
        'Delete for good',
        'Remove deleted records permanently. Only an admin can give this.',
      ),
    ],
  },
  {
    key: 'engineering',
    title: 'Engineering',
    items: [
      item(
        'system.view',
        'See system health, logs and backups',
        'Service status, job queues, server and app errors, and database backups. View only.',
      ),
    ],
  },
];

const byPermission = new Map(
  STAFF_PERMISSION_GROUPS.flatMap((g) => g.items).map((i) => [i.permission, i]),
);
export const staffPermissionLabel = (permission: string) =>
  byPermission.get(permission as StaffPermission)?.label ?? permission;
