// Sales report history matching the owner's mockup (admin-reports-sales.png).
// Usage: pnpm --filter api db:seed:reports (DATABASE_URL must be local).
// Adds about 94,000 closed lots once; running it again does nothing.
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { seedReportHistory } from './report-history-seed';

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', 'postgres'].includes(url.hostname)
  )
    throw new Error('Report history is for local databases only.');
  const ledger = new LedgerService(url.href);
  try {
    const added = await seedReportHistory(ledger);
    await new OverviewMaintenance(ledger).refresh(true);
    console.log(
      added
        ? `Report history ready: ${added.toLocaleString('en-NG')} closed lots added.`
        : 'Report history was already there; figures refreshed.',
    );
  } finally {
    await ledger.close();
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Report history seed failed.',
  );
  process.exitCode = 1;
});
