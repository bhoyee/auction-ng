import { serviceAuthorization } from '@auction-ng/shared';
import { startWithdrawalWorker } from './withdrawal-worker';
import { startSupportWorker } from './support-worker';
import { Queue, Worker } from 'bullmq';
import { startSearchWorker } from './search-worker';
import { startBidWorker } from './bid-worker';
import { startBidPersistenceWorker } from './bid-persistence-worker';
import { startClosingWorker } from './closing-worker';
import { startPickupStorageWorker } from './pickup-storage-worker';
import { startBatchWorker } from './batch-worker';
import { startOverviewWorker } from './overview-worker';
import { startRiskWorker } from './risk-worker';
import { startEmailWorker } from './email-worker';
import { startBuyerStatsWorker } from './buyer-stats-worker';
import { startDiskCheckWorker } from './disk-check-worker';
import { startLedgerWorker } from './ledger-worker';
import { startEmailGroupWorker } from './email-group-worker';
import { startReportExportWorker } from './report-export-worker';
import { startReportScheduleWorker } from './report-schedule-worker';
import { startLiveMonitorWorker } from './live-monitor-worker';
import {
  flushErrorReports,
  reportError,
  startErrorReporting,
} from './error-reporting';
import { waitForApi } from './api-ready';
import { heartbeatTarget, startHeartbeatWorker } from './heartbeat-worker';

async function main() {
  startErrorReporting('worker');
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
  const connection = {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    db: Number(url.pathname.slice(1) || 0),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
  const queue = new Queue('auction-ng-skeleton', { connection });
  queue.on('error', () =>
    console.error('Worker queue unavailable. Check Redis.'),
  );
  const token = process.env.RECONCILIATION_TOKEN;
  if (
    process.env.BIDS_ENABLED === 'true' &&
    (!process.env.BID_MAINTENANCE_TOKEN ||
      process.env.BID_MAINTENANCE_TOKEN.length < 32)
  )
    throw new Error('Bid maintenance requires a configured private token.');
  if (token && token.length < 32)
    throw new Error('Reconciliation token must have at least 32 characters.');
  if (
    !(await waitForApi(process.env.INTERNAL_API_URL ?? 'http://localhost:4000'))
  )
    console.warn('The API is not answering yet. Jobs start and will retry.');
  if (token)
    await queue.upsertJobScheduler(
      'nightly-paystack-reconciliation',
      { pattern: '0 1 * * *', tz: 'Africa/Lagos' },
      {
        name: 'reconcile-payments',
        data: {},
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 60000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );
  // Monday's reconciliation summary for finance and admins (2026-12-05).
  if (token)
    await queue.upsertJobScheduler(
      'weekly-reconciliation-summary',
      { pattern: '0 8 * * 1', tz: 'Africa/Lagos' },
      {
        name: 'reconcile-weekly',
        data: {},
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60000 },
          removeOnComplete: 20,
          removeOnFail: 20,
        },
      },
    );
  const worker = new Worker(
    'auction-ng-skeleton',
    async (job) => {
      if (
        !['reconcile-payments', 'reconcile-weekly'].includes(job.name) ||
        !token
      )
        throw new Error('Unknown or unconfigured job.');
      const baseUrl = new URL(
        process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      );
      if (
        !['localhost', '127.0.0.1', 'api'].includes(baseUrl.hostname) ||
        baseUrl.protocol !== 'http:'
      )
        throw new Error('Use the internal API address.');
      if (job.name === 'reconcile-weekly') {
        const weekly = await fetch(
          new URL('/payments/reconcile/weekly', baseUrl),
          {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: await serviceAuthorization(
                token,
                '/payments/reconcile/weekly',
              ),
            },
            signal: AbortSignal.timeout(60000),
          },
        );
        if (!weekly.ok)
          throw new Error('Weekly reconciliation summary failed.');
        return { weekly: true };
      }
      const response = await fetch(new URL('/payments/reconcile', baseUrl), {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: await serviceAuthorization(
            token,
            '/payments/reconcile',
          ),
        },
        // Every reference is verified with Paystack; a busy week takes a while.
        signal: AbortSignal.timeout(900000),
      });
      if (!response.ok) throw new Error('Reconciliation failed.');
      const report = (await response.json()) as { mismatchCount?: unknown };
      if (
        typeof report.mismatchCount !== 'number' ||
        report.mismatchCount < 0 ||
        !Number.isSafeInteger(report.mismatchCount)
      )
        throw new Error('Invalid reconciliation report.');
      if (report.mismatchCount > 0)
        console.warn(
          'Paystack reconciliation found payments that don’t match. Review them in Finance › Reconciliation.',
        );
      return { mismatchCount: report.mismatchCount };
    },
    {
      connection: {
        host: url.hostname,
        port: Number(url.port || 6379),
        username: decodeURIComponent(url.username) || undefined,
        password: decodeURIComponent(url.password) || undefined,
        db: Number(url.pathname.slice(1) || 0),
        ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
      },
    },
  );
  worker.on('error', () =>
    console.error('Worker connection unavailable. Check Redis.'),
  );
  await worker.waitUntilReady();
  let searchWorker: Awaited<ReturnType<typeof startSearchWorker>> | undefined;
  let supportWorker: Awaited<ReturnType<typeof startSupportWorker>> | undefined;
  let bidWorker: Awaited<ReturnType<typeof startBidWorker>> | undefined;
  let persistenceWorker:
    Awaited<ReturnType<typeof startBidPersistenceWorker>> | undefined;
  let closingWorker: Awaited<ReturnType<typeof startClosingWorker>> | undefined;
  let pickupStorageWorker:
    Awaited<ReturnType<typeof startPickupStorageWorker>> | undefined;
  let withdrawalWorker:
    Awaited<ReturnType<typeof startWithdrawalWorker>> | undefined;
  let batchWorker: Awaited<ReturnType<typeof startBatchWorker>> | undefined;
  let overviewWorker:
    Awaited<ReturnType<typeof startOverviewWorker>> | undefined;
  let riskWorker: Awaited<ReturnType<typeof startRiskWorker>> | undefined;
  let emailWorker: Awaited<ReturnType<typeof startEmailWorker>> | undefined;
  let buyerStatsWorker:
    Awaited<ReturnType<typeof startBuyerStatsWorker>> | undefined;
  let diskCheckWorker:
    Awaited<ReturnType<typeof startDiskCheckWorker>> | undefined;
  let ledgerWorker: Awaited<ReturnType<typeof startLedgerWorker>> | undefined;
  let emailGroupWorker:
    Awaited<ReturnType<typeof startEmailGroupWorker>> | undefined;
  let reportExportWorker:
    Awaited<ReturnType<typeof startReportExportWorker>> | undefined;
  let reportScheduleWorker:
    Awaited<ReturnType<typeof startReportScheduleWorker>> | undefined;
  let liveMonitorWorker:
    Awaited<ReturnType<typeof startLiveMonitorWorker>> | undefined;
  let heartbeatWorker:
    Awaited<ReturnType<typeof startHeartbeatWorker>> | undefined;
  // A bad monitor URL must never stop auction closing, so it only disables the heartbeat.
  let heartbeatUrl: URL | undefined;
  try {
    heartbeatUrl = heartbeatTarget(process.env.WORKER_HEARTBEAT_URL);
  } catch (error) {
    console.warn(
      error instanceof Error ? error.message : 'Heartbeat disabled.',
    );
  }
  try {
    if (
      process.env.BID_MAINTENANCE_TOKEN &&
      process.env.BIDS_ENABLED === 'true'
    )
      liveMonitorWorker = await startLiveMonitorWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      batchWorker = await startBatchWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      overviewWorker = await startOverviewWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      riskWorker = await startRiskWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      emailWorker = await startEmailWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      buyerStatsWorker = await startBuyerStatsWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      ledgerWorker = await startLedgerWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      emailGroupWorker = await startEmailGroupWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      reportExportWorker = await startReportExportWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      reportScheduleWorker = await startReportScheduleWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    if (process.env.BID_MAINTENANCE_TOKEN)
      pickupStorageWorker = await startPickupStorageWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    supportWorker = process.env.SUPPORT_DELIVERY_TOKEN
      ? await startSupportWorker(connection, {
          token: process.env.SUPPORT_DELIVERY_TOKEN,
          apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
        })
      : undefined;
    if (
      process.env.WITHDRAWALS_ENABLED === 'true' &&
      process.env.BID_MAINTENANCE_TOKEN
    )
      withdrawalWorker = await startWithdrawalWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    searchWorker = process.env.SEARCH_SYNC_TOKEN
      ? await startSearchWorker(connection, {
          token: process.env.SEARCH_SYNC_TOKEN,
          apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
        })
      : undefined;
    bidWorker =
      process.env.BIDS_ENABLED === 'true' && process.env.BID_MAINTENANCE_TOKEN
        ? await startBidWorker(connection, {
            token: process.env.BID_MAINTENANCE_TOKEN,
            apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
          })
        : undefined;
    persistenceWorker =
      process.env.BIDS_ENABLED === 'true' && process.env.BID_MAINTENANCE_TOKEN
        ? await startBidPersistenceWorker(connection, {
            namespace: process.env.BID_NAMESPACE || undefined,
            token: process.env.BID_MAINTENANCE_TOKEN,
            apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
          })
        : undefined;
    if (
      process.env.BIDS_ENABLED === 'true' &&
      process.env.BID_MAINTENANCE_TOKEN
    )
      closingWorker = await startClosingWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
    // Last, so a slow Redis here never delays saving bids or closing lots.
    // Always runs: System health reads its Redis time; the outside ping
    // is sent only when WORKER_HEARTBEAT_URL is set.
    heartbeatWorker = await startHeartbeatWorker(connection, {
      url: heartbeatUrl,
    }).catch(() => {
      console.warn('Heartbeat could not start; other jobs continue.');
      return undefined;
    });
    if (process.env.BID_MAINTENANCE_TOKEN)
      diskCheckWorker = await startDiskCheckWorker(connection, {
        token: process.env.BID_MAINTENANCE_TOKEN,
        apiUrl: process.env.INTERNAL_API_URL ?? 'http://localhost:4000',
      });
  } catch (error) {
    await liveMonitorWorker?.close();
    await batchWorker?.close();
    await overviewWorker?.close();
    await riskWorker?.close();
    await emailWorker?.close();
    await buyerStatsWorker?.close();
    await heartbeatWorker?.close();
    await diskCheckWorker?.close();
    await ledgerWorker?.close();
    await emailGroupWorker?.close();
    await reportExportWorker?.close();
    await reportScheduleWorker?.close();
    await pickupStorageWorker?.close();
    await supportWorker?.close();
    await withdrawalWorker?.close();
    await closingWorker?.close();
    await persistenceWorker?.close();
    await bidWorker?.close();
    await searchWorker?.close();
    await worker.close();
    await queue.close();
    throw error;
  }
  console.log(
    searchWorker
      ? 'Search synchronization is scheduled.'
      : 'Search synchronization requires configuration.',
  );
  console.log(
    token
      ? 'Worker ready. Nightly Paystack reconciliation is scheduled.'
      : 'Worker ready. Paystack reconciliation requires configuration.',
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void Promise.all([
        liveMonitorWorker?.close(),
        batchWorker?.close(),
        overviewWorker?.close(),
        riskWorker?.close(),
        emailWorker?.close(),
        buyerStatsWorker?.close(),
        heartbeatWorker?.close(),
        diskCheckWorker?.close(),
        ledgerWorker?.close(),
        emailGroupWorker?.close(),
        reportExportWorker?.close(),
        reportScheduleWorker?.close(),
        pickupStorageWorker?.close(),
        supportWorker?.close(),
        worker.close(),
        queue.close(),
        searchWorker?.close(),
        bidWorker?.close(),
        persistenceWorker?.close(),
        closingWorker?.close(),
        withdrawalWorker?.close(),
      ]);
    });
  }
}

main().catch(async (error: unknown) => {
  console.error('Worker startup failed. Check Redis configuration.');
  reportError(error, { job: 'startup' });
  await flushErrorReports();
  process.exitCode = 1;
});
