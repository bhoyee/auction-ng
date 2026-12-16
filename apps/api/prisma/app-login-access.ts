// What the API's own database login may do (2026-12-16). It can read, add and
// change rows everywhere except below, and delete only where the product really
// deletes. It can't change tables, switch off triggers, empty a table or make
// logins. `tests/app-login-access.test.ts` compares this with the code.

/** Rows the API deletes. Add a table here in the change that deletes from it. */
export const deletableTables = [
  'auth_rate_limits',
  'batch_attachments',
  'batch_categories',
  'batch_recalc_queue',
  'batches',
  'bins',
  'brand_categories',
  'brands',
  'buyer_saved_searches',
  'buyer_search_history',
  'buyer_sign_in_guards',
  'buyer_stats_dirty',
  'categories',
  'category_conditions',
  'category_fields',
  'email_campaign_recipients',
  'emails',
  'expense_budgets',
  'image_uploads',
  'location_opening_hours',
  'location_staff',
  'locations',
  'lot_bidder_messages',
  'lot_costs',
  'lot_images',
  'lots',
  'notifications',
  'pickup_storage_centres',
  'report_run_deliveries',
  'saved_search_matches',
  'saved_search_scans',
  'search_index_jobs',
  'staff_invitations',
  'staff_lot_views',
  'staff_memberships',
  'staff_roles',
  'suppliers',
  'support_attachments',
  'unsold_dismissals',
  'users',
  'watchlist',
] as const;

/** History: rows are added and read, never changed. */
export const addOnlyTables = [
  'audit_log',
  'bid_acceptances',
  'bids',
  'ledger_accounts',
  'ledger_corrections',
  'ledger_entries',
  'ledger_journals',
  'ledger_transactions',
  'phone_reveals',
  'session_risk_events',
  'staff_actions',
  'staff_refunds',
] as const;

/** Not the API's business. */
export const hiddenTables = ['_prisma_migrations'] as const;

/** Owner-run functions the API may call. Nobody else may. */
export const ownerFunctions = [
  'clear_support_audit_text(uuid)',
  'refresh_report_view(text)',
] as const;
