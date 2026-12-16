import { serviceAuthorization } from '@auction-ng/shared';
import * as s from '@auction-ng/shared';
// Called only by the existing private worker; credentials never enter browser code.
export async function refreshOverviewAggregates(
  baseUrl: string,
  token: string,
  history: boolean,
) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private analytics maintenance origin/token.');
  const body = JSON.stringify(s.overviewRefreshSchema.parse({ history }));
  const response = await fetch(new URL('/internal/analytics/refresh', origin), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: await serviceAuthorization(
        token,
        '/internal/analytics/refresh',
        body,
      ),
      'Content-Type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw Error('Analytics refresh will retry.');
  return s.overviewRefreshReportSchema.parse(await response.json());
}

export async function refreshLiveMonitor(baseUrl: string, token: string) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private live maintenance origin/token.');
  const response = await fetch(
    new URL('/internal/analytics/live-refresh', origin),
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: await serviceAuthorization(
          token,
          '/internal/analytics/live-refresh',
          '{}',
        ),
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) throw Error('Live projection refresh will retry.');
  const result = (await response.json()) as unknown;
  if (
    !result ||
    typeof result !== 'object' ||
    !('status' in result) ||
    !['completed', 'busy'].includes(String(result.status))
  )
    throw Error('Live projection response unavailable.');
  return result;
}

/** Called only by the private worker; never from a browser. */
export async function recalculateBatches(baseUrl: string, token: string) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private batch maintenance origin/token.');
  const response = await fetch(
    new URL('/internal/batches/recalculate', origin),
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: await serviceAuthorization(
          token,
          '/internal/batches/recalculate',
          '{}',
        ),
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) throw Error('Batch recalculation will retry.');
  return s.batchRecalcSchema.parse(await response.json());
}

/** Nightly, by the private worker only. */
export async function purgeDeletedBatches(baseUrl: string, token: string) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private batch maintenance origin/token.');
  const response = await fetch(
    new URL('/internal/batches/cleanup-deleted', origin),
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: await serviceAuthorization(
          token,
          '/internal/batches/cleanup-deleted',
          '{}',
        ),
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) throw Error('Batch cleanup will retry.');
  return s.batchCleanupSchema.parse(await response.json());
}

/**
 * Nightly, by the private worker only: removes deleted items past the
 * admin-set 30 or 60 days (owner 2026-12-12).
 */
export async function purgeExpiredRecords(baseUrl: string, token: string) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private record maintenance origin/token.');
  const response = await fetch(
    new URL('/internal/records/purge-expired', origin),
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: await serviceAuthorization(
          token,
          '/internal/records/purge-expired',
          '{}',
        ),
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(600_000),
    },
  );
  if (!response.ok) throw Error('Deleted-item clean-up will retry.');
  return s.recordPurgeResultSchema.parse(await response.json());
}

/** Nightly, by the private worker only. */
export async function checkInvoices(baseUrl: string, token: string) {
  const origin = new URL(baseUrl);
  if (
    origin.protocol !== 'http:' ||
    !['api', 'localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    token.length < 32
  )
    throw Error('Use a private invoice maintenance origin/token.');
  const response = await fetch(new URL('/internal/invoices/check', origin), {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: await serviceAuthorization(
        token,
        '/internal/invoices/check',
        '{}',
      ),
      'Content-Type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw Error('Invoice check will retry.');
  return s.invoiceCheckSchema.parse(await response.json());
}
