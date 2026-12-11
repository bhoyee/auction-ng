import {
  reportDrillSchema,
  reportResponseSchema,
  reportsOverviewSchema,
  type ReportId,
  type ReportQueryInput,
} from '@auction-ng/shared/reports';
import {
  datasetCatalogueSchema,
  datasetPreviewSchema,
  exportJobListSchema,
  exportJobSchema,
  exportLinkSchema,
  type CustomExportSpec,
  type ExportRequest,
} from '@auction-ng/shared/report-exports';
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
  const send = async (path: string, body?: unknown) => {
    const response = await fetch(new URL(path, baseUrl), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  };
  return {
    /** Queue a report file or custom export (Reports part 3). */
    createExport: async (body: ExportRequest) =>
      exportJobSchema.parse(await send('/admin/report-exports', body)),
    exports: async () =>
      exportJobListSchema.parse(await read('/admin/report-exports')),
    exportJob: async (id: string) =>
      exportJobSchema.parse(
        await read(`/admin/report-exports/${encodeURIComponent(id)}`),
      ),
    /** A five-minute download address on the API, for the browser. */
    exportLink: async (id: string) => {
      const link = exportLinkSchema.parse(
        await send(`/admin/report-exports/${encodeURIComponent(id)}/link`),
      );
      return { ...link, url: new URL(link.url, baseUrl).toString() };
    },
    datasets: async () =>
      datasetCatalogueSchema.parse(
        await read('/admin/report-exports/datasets'),
      ),
    previewDataset: async (spec: CustomExportSpec) =>
      datasetPreviewSchema.parse(
        await send('/admin/report-exports/preview', spec),
      ),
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
