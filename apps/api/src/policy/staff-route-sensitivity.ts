/**
 * How careful the staff policy is with each staff endpoint:
 * - account: a person's own sign-in and security pages, always open to them;
 * - normal: everyday work;
 * - sensitive: hands out personal data or exports, or mails many buyers;
 * - critical: moves money, changes rules or access, or deletes for good.
 *
 * Sensitive and critical both need a confirmation from the last ten minutes.
 * Every staff endpoint that changes something is listed, and the
 * endpoint-permissions test fails when a new one is missing. Until it is
 * listed the guard treats it as critical.
 */
export type Sensitivity = 'account' | 'normal' | 'sensitive' | 'critical';

const list = (level: Sensitivity, routes: string) =>
  routes
    .trim()
    .split('\n')
    .map((route) => [route.trim(), level] as const);

export const staffRouteSensitivity: ReadonlyMap<string, Sensitivity> = new Map([
  ...list(
    'account',
    `
    GET auth/profile
    GET auth/security
    POST auth/security/email
    POST auth/security/finish
    POST auth/security/start
    POST auth/staff/activity
    POST auth/staff/change-password
    GET auth/staff/session
    GET staff/me
    GET auth/staff/confirm
    POST auth/staff/confirm/start
    POST auth/staff/confirm/finish
  `,
  ),
  ...list(
    'critical',
    `
    POST admin/auction-fees
    POST admin/bid-cancellations/:id/approve
    POST admin/finance/reconciliation/apply
    POST admin/finance/reconciliation/correct
    POST admin/finance/reconciliation/refund
    POST admin/finance/wallets/:id/freeze
    POST admin/finance/wallets/:id/unfreeze
    POST admin/inventory/lots/:id/purge
    POST admin/invoices/company
    POST admin/invoices/refunds/decide
    POST admin/lot-setup/deleted/purge
    POST admin/refunds-payouts/:ref/:action
    POST admin/refunds-payouts/rules
    POST admin/risk/accounts/action
    POST admin/risk/rules
    POST admin/wallet-controls
    POST admin/withdrawals/:id/review
    POST staff/assignment
    POST staff/buyer-action
    POST staff/invite
    POST staff/member-action
    POST staff/member-hubs
    POST staff/record-retention
    POST staff/reinvite
    POST staff/roles
  `,
  ),
  ...list(
    'sensitive',
    `
    GET admin/batches/export
    POST admin/buyers/:id/reveal-phone
    GET admin/buyers/export
    POST admin/email-groups/campaigns/decide
    GET admin/finance/overview/pnl-export
    GET admin/inventory/export
    GET admin/invoices/export
    POST admin/report-exports
    POST admin/report-exports/:id/link
    POST admin/report-schedules
    PATCH admin/report-schedules/:id
    PUT admin/support/service-notice
  `,
  ),
  ...list(
    'normal',
    `
    POST admin/batches
    POST admin/batches/:id/files
    POST admin/batches/:id/files/:fileId/remove
    POST admin/batches/:id/write-off
    POST admin/batches/close
    POST admin/batches/delete
    POST admin/batches/receive
    POST admin/batches/reopen
    POST admin/batches/restore
    POST admin/buyers/:id/emails
    POST admin/buyers/:id/emails/preview
    POST admin/buyers/:id/notes
    POST admin/buyers/email-templates
    POST admin/buyers/email-templates/remove
    PUT admin/buyers/preferences
    POST admin/buyers/strike-reasons
    POST admin/buyers/strike-reasons/remove
    POST admin/email-groups/campaigns
    POST admin/email-groups/campaigns/cancel
    POST admin/email-groups/campaigns/submit
    POST admin/email-groups/count
    POST admin/email-groups/members
    POST admin/email-groups/preview
    POST admin/email-groups/saved
    POST admin/email-groups/saved/:id/remove
    POST admin/email-groups/settings
    POST admin/email-groups/test
    POST admin/expenses
    POST admin/expenses/budgets
    POST admin/expenses/budgets/copy
    POST admin/expenses/categories
    POST admin/expenses/decide
    POST admin/expenses/settings
    POST admin/expenses/void
    POST admin/finance/ledger/integrity/run
    POST admin/finance/reconciliation/check
    POST admin/finance/reconciliation/close
    POST admin/finance/reconciliation/explain
    POST admin/finance/reconciliation/refund/check
    POST admin/finance/reconciliation/reopen
    POST admin/finance/reconciliation/sync
    POST admin/inventory/bulk
    POST admin/inventory/csv-check
    POST admin/inventory/csv-import
    POST admin/inventory/labels
    POST admin/inventory/lots
    PATCH admin/inventory/lots/:id
    POST admin/inventory/lots/:id/archive
    POST admin/inventory/lots/:id/coming-soon
    POST admin/inventory/lots/:id/delete
    POST admin/inventory/lots/:id/duplicate
    POST admin/inventory/lots/:id/photos
    POST admin/inventory/lots/:id/restore
    POST admin/inventory/lots/:id/unarchive
    PATCH admin/inventory/preferences
    POST admin/inventory/views
    POST admin/inventory/views/:id/delete
    POST admin/invoices/disputes
    POST admin/invoices/notes
    POST admin/invoices/refunds
    POST admin/invoices/refunds/send-back
    POST admin/invoices/resend
    POST admin/lot-setup/bins
    POST admin/lot-setup/bins/batch
    POST admin/lot-setup/bins/delete
    POST admin/lot-setup/brands
    POST admin/lot-setup/brands/delete
    POST admin/lot-setup/brands/merge
    POST admin/lot-setup/categories
    POST admin/lot-setup/categories/delete
    POST admin/lot-setup/categories/move-lots
    POST admin/lot-setup/categories/order
    POST admin/lot-setup/categories/visibility
    POST admin/lot-setup/conditions
    POST admin/lot-setup/conditions/order
    POST admin/lot-setup/deleted/restore
    POST admin/lot-setup/locations
    POST admin/lot-setup/locations/bin-rule
    POST admin/lot-setup/locations/close
    POST admin/lot-setup/locations/delete
    POST admin/lot-setup/locations/staff
    POST admin/lot-setup/suppliers
    POST admin/lot-setup/suppliers/active
    POST admin/lot-setup/suppliers/delete
    POST admin/lots
    PATCH admin/lots/:id
    PATCH admin/lots/:id/auto-relist
    PATCH admin/lots/:id/fixed-price
    POST admin/lots/:id/images/uploads
    POST admin/lots/:id/images/uploads/:uploadId/complete
    POST admin/lots/:id/schedule
    PATCH admin/lots/:id/top-deal
    POST admin/relist-settings
    POST admin/report-exports/preview
    DELETE admin/report-schedules/:id
    POST admin/report-schedules/:id/pause
    POST admin/report-schedules/:id/resume
    POST admin/report-schedules/:id/test
    POST admin/risk/flags/resolve
    POST admin/risk/strikes/revoke
    PATCH admin/support/assistant/:key
    POST admin/support/help-articles
    PATCH admin/support/help-articles/:id
    POST admin/support/me
    POST admin/support/saved-replies
    PATCH admin/support/saved-replies/:id
    PUT admin/support/settings
    POST admin/support/tickets/:id/actions
    POST admin/support/tickets/bulk
    POST admin/unsold/:id/relist
    POST admin/unsold/:id/restore
    POST admin/unsold/dismiss
    POST admin/unsold/relist
    POST auth/change-password
    PATCH auth/profile
    POST auth/realtime-session
    POST pickup/staff/arrivals/:id
    POST pickup/storage/adjust
    POST pickup/storage/centres
    POST pickup/storage/ready
    POST pickup/visits/:id/cancel
    POST pickup/visits/:id/collect
    POST pickup/visits/scan
    POST staff/activity
    POST staff/archive
    POST staff/bid-review/:id/open
    POST staff/import
    POST staff/live-monitor/control
    POST staff/live-monitor/history
    POST staff/live-monitor/lot-control
    POST staff/live-monitor/message
    POST staff/notifications/read
    POST staff/preferences
    POST staff/rename
    POST staff/setup
    POST staff/setup/archive
    POST support/conversations
    POST support/conversations/:id/actions
    POST support/conversations/:id/live-access
    POST support/conversations/:id/messages
    POST support/conversations/:id/rating
    POST support/conversations/:id/seen
    POST support/lots/:id/bid-cancellation
    PATCH support/messages/:id
    POST support/presence
    POST support/staff/conversations
  `,
  ),
]);

/** Listed level; otherwise reading is normal and changing is critical. */
export function sensitivityOf(route: string): Sensitivity {
  return (
    staffRouteSensitivity.get(route) ??
    (route.startsWith('GET ') ? 'normal' : 'critical')
  );
}

const trim = (path: unknown) =>
  (Array.isArray(path) ? path.slice(0, 1) : [path])
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.replace(/^\/|\/$/g, ''))
    .filter(Boolean);
/** "POST staff/invite", from a controller's and handler's Nest paths. */
export const routeName = (method: string, base: unknown, path: unknown) =>
  `${method} ${[...trim(base), ...trim(path)].join('/')}`;
