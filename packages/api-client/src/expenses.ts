import * as s from '@auction-ng/shared/expenses';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;
type Keyed<T> = T & { idempotencyKey: string };

// Expenses (Finance part 2, 2026-12-02).
export function createExpensesClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function send(path: string, query: Query = {}, body?: unknown) {
    const url = new URL('/admin/expenses' + path, baseUrl);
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
      signal: AbortSignal.timeout(60_000),
      cache: 'no-store',
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response;
  }
  const json = async (path: string, query?: Query, body?: unknown) =>
    (await send(path, query, body)).json() as Promise<unknown>;
  const change = async (path: string, body: object) =>
    s.expenseResultSchema.parse(await json(path, {}, body));
  const id = (value: string) => '/' + encodeURIComponent(value);
  return {
    list: async (query: Query) =>
      s.expensePageSchema.parse(await json('', query)),
    get: async (expenseId: string) =>
      s.expenseDetailSchema.parse(await json(id(expenseId))),
    receipt: async (expenseId: string) =>
      (await send(id(expenseId) + '/receipt')).blob(),
    options: async () => s.expenseOptionsSchema.parse(await json('/options')),
    budgets: async (month?: string) =>
      s.expenseBudgetSummarySchema.parse(await json('/budgets', { month })),
    settings: async () =>
      s.expenseSettingsSchema.parse(await json('/settings')),
    record: (body: s.ExpenseRecordInput) => change('', body),
    decide: (body: Keyed<{ id: string; approve: boolean; note: string }>) =>
      change('/decide', body),
    void: (body: Keyed<{ id: string; reason: string }>) =>
      change('/void', body),
    setBudgets: (
      body: Keyed<{
        month: string;
        budgets: { categoryId: string; amountKobo: number | null }[];
      }>,
    ) => change('/budgets', body),
    copyBudgets: (body: Keyed<{ month: string }>) =>
      change('/budgets/copy', body),
    saveCategory: (
      body: Keyed<{
        id?: string;
        revision?: number;
        name: string;
        active: boolean;
      }>,
    ) => change('/categories', body),
    saveSettings: (
      body: Keyed<{
        approvalOverKobo: number;
        receiptOverKobo: number;
        revision: number;
        reason: string;
      }>,
    ) => change('/settings', body),
  };
}
export type ExpensesClient = ReturnType<typeof createExpensesClient>;
