import {
  ledgerPageSchema,
  type LedgerQuery,
} from '@auction-ng/shared/ledger-explorer';
import { apiErrorFromResponse } from './auth';

// Ledger explorer (Finance part 4b, 2026-12-03). Read-only.
export function createLedgerExplorerClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  return {
    list: async (query: LedgerQuery = {}) => {
      const url = new URL('/admin/finance/ledger', baseUrl);
      for (const [k, v] of Object.entries(query))
        if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          'X-Device-Id': credentials.deviceId,
        },
        signal: AbortSignal.timeout(30_000),
        cache: 'no-store',
      });
      if (!response.ok) throw await apiErrorFromResponse(response);
      return ledgerPageSchema.parse(await response.json());
    },
  };
}
