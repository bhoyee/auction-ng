import {
  financeApprovalsSchema,
  financeOverviewSchema,
  financePnlExportSchema,
  type FinanceOverviewQuery,
} from '@auction-ng/shared/finance-overview';
import { apiErrorFromResponse } from './auth';

// Finance overview (Finance part 3, 2026-12-03).
export function createFinanceClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  return {
    overview: async (query: FinanceOverviewQuery) => {
      const url = new URL('/admin/finance/overview', baseUrl);
      url.searchParams.set('from', query.from);
      url.searchParams.set('to', query.to);
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          'X-Device-Id': credentials.deviceId,
        },
        signal: AbortSignal.timeout(60_000),
        cache: 'no-store',
      });
      if (!response.ok) throw await apiErrorFromResponse(response);
      return financeOverviewSchema.parse(await response.json());
    },
    pnlExport: async (query: FinanceOverviewQuery) => {
      const url = new URL('/admin/finance/overview/pnl-export', baseUrl);
      url.searchParams.set('from', query.from);
      url.searchParams.set('to', query.to);
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          'X-Device-Id': credentials.deviceId,
        },
        signal: AbortSignal.timeout(60_000),
        cache: 'no-store',
      });
      if (!response.ok) throw await apiErrorFromResponse(response);
      return financePnlExportSchema.parse(await response.json());
    },
    approvals: async () => {
      const response = await fetch(
        new URL('/admin/finance/approvals', baseUrl),
        {
          headers: {
            Authorization: `Bearer ${credentials.accessToken}`,
            'X-Device-Id': credentials.deviceId,
          },
          signal: AbortSignal.timeout(30_000),
          cache: 'no-store',
        },
      );
      if (!response.ok) throw await apiErrorFromResponse(response);
      return financeApprovalsSchema.parse(await response.json());
    },
  };
}
