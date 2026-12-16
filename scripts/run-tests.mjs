import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
if (existsSync(new URL('.env', root)))
  loadEnvFile(fileURLToPath(new URL('.env', root)));
const apiRequire = createRequire(new URL('apps/api/package.json', root));
const { default: pg } = await import(
  pathToFileURL(apiRequire.resolve('pg')).href
);
if (!process.env.DATABASE_URL)
  throw new Error('DATABASE_URL is required for database tests.');
const adminUrl = new URL(
  process.env.TEST_DATABASE_ADMIN_URL ?? process.env.DATABASE_URL,
);
const databaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const authDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const ledgerDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const searchDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const bidDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const buyerDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const topDealsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const purchaseDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const controlsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const feesDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const prebidDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const cancellationDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const withdrawalsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const riskDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
// A Buy Now fixture needs a bid-engine runtime, which turns on bid fences
// for the whole database, so it gets its own.
const riskBuyNowDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
// Buyers list counts every buyer, so it has a database of its own.
// Reconciliation checks whole Lagos days, so other tests' payments stay out.
const reconciliationDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const buyersAdminDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const buyerDetailDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const emailGroupsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const expensesDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const financeOverviewDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
// Ledger integrity checks read every wallet, so they get a database of their own.
const walletLedgerDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffAdminDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffIdleDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const buyerIdleDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffOptionalMfaDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffMembersDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffHubsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const recordRetentionDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const buyerSignInLockDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffActivityDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const watchLaunchDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const staffSetupDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const overviewDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const storageDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const liveMonitorDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const watchResultsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const savedSearchDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const watchEndingDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const lotSetupDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const unsoldRelistDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const lotsAdminDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const batchesDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const invoicesDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const unlockDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const supportTicketsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const reportsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const reportExportsDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const reportSchedulesDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
const systemHealthDatabaseName = `auction_ng_test_${randomBytes(8).toString('hex')}`;
if (!/^auction_ng_test_[a-f0-9]{16}$/.test(databaseName))
  throw new Error('Invalid test database name.');
const pool = new pg.Pool({
  connectionString: adminUrl.href,
  connectionTimeoutMillis: 5000,
});
try {
  await pool.query(`CREATE DATABASE "${databaseName}"`);
  await pool.query(`CREATE DATABASE "${authDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${ledgerDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${searchDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${bidDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${buyerDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${topDealsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${purchaseDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${controlsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${feesDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${prebidDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${cancellationDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${withdrawalsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${riskDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${riskBuyNowDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${reconciliationDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${buyersAdminDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${buyerDetailDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${emailGroupsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${expensesDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${financeOverviewDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${walletLedgerDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffAdminDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffIdleDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${buyerIdleDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffOptionalMfaDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffMembersDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffHubsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${recordRetentionDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${buyerSignInLockDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffActivityDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${watchLaunchDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${staffSetupDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${overviewDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${storageDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${liveMonitorDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${watchResultsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${savedSearchDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${watchEndingDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${lotSetupDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${unsoldRelistDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${lotsAdminDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${batchesDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${invoicesDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${unlockDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${supportTicketsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${reportsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${reportExportsDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${reportSchedulesDatabaseName}"`);
  await pool.query(`CREATE DATABASE "${systemHealthDatabaseName}"`);
} finally {
  await pool.end();
}
adminUrl.pathname = `/${databaseName}`;
const authUrl = new URL(adminUrl);
authUrl.pathname = `/${authDatabaseName}`;
const ledgerUrl = new URL(adminUrl);
ledgerUrl.pathname = `/${ledgerDatabaseName}`;
const searchUrl = new URL(adminUrl);
searchUrl.pathname = `/${searchDatabaseName}`;
const bidUrl = new URL(adminUrl);
bidUrl.pathname = `/${bidDatabaseName}`;
const buyerUrl = new URL(adminUrl);
buyerUrl.pathname = `/${buyerDatabaseName}`;
const topDealsUrl = new URL(adminUrl);
const purchaseUrl = new URL(adminUrl);
const controlsUrl = new URL(adminUrl);
const feesUrl = new URL(adminUrl);
const prebidUrl = new URL(adminUrl);
const cancellationUrl = new URL(adminUrl);
cancellationUrl.pathname = `/${cancellationDatabaseName}`;
prebidUrl.pathname = `/${prebidDatabaseName}`;
feesUrl.pathname = `/${feesDatabaseName}`;
controlsUrl.pathname = `/${controlsDatabaseName}`;
const withdrawalsUrl = new URL(adminUrl);
const riskUrl = new URL(adminUrl);
const riskBuyNowUrl = new URL(adminUrl);
const reconciliationUrl = new URL(adminUrl);
const buyersAdminUrl = new URL(adminUrl);
const buyerDetailUrl = new URL(adminUrl);
const emailGroupsUrl = new URL(adminUrl);
const expensesUrl = new URL(adminUrl);
const financeOverviewUrl = new URL(adminUrl);
const walletLedgerUrl = new URL(adminUrl);
const staffAdminUrl = new URL(adminUrl);
const staffIdleUrl = new URL(adminUrl);
const buyerIdleUrl = new URL(adminUrl);
const staffOptionalMfaUrl = new URL(adminUrl);
const staffMembersUrl = new URL(adminUrl);
const staffHubsUrl = new URL(adminUrl);
const recordRetentionUrl = new URL(adminUrl);
const buyerSignInLockUrl = new URL(adminUrl);
const staffActivityUrl = new URL(adminUrl);
const watchLaunchUrl = new URL(adminUrl);
const staffSetupUrl = new URL(adminUrl);
const overviewUrl = new URL(adminUrl);
overviewUrl.pathname = `/${overviewDatabaseName}`;
// Files that run in parallel each get their own database so their fixtures
// cannot collide (counts, fee policies, notification batches).
// cannot collide (counts, fee policies, notification invoices).
const storageUrl = new URL(adminUrl);
storageUrl.pathname = `/${storageDatabaseName}`;
const liveMonitorUrl = new URL(adminUrl);
liveMonitorUrl.pathname = `/${liveMonitorDatabaseName}`;
const watchResultsUrl = new URL(adminUrl);
watchResultsUrl.pathname = `/${watchResultsDatabaseName}`;
const savedSearchUrl = new URL(adminUrl);
savedSearchUrl.pathname = `/${savedSearchDatabaseName}`;
const watchEndingUrl = new URL(adminUrl);
watchEndingUrl.pathname = `/${watchEndingDatabaseName}`;
const lotSetupUrl = new URL(adminUrl);
lotSetupUrl.pathname = `/${lotSetupDatabaseName}`;
const unsoldRelistUrl = new URL(adminUrl);
unsoldRelistUrl.pathname = `/${unsoldRelistDatabaseName}`;
const lotsAdminUrl = new URL(adminUrl);
const batchesUrl = new URL(adminUrl);
const invoicesUrl = new URL(adminUrl);
const unlockUrl = new URL(adminUrl);
// Support tickets route waiting chats to online agents, so they must not
// share a database with the older support suite.
const supportTicketsUrl = new URL(adminUrl);
const reportsUrl = new URL(adminUrl);
const reportExportsUrl = new URL(adminUrl);
const reportSchedulesUrl = new URL(adminUrl);
const systemHealthUrl = new URL(adminUrl);
lotsAdminUrl.pathname = `/${lotsAdminDatabaseName}`;
batchesUrl.pathname = `/${batchesDatabaseName}`;
invoicesUrl.pathname = `/${invoicesDatabaseName}`;
unlockUrl.pathname = `/${unlockDatabaseName}`;
supportTicketsUrl.pathname = `/${supportTicketsDatabaseName}`;
reportsUrl.pathname = `/${reportsDatabaseName}`;
reportExportsUrl.pathname = `/${reportExportsDatabaseName}`;
reportSchedulesUrl.pathname = `/${reportSchedulesDatabaseName}`;
systemHealthUrl.pathname = `/${systemHealthDatabaseName}`;
staffSetupUrl.pathname = `/${staffSetupDatabaseName}`;
watchLaunchUrl.pathname = `/${watchLaunchDatabaseName}`;
staffActivityUrl.pathname = `/${staffActivityDatabaseName}`;
staffOptionalMfaUrl.pathname = `/${staffOptionalMfaDatabaseName}`;
staffMembersUrl.pathname = `/${staffMembersDatabaseName}`;
staffHubsUrl.pathname = `/${staffHubsDatabaseName}`;
recordRetentionUrl.pathname = `/${recordRetentionDatabaseName}`;
buyerSignInLockUrl.pathname = `/${buyerSignInLockDatabaseName}`;
staffAdminUrl.pathname = `/${staffAdminDatabaseName}`;
staffIdleUrl.pathname = `/${staffIdleDatabaseName}`;
buyerIdleUrl.pathname = `/${buyerIdleDatabaseName}`;
withdrawalsUrl.pathname = `/${withdrawalsDatabaseName}`;
riskUrl.pathname = `/${riskDatabaseName}`;
riskBuyNowUrl.pathname = `/${riskBuyNowDatabaseName}`;
reconciliationUrl.pathname = `/${reconciliationDatabaseName}`;
buyersAdminUrl.pathname = `/${buyersAdminDatabaseName}`;
buyerDetailUrl.pathname = `/${buyerDetailDatabaseName}`;
emailGroupsUrl.pathname = `/${emailGroupsDatabaseName}`;
expensesUrl.pathname = `/${expensesDatabaseName}`;
financeOverviewUrl.pathname = `/${financeOverviewDatabaseName}`;
walletLedgerUrl.pathname = `/${walletLedgerDatabaseName}`;
purchaseUrl.pathname = `/${purchaseDatabaseName}`;
topDealsUrl.pathname = `/${topDealsDatabaseName}`;
const env = {
  ...process.env,
  DATABASE_URL: adminUrl.href,
  TEST_DATABASE_URL: adminUrl.href,
  AUTH_TEST_DATABASE_URL: authUrl.href,
  LEDGER_TEST_DATABASE_URL: ledgerUrl.href,
  SEARCH_TEST_DATABASE_URL: searchUrl.href,
  BID_TEST_DATABASE_URL: bidUrl.href,
  BUYER_TEST_DATABASE_URL: buyerUrl.href,
  TOP_DEALS_TEST_DATABASE_URL: topDealsUrl.href,
  PURCHASE_TEST_DATABASE_URL: purchaseUrl.href,
  WALLET_CONTROLS_TEST_DATABASE_URL: controlsUrl.href,
  AUCTION_FEES_TEST_DATABASE_URL: feesUrl.href,
  PREBID_TEST_DATABASE_URL: prebidUrl.href,
  CANCELLATION_TEST_DATABASE_URL: cancellationUrl.href,
  WITHDRAWALS_TEST_DATABASE_URL: withdrawalsUrl.href,
  RISK_TEST_DATABASE_URL: riskUrl.href,
  RISK_BUY_NOW_TEST_DATABASE_URL: riskBuyNowUrl.href,
  RECONCILIATION_TEST_DATABASE_URL: reconciliationUrl.href,
  BUYERS_ADMIN_TEST_DATABASE_URL: buyersAdminUrl.href,
  BUYER_DETAIL_TEST_DATABASE_URL: buyerDetailUrl.href,
  EMAIL_GROUPS_TEST_DATABASE_URL: emailGroupsUrl.href,
  EXPENSES_TEST_DATABASE_URL: expensesUrl.href,
  FINANCE_OVERVIEW_TEST_DATABASE_URL: financeOverviewUrl.href,
  WALLET_LEDGER_TEST_DATABASE_URL: walletLedgerUrl.href,
  STAFF_ADMIN_TEST_DATABASE_URL: staffAdminUrl.href,
  STAFF_IDLE_TEST_DATABASE_URL: staffIdleUrl.href,
  BUYER_IDLE_TEST_DATABASE_URL: buyerIdleUrl.href,
  STAFF_OPTIONAL_MFA_TEST_DATABASE_URL: staffOptionalMfaUrl.href,
  STAFF_MEMBERS_TEST_DATABASE_URL: staffMembersUrl.href,
  STAFF_HUBS_TEST_DATABASE_URL: staffHubsUrl.href,
  RECORD_RETENTION_TEST_DATABASE_URL: recordRetentionUrl.href,
  BUYER_SIGN_IN_LOCK_TEST_DATABASE_URL: buyerSignInLockUrl.href,
  STAFF_ACTIVITY_TEST_DATABASE_URL: staffActivityUrl.href,
  WATCH_LAUNCH_TEST_DATABASE_URL: watchLaunchUrl.href,
  STAFF_SETUP_TEST_DATABASE_URL: staffSetupUrl.href,
  OVERVIEW_TEST_DATABASE_URL: overviewUrl.href,
  STORAGE_TEST_DATABASE_URL: storageUrl.href,
  LIVE_MONITOR_TEST_DATABASE_URL: liveMonitorUrl.href,
  WATCH_RESULTS_TEST_DATABASE_URL: watchResultsUrl.href,
  SAVED_SEARCH_TEST_DATABASE_URL: savedSearchUrl.href,
  WATCH_ENDING_TEST_DATABASE_URL: watchEndingUrl.href,
  LOT_SETUP_TEST_DATABASE_URL: lotSetupUrl.href,
  UNSOLD_RELIST_TEST_DATABASE_URL: unsoldRelistUrl.href,
  LOTS_ADMIN_TEST_DATABASE_URL: lotsAdminUrl.href,
  BATCHES_TEST_DATABASE_URL: batchesUrl.href,
  INVOICES_TEST_DATABASE_URL: invoicesUrl.href,
  UNLOCK_TEST_DATABASE_URL: unlockUrl.href,
  SUPPORT_TICKETS_TEST_DATABASE_URL: supportTicketsUrl.href,
  REPORTS_TEST_DATABASE_URL: reportsUrl.href,
  REPORT_EXPORTS_TEST_DATABASE_URL: reportExportsUrl.href,
  REPORT_SCHEDULES_TEST_DATABASE_URL: reportSchedulesUrl.href,
  SYSTEM_HEALTH_TEST_DATABASE_URL: systemHealthUrl.href,
  SEARCH_SYNC_TOKEN: randomBytes(32).toString('hex'),
  NODE_ENV: 'test',
  AUTH_MODE: 'local',
  SMTP_PASSWORD: '',
  RESEND_API_KEY: '',
  // Tests configure payment providers explicitly; never inherit a local key.
  PAYSTACK_SECRET_KEY: '',
  // Admin WhatsApp alerts stay off unless a test configures them.
  ADMIN_WHATSAPP_PHONE: '',
  CALLMEBOT_API_KEY: '',
  BIDS_ENABLED: 'false',
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PII_HASH_KEY: randomBytes(32).toString('base64'),
};
function run(args, commandEnv = env) {
  const result = spawnSync(process.execPath, args, {
    cwd: fileURLToPath(root),
    env: commandEnv,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}
// Test databases are isolated and deliberately retained; never reset user data.
console.log(`Using new isolated test database ${databaseName}.`);
let status = run(['scripts/database.mjs', 'generate']);
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: staffSetupUrl.href,
  });
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: watchLaunchUrl.href,
  });
if (status === 0) status = run(['scripts/database.mjs', 'migrate']);
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: authUrl.href,
  });
if (status === 0) {
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: ledgerUrl.href,
  });
}
if (status === 0) {
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: searchUrl.href,
  });
}
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: bidUrl.href,
  });
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: buyerUrl.href,
  });
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: topDealsUrl.href,
  });
if (status === 0)
  status = run(['scripts/database.mjs', 'migrate'], {
    ...env,
    DATABASE_URL: purchaseUrl.href,
  });
for (const url of [
  overviewUrl,
  storageUrl,
  liveMonitorUrl,
  watchResultsUrl,
  savedSearchUrl,
  watchEndingUrl,
  lotSetupUrl,
  unsoldRelistUrl,
  lotsAdminUrl,
  batchesUrl,
  invoicesUrl,
  unlockUrl,
  supportTicketsUrl,
  reportsUrl,
  reportExportsUrl,
  reportSchedulesUrl,
  systemHealthUrl,
  staffAdminUrl,
  staffIdleUrl,
  buyerIdleUrl,
  staffOptionalMfaUrl,
  staffMembersUrl,
  staffHubsUrl,
  recordRetentionUrl,
  buyerSignInLockUrl,
  staffActivityUrl,
  controlsUrl,
  withdrawalsUrl,
  riskUrl,
  riskBuyNowUrl,
  reconciliationUrl,
  buyersAdminUrl,
  buyerDetailUrl,
  emailGroupsUrl,
  expensesUrl,
  financeOverviewUrl,
  walletLedgerUrl,
  feesUrl,
  prebidUrl,
  cancellationUrl,
])
  if (status === 0)
    status = run(['scripts/database.mjs', 'migrate'], {
      ...env,
      DATABASE_URL: url.href,
    });
if (status === 0) {
  const require = createRequire(new URL('package.json', root));
  status = run([require.resolve('vitest/vitest.mjs'), 'run']);
  if (status === 0)
    status = run([
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      'vitest.bids.config.ts',
    ]);
  if (status === 0)
    status = run([
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      'vitest.realtime.config.ts',
    ]);
  if (status === 0)
    status = run([
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      'vitest.search.config.ts',
    ]);
  if (status === 0)
    status = run([
      require.resolve('vitest/vitest.mjs'),
      'run',
      '--config',
      'vitest.catalogue.config.ts',
    ]);
}
process.exitCode = status;
