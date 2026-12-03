import * as g from '@auction-ng/shared/email-groups';
import { apiErrorFromResponse } from './auth';

type Query = Record<string, string | number | undefined>;
const result = (value: unknown) => {
  const v = value as { id?: unknown; message?: unknown; revision?: unknown };
  return {
    id: String(v.id ?? ''),
    message: String(v.message ?? ''),
    revision: typeof v.revision === 'number' ? v.revision : undefined,
  };
};

// Email a group of buyers (2026-12-01).
export function createEmailGroupsClient(
  baseUrl: string,
  credentials: { accessToken: string; deviceId: string },
) {
  async function json(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    body?: unknown,
    query: Query = {},
  ): Promise<unknown> {
    const url = new URL('/admin/email-groups' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const response = await fetch(url, {
      method,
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
    return response.json();
  }
  return {
    count: async (filters: g.GroupFilters, kind: g.GroupKind) =>
      g.groupCountSchema.parse(await json('/count', 'POST', { filters, kind })),
    members: async (
      filters: g.GroupFilters,
      kind: g.GroupKind,
      cursor?: string,
    ) =>
      g.groupMembersPageSchema.parse(
        await json('/members', 'POST', {
          filters,
          kind,
          ...(cursor ? { cursor } : {}),
        }),
      ),
    lots: async (q?: string) =>
      g.groupLotOptionsSchema.parse(
        await json('/lots', 'GET', undefined, { q }),
      ),
    preview: async (input: g.GroupPreviewInput) =>
      g.groupPreviewSchema.parse(
        await json('/preview', 'POST', g.groupPreviewInputSchema.parse(input)),
      ),
    test: async (input: g.GroupPreviewInput) =>
      result(
        await json('/test', 'POST', g.groupPreviewInputSchema.parse(input)),
      ),
    settings: async () => g.groupSettingsSchema.parse(await json('/settings')),
    saveSettings: async (approvalOver: number, reason: string) =>
      result(
        await json(
          '/settings',
          'POST',
          g.groupSettingsSaveSchema.parse({ approvalOver, reason }),
        ),
      ),
    saved: async () => g.savedGroupListSchema.parse(await json('/saved')),
    saveGroup: async (input: g.SavedGroupSave) =>
      result(await json('/saved', 'POST', g.savedGroupSaveSchema.parse(input))),
    removeGroup: async (id: string) =>
      result(
        await json('/saved/' + encodeURIComponent(id) + '/remove', 'POST', {}),
      ),
    campaigns: async (cursor?: string, q?: string) =>
      g.groupCampaignPageSchema.parse(
        await json('/campaigns', 'GET', undefined, { cursor, q }),
      ),
    campaign: async (id: string) =>
      g.groupCampaignSchema.parse(
        await json('/campaigns/' + encodeURIComponent(id)),
      ),
    recipients: async (id: string, cursor?: string, q?: string) =>
      g.groupRecipientsPageSchema.parse(
        await json(
          '/campaigns/' + encodeURIComponent(id) + '/recipients',
          'GET',
          undefined,
          { cursor, q },
        ),
      ),
    saveDraft: async (input: g.GroupDraft) =>
      result(await json('/campaigns', 'POST', g.groupDraftSchema.parse(input))),
    submit: async (input: g.GroupSubmit) =>
      result(
        await json(
          '/campaigns/submit',
          'POST',
          g.groupSubmitSchema.parse(input),
        ),
      ),
    decide: async (input: g.GroupDecision) =>
      result(
        await json(
          '/campaigns/decide',
          'POST',
          g.groupDecisionSchema.parse(input),
        ),
      ),
    cancel: async (id: string, expectedRevision: number) =>
      result(await json('/campaigns/cancel', 'POST', { id, expectedRevision })),
  };
}
export type EmailGroupsClient = ReturnType<typeof createEmailGroupsClient>;
