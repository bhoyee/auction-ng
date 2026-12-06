import {
  helpArticlePageSchema,
  helpArticleSchema,
  type HelpArticle,
} from '@auction-ng/shared/help-articles';
import { helpTopics, type HelpTopic } from '@auction-ng/shared/help-content';

// The help centre reads the articles staff publish (support part 3b). If the
// API can't be reached, the built-in text is shown instead, so the page
// never goes blank.
const serverApi =
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000';
const read = (path: string) =>
  fetch(new URL(path, serverApi), {
    next: { revalidate: 60 },
    signal: AbortSignal.timeout(5000),
  });

export async function helpCentreTopics(): Promise<HelpTopic[]> {
  try {
    const response = await read('/help/articles?full=1&limit=50');
    if (!response.ok) return helpTopics;
    const page = helpArticlePageSchema.parse(await response.json());
    const topics = helpTopics
      .map((topic) => ({
        ...topic,
        questions: page.items.flatMap((item) =>
          item.topic === topic.id && item.body
            ? [{ id: item.slug, question: item.title, answer: item.body }]
            : [],
        ),
      }))
      .filter((topic) => topic.questions.length);
    return topics.length ? topics : helpTopics;
  } catch {
    return helpTopics;
  }
}

/** One published article; null when it doesn't exist. */
export async function helpArticle(slug: string): Promise<HelpArticle | null> {
  const fallback = (): HelpArticle | null => {
    for (const topic of helpTopics)
      for (const q of topic.questions)
        if (q.id === slug)
          return {
            slug,
            topic: topic.id as HelpArticle['topic'],
            title: q.question,
            summary: '',
            body: q.answer,
            updatedAt: new Date(0).toISOString(),
          };
    return null;
  };
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;
  try {
    const response = await read('/help/articles/' + slug);
    if (response.status === 404) return null;
    if (!response.ok) return fallback();
    return helpArticleSchema.parse(await response.json());
  } catch {
    return fallback();
  }
}
