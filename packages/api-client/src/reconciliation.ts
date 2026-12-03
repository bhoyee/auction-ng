import * as s from '@auction-ng/shared/reconciliation';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;

// Paystack reconciliation (Finance part 4, 2026-12-03).
export function createReconciliationClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function json(path: string, query: Query = {}, body?: unknown) {
    const url = new URL('/admin/finance/reconciliation' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        'X-Device-Id': credentials.deviceId,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A check reads every Paystack payment for the day.
      signal: AbortSignal.timeout(120_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  }
  const change = async (path: string, body: object) =>
    s.reconciliationResultSchema.parse(await json(path, {}, body));
  return {
    days: async (query: { cursor?: string; limit?: number } = {}) =>
      s.reconciliationDaysPageSchema.parse(await json('/days', query)),
    day: async (day: string, query: { cursor?: string } = {}) =>
      s.reconciliationDayDetailSchema.parse(
        await json('/days/' + encodeURIComponent(day), query),
      ),
    check: (body: s.ReconciliationCheckInput) => change('/check', body),
    explain: (body: s.ReconciliationExplainInput) => change('/explain', body),
    apply: (body: s.ReconciliationApplyInput) => change('/apply', body),
    close: (body: s.ReconciliationCloseInput) => change('/close', body),
    reopen: (body: s.ReconciliationReopenInput) => change('/reopen', body),
  };
}
