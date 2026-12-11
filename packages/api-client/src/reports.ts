import {
  reportDrillSchema,
  reportResponseSchema,
  reportsOverviewSchema,
  type ReportId,
  type ReportQueryInput,
} from '@auction-ng/shared/reports';
import { apiErrorFromResponse } from './auth';

// Insights › Reports (2026-12-10). Read-only.
export function createReportsClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  const read = async (path: string, query?: ReportQueryInput) => {
    const url = new URL(path, baseUrl);
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined && value !== null && value !== '')
        url.searchParams.set(key, String(value));
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
      },
      signal: AbortSignal.timeout(60_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  };
  return {
    overview: async () =>
      reportsOverviewSchema.parse(await read('/admin/reports')),
    sales: async (query: ReportQueryInput) =>
      reportResponseSchema.parse(await read('/admin/reports/sales', query)),
    report: async (report: ReportId, query: ReportQueryInput) =>
      reportResponseSchema.parse(await read(`/admin/reports/${report}`, query)),
    salesDrill: async (
      kind: 'category' | 'location',
      id: string,
      query: ReportQueryInput,
    ) =>
      reportDrillSchema.parse(
        await read(
          `/admin/reports/sales/${kind}/${encodeURIComponent(id)}`,
          query,
        ),
      ),
  };
}
