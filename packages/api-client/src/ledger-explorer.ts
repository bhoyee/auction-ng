import {
  ledgerEntrySchema,
  ledgerIntegritySchema,
  ledgerPageSchema,
  ledgerSummarySchema,
  walletFreezeResultSchema,
  walletPageSchema,
  type LedgerQuery,
  type WalletFreezeInput,
  type WalletEntriesQuery,
} from '@auction-ng/shared/ledger-explorer';
import { apiErrorFromResponse } from './auth';

// Finance › Wallets and ledger and one buyer's wallet (2026-12-03).
export function createLedgerExplorerClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const call = async <T>(
    path: string,
    schema: { parse(value: unknown): T },
    query: Record<string, unknown> = {},
    method: 'GET' | 'POST' = 'GET',
    body?: unknown,
  ): Promise<T> => {
    const url = new URL(path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))
        url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // The integrity checks read the whole ledger; give them time.
      signal: AbortSignal.timeout(method === 'POST' ? 600_000 : 30_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return schema.parse(await response.json());
  };
  return {
    summary: () => call('/admin/finance/ledger/summary', ledgerSummarySchema),
    list: (query: LedgerQuery = {}) =>
      call('/admin/finance/ledger', ledgerPageSchema, query),
    entry: (id: string) =>
      call(
        `/admin/finance/ledger/entries/${encodeURIComponent(id)}`,
        ledgerEntrySchema,
      ),
    runChecks: () =>
      call(
        '/admin/finance/ledger/integrity/run',
        ledgerIntegritySchema,
        {},
        'POST',
      ),
    wallet: (id: string) =>
      call(
        `/admin/finance/wallets/${encodeURIComponent(id)}`,
        walletPageSchema,
      ),
    walletEntries: (id: string, query: WalletEntriesQuery = {}) =>
      call(
        `/admin/finance/wallets/${encodeURIComponent(id)}/entries`,
        ledgerPageSchema,
        query,
      ),
    /** Stop new holds and wallet charges; idempotent on the request key. */
    freeze: (id: string, input: WalletFreezeInput) =>
      call(
        `/admin/finance/wallets/${encodeURIComponent(id)}/freeze`,
        walletFreezeResultSchema,
        {},
        'POST',
        input,
      ),
    unfreeze: (id: string, input: WalletFreezeInput) =>
      call(
        `/admin/finance/wallets/${encodeURIComponent(id)}/unfreeze`,
        walletFreezeResultSchema,
        {},
        'POST',
        input,
      ),
  };
}
