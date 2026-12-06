import * as h from '@auction-ng/shared/help-articles';
import { apiErrorFromResponse } from './auth';

// Published help articles (support part 3a). No sign-in needed.
export function createHelpClient(baseUrl: string) {
  async function json(path: string, query: Record<string, string> = {}) {
    const url = new URL('/help/' + path, baseUrl);
    for (const [k, v] of Object.entries(query))
      if (v) url.searchParams.set(k, v);
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return response.json() as Promise<unknown>;
  }
  return {
    /** Every topic with its count, and articles by topic or search words. */
    list: async (
      query: {
        q?: string;
        topic?: string;
        limit?: number;
        full?: boolean;
      } = {},
    ) =>
      h.helpArticlePageSchema.parse(
        await json('articles', {
          q: query.q ?? '',
          topic: query.topic ?? '',
          limit: query.limit ? String(query.limit) : '',
          full: query.full ? '1' : '',
        }),
      ),
    get: async (slug: string) =>
      h.helpArticleSchema.parse(
        await json('articles/' + encodeURIComponent(slug)),
      ),
  };
}
