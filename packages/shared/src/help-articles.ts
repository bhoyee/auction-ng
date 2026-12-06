import { z } from 'zod';
import { HELP_SLUG } from './support-composer';
import { helpTopics, type HelpBlock, type HelpTopic } from './help-content';

// Help articles (support part 3a, 2026-12-06): one question and its answer,
// grouped by the help centre's topics. Staff edit them in Support > Help
// articles; buyers see the published ones in Help, the assistant and cards.

export const helpTopicKeys = helpTopics.map((t) => t.id) as [
  HelpTopic['id'],
  ...HelpTopic['id'][],
];
export type HelpTopicKey = HelpTopic['id'];
/** Topic names and icons; the articles themselves come from the database. */
export const helpTopicMeta = helpTopics.map(({ id, title, summary, icon }) => ({
  id,
  title,
  summary,
  icon,
}));

const line = z.string().trim().min(1).max(600);
export const helpBlockSchema: z.ZodType<HelpBlock> = z.discriminatedUnion(
  'kind',
  [
    z
      .object({
        kind: z.literal('text'),
        text: z.string().trim().min(1).max(2000),
      })
      .strict(),
    z
      .object({ kind: z.literal('steps'), items: z.array(line).min(1).max(15) })
      .strict(),
    z
      .object({ kind: z.literal('list'), items: z.array(line).min(1).max(15) })
      .strict(),
    z
      .object({
        kind: z.literal('table'),
        rows: z
          .array(
            z.tuple([
              z.string().trim().min(1).max(80),
              z.string().trim().min(1).max(80),
            ]),
          )
          .min(1)
          .max(15),
        total: z
          .tuple([
            z.string().trim().min(1).max(80),
            z.string().trim().min(1).max(80),
          ])
          .optional(),
      })
      .strict(),
  ],
);
const topic = z.enum(helpTopicKeys);
const slug = z
  .string()
  .trim()
  .max(80)
  .regex(HELP_SLUG, 'Use lower-case words joined by hyphens, like how-to-bid.');

/** Plain text of an answer, for search markup and short previews. */
export function helpBlockPlain(block: HelpBlock): string {
  if (block.kind === 'text') return block.text;
  if (block.kind === 'table')
    return [...block.rows, ...(block.total ? [block.total] : [])]
      .map(([label, value]) => `${label}: ${value}.`)
      .join(' ');
  return block.items.join(' ');
}

// ── Buyers (published articles only) ────────────────────────────────────
export const helpArticleListInputSchema = z
  .object({
    q: z.string().trim().max(80).default(''),
    topic: topic.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(50),
    /** "1": include each article's answer (the website's help centre). */
    full: z.enum(['1']).optional(),
  })
  .strict();
export const helpArticleSummarySchema = z.object({
  slug: z.string(),
  topic,
  title: z.string(),
  summary: z.string(),
  /** Only with `full=1`. */
  body: z.array(helpBlockSchema).optional(),
});
export const helpArticlePageSchema = z.object({
  items: z.array(helpArticleSummarySchema).max(50),
  topics: z.array(
    z.object({
      id: topic,
      title: z.string(),
      summary: z.string(),
      icon: z.string(),
      count: z.number().int().nonnegative(),
    }),
  ),
});
export const helpArticleSchema = helpArticleSummarySchema.extend({
  body: z.array(helpBlockSchema),
  updatedAt: z.iso.datetime(),
});

// ── Staff ───────────────────────────────────────────────────────────────
export const helpArticleStaffListInputSchema = z
  .object({
    q: z.string().trim().max(80).default(''),
    topic: topic.optional(),
    status: z.enum(['all', 'published', 'draft', 'archived']).default('all'),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export const helpArticleStaffSchema = helpArticleSchema
  .extend({
    id: z.uuid(),
    keywords: z.string(),
    sort: z.number().int(),
    published: z.boolean(),
    archived: z.boolean(),
    version: z.number().int().nonnegative(),
    updatedByName: z.string().nullable(),
  })
  .strict();
export const helpArticleStaffPageSchema = z
  .object({
    items: z.array(helpArticleStaffSchema).max(50),
    nextCursor: z.string().nullable(),
    /** Team leads may change articles; everyone in support can read them. */
    canEdit: z.boolean(),
  })
  .strict();
const fields = {
  slug,
  topic,
  title: z.string().trim().min(3).max(120),
  summary: z.string().trim().max(240).default(''),
  body: z.array(helpBlockSchema).min(1).max(30),
  keywords: z.string().trim().max(240).default(''),
  sort: z.number().int().min(0).max(10_000).default(0),
  published: z.boolean().default(false),
};
export const helpArticleCreateSchema = z.object(fields).strict();
export const helpArticleUpdateSchema = z
  .object({
    slug: fields.slug.optional(),
    topic: fields.topic.optional(),
    title: fields.title.optional(),
    summary: z.string().trim().max(240).optional(),
    body: fields.body.optional(),
    keywords: z.string().trim().max(240).optional(),
    sort: z.number().int().min(0).max(10_000).optional(),
    published: z.boolean().optional(),
    archived: z.boolean().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, {
    message: 'Change something first.',
  });

export type HelpArticleListInput = z.input<typeof helpArticleListInputSchema>;
export type HelpArticleSummary = z.infer<typeof helpArticleSummarySchema>;
export type HelpArticlePage = z.infer<typeof helpArticlePageSchema>;
export type HelpArticle = z.infer<typeof helpArticleSchema>;
export type HelpArticleStaffListInput = z.input<
  typeof helpArticleStaffListInputSchema
>;
export type HelpArticleStaff = z.infer<typeof helpArticleStaffSchema>;
export type HelpArticleStaffPage = z.infer<typeof helpArticleStaffPageSchema>;
export type HelpArticleCreate = z.input<typeof helpArticleCreateSchema>;
export type HelpArticleUpdate = z.input<typeof helpArticleUpdateSchema>;
