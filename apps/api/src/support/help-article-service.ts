import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import {
  helpArticleCreateSchema,
  helpArticleListInputSchema,
  helpArticlePageSchema,
  helpArticleSchema,
  helpArticleStaffListInputSchema,
  helpArticleStaffPageSchema,
  helpArticleStaffSchema,
  helpArticleUpdateSchema,
  helpBlockPlain,
  helpTopicMeta,
  helpTopics,
} from '@auction-ng/shared';

import { Prisma, type PrismaClient } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { requireStaffPermission } from '../auth/staff-access';
import { encryptPii } from '../security/pii';
import { input, readCursor, writeCursor } from './support-composer-service';

// Help articles (support part 3a, 2026-12-06). Buyers read published
// articles; everyone in support reads them all; team leads change them.
// The first time the table is empty it is filled from the website's help
// centre text, so nothing buyers see goes missing.

type Tx = Prisma.TransactionClient;
const include = { updatedBy: { select: { name: true } } } as const;
type Row = Prisma.HelpArticleGetPayload<{ include: typeof include }>;
const bodySchema = z.array(z.unknown());
/** Cut at a word, with an ellipsis, so summaries never end mid-word. */
const shorten = (text: string, max: number) =>
  text.length <= max
    ? text
    : text.slice(0, text.lastIndexOf(' ', max - 1)).replace(/[\s,;:.]+$/, '') +
      '…';

export class HelpArticleService {
  private seeded = false;
  constructor(
    private readonly db: PrismaClient,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Copy the help centre into an empty table, once. */
  async ensureSeeded() {
    if (this.seeded) return;
    if ((await this.db.helpArticle.count()) === 0)
      await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(7150, 3)`;
        if ((await tx.helpArticle.count()) > 0) return;
        await tx.helpArticle.createMany({
          skipDuplicates: true,
          data: helpTopics.flatMap((topic) =>
            topic.questions.map((q, i) => ({
              slug: q.id,
              topic: topic.id,
              title: q.question.slice(0, 120),
              summary: shorten(
                q.answer[0] ? helpBlockPlain(q.answer[0]) : '',
                240,
              ),
              body: q.answer as Prisma.InputJsonValue,
              sort: i * 10,
              published: true,
            })),
          ),
        });
      });
    this.seeded = true;
  }

  // ── Buyers ───────────────────────────────────────────────────────────────
  async publicList(query: unknown) {
    const value = input(helpArticleListInputSchema, query);
    await this.ensureSeeded();
    const items = value.q
      ? await this.search(value.q, value.topic, value.limit)
      : await this.db.helpArticle.findMany({
          where: {
            published: true,
            archivedAt: null,
            ...(value.topic ? { topic: value.topic } : {}),
          },
          orderBy: [{ topic: 'asc' }, { sort: 'asc' }, { id: 'asc' }],
          take: value.limit,
          select: {
            slug: true,
            topic: true,
            title: true,
            summary: true,
            body: !!value.full,
          },
        });
    const counts = await this.db.helpArticle.groupBy({
      by: ['topic'],
      where: { published: true, archivedAt: null },
      _count: { _all: true },
    });
    return helpArticlePageSchema.parse({
      items: items.map((item) =>
        'body' in item && item.body
          ? { ...item, body: bodySchema.parse(item.body) }
          : item,
      ),
      topics: helpTopicMeta.map((t) => ({
        ...t,
        count: counts.find((c) => c.topic === t.id)?._count._all ?? 0,
      })),
    });
  }
  async publicGet(slug: string) {
    await this.ensureSeeded();
    const row = await this.db.helpArticle.findFirst({
      where: {
        slug: input(z.string().max(80), slug),
        published: true,
        archivedAt: null,
      },
    });
    if (!row) throw new NotFoundException('This help article isn’t available.');
    return helpArticleSchema.parse({
      slug: row.slug,
      topic: row.topic,
      title: row.title,
      summary: row.summary,
      body: bodySchema.parse(row.body),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  /**
   * Published articles matching words the buyer typed, best first. An empty
   * query with a topic lists that topic in order.
   */
  async search(
    q: string,
    topic?: string,
    limit = 3,
    // Inside a chat transaction, pass it: a second connection while the
    // first holds the buyer lock can drain the pool.
    client?: Tx,
  ) {
    if (!client) await this.ensureSeeded();
    const db = client ?? this.db;
    const text = q.trim().slice(0, 200);
    if (!text)
      return db.helpArticle.findMany({
        where: {
          published: true,
          archivedAt: null,
          ...(topic ? { topic } : {}),
        },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        take: limit,
        select: { slug: true, topic: true, title: true, summary: true },
      });
    // Any of the words may match ("or"), ranked by how well they match.
    const words = text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1)
      .slice(0, 12);
    if (!words.length) return [];
    return db.$queryRaw<
      { slug: string; topic: string; title: string; summary: string }[]
    >`
      SELECT slug, topic, title, summary
      FROM help_articles,
        to_tsquery('english', ${words.map((w) => w + ':*').join(' | ')}) query
      WHERE published AND archived_at IS NULL
        AND search @@ query
        AND (${topic ?? null}::text IS NULL OR topic = ${topic ?? null})
      ORDER BY ts_rank(search, query) DESC, sort, id
      LIMIT ${limit}`;
  }
  /** Titles and summaries for article cards (published only). */
  async cards(slugs: string[]) {
    if (!slugs.length) return [];
    await this.ensureSeeded();
    return this.db.helpArticle.findMany({
      where: { slug: { in: slugs }, published: true, archivedAt: null },
      select: { slug: true, title: true, summary: true },
    });
  }

  // ── Staff ────────────────────────────────────────────────────────────────
  private async access(tx: Tx, who: AuthIdentity) {
    const access = await requireStaffPermission(
      tx,
      who.user.id,
      'support.manage',
    );
    return { lead: access.permissions.includes('support.lead') };
  }
  private present(row: Row) {
    return helpArticleStaffSchema.parse({
      id: row.id,
      slug: row.slug,
      topic: row.topic,
      title: row.title,
      summary: row.summary,
      body: bodySchema.parse(row.body),
      updatedAt: row.updatedAt.toISOString(),
      keywords: row.keywords,
      sort: row.sort,
      published: row.published,
      archived: !!row.archivedAt,
      version: row.version,
      updatedByName: row.updatedBy?.name ?? null,
    });
  }
  async staffList(who: AuthIdentity, query: unknown) {
    const value = input(helpArticleStaffListInputSchema, query);
    await this.ensureSeeded();
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      const scope = `help:${value.status}:${value.topic ?? ''}:${value.q}`;
      const anchor = readCursor(value.cursor, scope);
      const rows = await tx.helpArticle.findMany({
        where: {
          AND: [
            value.status === 'archived'
              ? { archivedAt: { not: null } }
              : { archivedAt: null },
            value.status === 'published' ? { published: true } : {},
            value.status === 'draft' ? { published: false } : {},
            value.topic ? { topic: value.topic } : {},
            value.q
              ? {
                  OR: [
                    { title: { contains: value.q, mode: 'insensitive' } },
                    { slug: { contains: value.q.toLowerCase() } },
                    { keywords: { contains: value.q, mode: 'insensitive' } },
                  ],
                }
              : {},
            anchor
              ? {
                  OR: [
                    { title: { gt: anchor.title } },
                    { title: anchor.title, id: { gt: anchor.id } },
                  ],
                }
              : {},
          ],
        },
        include,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        take: value.limit + 1,
      });
      const page = rows.slice(0, value.limit);
      const last = page.at(-1);
      return helpArticleStaffPageSchema.parse({
        items: page.map((r) => this.present(r)),
        nextCursor:
          rows.length > value.limit && last
            ? writeCursor({ title: last.title, id: last.id }, scope)
            : null,
        canEdit: lead,
      });
    });
  }
  private async audit(
    tx: Tx,
    who: AuthIdentity,
    action: string,
    id: string,
    before: object | null,
    after: object,
  ) {
    await tx.auditLog.create({
      data: {
        actorId: who.user.id,
        action: `support.help_article_${action}`,
        entityType: 'help_article',
        entityId: id,
        ...(before
          ? { beforeCiphertext: encryptPii(JSON.stringify(before), 'audit') }
          : {}),
        afterCiphertext: encryptPii(JSON.stringify(after), 'audit'),
      },
    });
  }
  private snapshot(row: Row) {
    return {
      slug: row.slug,
      topic: row.topic,
      title: row.title,
      summary: row.summary,
      body: row.body,
      keywords: row.keywords,
      sort: row.sort,
      published: row.published,
      archived: !!row.archivedAt,
    };
  }
  private duplicate(failure: unknown): never {
    if (
      failure instanceof Prisma.PrismaClientKnownRequestError &&
      failure.code === 'P2002'
    )
      throw new ConflictException(
        'Another article already uses this address. Choose another.',
      );
    throw failure;
  }
  async create(who: AuthIdentity, body: unknown) {
    const value = input(helpArticleCreateSchema, body);
    await this.ensureSeeded();
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      if (!lead)
        throw new ForbiddenException(
          'Only a support team lead can change help articles.',
        );
      // A retry of the same article returns the one already saved.
      const same = await tx.helpArticle.findUnique({
        where: { slug: value.slug },
        include,
      });
      if (same && same.title === value.title && same.topic === value.topic)
        return this.present(same);
      const row = await tx.helpArticle
        .create({
          data: {
            ...value,
            body: value.body as Prisma.InputJsonValue,
            createdById: who.user.id,
            updatedById: who.user.id,
            createdAt: this.now(),
            updatedAt: this.now(),
          },
          include,
        })
        .catch((failure: unknown) => this.duplicate(failure));
      await this.audit(tx, who, 'created', row.id, null, this.snapshot(row));
      return this.present(row);
    });
  }
  async update(who: AuthIdentity, id: string, body: unknown) {
    const articleId = input(z.uuid(), id);
    const value = input(helpArticleUpdateSchema, body);
    return this.db.$transaction(async (tx) => {
      const { lead } = await this.access(tx, who);
      if (!lead)
        throw new ForbiddenException(
          'Only a support team lead can change help articles.',
        );
      await tx.$queryRaw`SELECT id FROM help_articles WHERE id=${articleId}::uuid FOR UPDATE`;
      const row = await tx.helpArticle.findUnique({
        where: { id: articleId },
        include,
      });
      if (!row) throw new NotFoundException('Help article not found.');
      if (row.version !== value.expectedVersion)
        throw new ConflictException(
          'This article changed since you opened it. Refresh and try again.',
        );
      const { expectedVersion, archived, body: blocks, ...rest } = value;
      void expectedVersion;
      const updated = await tx.helpArticle
        .update({
          where: { id: articleId },
          data: {
            ...rest,
            ...(blocks ? { body: blocks as Prisma.InputJsonValue } : {}),
            ...(archived !== undefined
              ? { archivedAt: archived ? this.now() : null }
              : {}),
            version: { increment: 1 },
            updatedById: who.user.id,
            updatedAt: this.now(),
          },
          include,
        })
        .catch((failure: unknown) => this.duplicate(failure));
      await this.audit(
        tx,
        who,
        archived === true ? 'archived' : 'updated',
        articleId,
        this.snapshot(row),
        this.snapshot(updated),
      );
      return this.present(updated);
    });
  }
}
