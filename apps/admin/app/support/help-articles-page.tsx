'use client';
import { useCallback, useEffect, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  helpTopicMeta,
  type HelpArticleStaff,
  type HelpBlock,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Pencil,
  Plus,
  Search,
  Trash2,
} from '@auction-ng/ui/web/icons';
import { shortWhen } from './support-ui';

// Support › Help articles (part 3a, 2026-12-06). The website's help centre
// and the assistant read these. Everyone in support reads them; team leads
// write, publish and archive them.

type Tickets = ReturnType<typeof createSupportTicketsClient>;
type Status = 'all' | 'published' | 'draft' | 'archived';
const statuses: { id: Status; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'published', label: 'Published' },
  { id: 'draft', label: 'Drafts' },
  { id: 'archived', label: 'Archived' },
];
const topicTitle = (id: string) =>
  helpTopicMeta.find((t) => t.id === id)?.title ?? id;
const kinds: { id: HelpBlock['kind']; label: string }[] = [
  { id: 'text', label: 'Paragraph' },
  { id: 'steps', label: 'Numbered steps' },
  { id: 'list', label: 'Bullet list' },
  { id: 'table', label: 'Table' },
];

// The editor keeps every block as text; lists are one item per line and
// table rows are "Label | Value".
type Draft = {
  kind: HelpBlock['kind'];
  text: string;
  total?: [string, string];
};
const toDraft = (b: HelpBlock): Draft =>
  b.kind === 'text'
    ? { kind: 'text', text: b.text }
    : b.kind === 'table'
      ? {
          kind: 'table',
          text: b.rows.map(([l, v]) => `${l} | ${v}`).join('\n'),
          total: b.total,
        }
      : { kind: b.kind, text: b.items.join('\n') };
const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
function toBlock(d: Draft): HelpBlock | null {
  if (d.kind === 'text')
    return d.text.trim() ? { kind: 'text', text: d.text.trim() } : null;
  if (d.kind === 'table') {
    const rows = lines(d.text)
      .map((l) => l.split('|').map((c) => c.trim()))
      .filter((c): c is [string, string] => c.length === 2 && !!c[0] && !!c[1]);
    return rows.length
      ? { kind: 'table', rows, ...(d.total ? { total: d.total } : {}) }
      : null;
  }
  const items = lines(d.text);
  return items.length ? { kind: d.kind, items } : null;
}
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

function Preview({ blocks }: { blocks: HelpBlock[] }) {
  return (
    <div className="lv-sp-ha-preview">
      {blocks.map((b, i) =>
        b.kind === 'text' ? (
          <p key={i}>{b.text}</p>
        ) : b.kind === 'steps' ? (
          <ol key={i}>
            {b.items.map((t, j) => (
              <li key={j}>{t}</li>
            ))}
          </ol>
        ) : b.kind === 'list' ? (
          <ul key={i}>
            {b.items.map((t, j) => (
              <li key={j}>{t}</li>
            ))}
          </ul>
        ) : (
          <table key={i}>
            <tbody>
              {[...b.rows, ...(b.total ? [b.total] : [])].map(([l, v], j) => (
                <tr key={j}>
                  <th scope="row">{l}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ),
      )}
    </div>
  );
}

function ArticleForm({
  open,
  article,
  tickets,
  onClose,
  onSaved,
}: {
  open: boolean;
  article: HelpArticleStaff | null;
  tickets: Tickets;
  onClose: () => void;
  onSaved: (created: boolean) => void;
}) {
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [topic, setTopic] = useState<string>(helpTopicMeta[0]?.id ?? '');
  const [summary, setSummary] = useState('');
  const [keywords, setKeywords] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [published, setPublished] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setTitle(article?.title ?? '');
    setSlug(article?.slug ?? '');
    setSlugTouched(!!article);
    setTopic(article?.topic ?? helpTopicMeta[0]?.id ?? '');
    setSummary(article?.summary ?? '');
    setKeywords(article?.keywords ?? '');
    setDrafts(
      article ? article.body.map(toDraft) : [{ kind: 'text', text: '' }],
    );
    setPublished(article?.published ?? false);
    setError('');
  }, [open, article]);
  const blocks = drafts.map(toBlock).filter((b): b is HelpBlock => !!b);
  const change = (i: number, next: Partial<Draft>) =>
    setDrafts((d) => d.map((x, j) => (j === i ? { ...x, ...next } : x)));
  const move = (i: number, by: -1 | 1) =>
    setDrafts((d) => {
      const out = [...d];
      const [item] = out.splice(i, 1);
      if (item) out.splice(i + by, 0, item);
      return out;
    });
  async function save() {
    setBusy(true);
    setError('');
    const fields = {
      title: title.trim(),
      slug: slug.trim(),
      topic: topic as HelpArticleStaff['topic'],
      summary: summary.trim(),
      keywords: keywords.trim(),
      body: blocks,
      published,
    };
    try {
      if (article)
        await tickets.updateHelpArticle(article.id, {
          ...fields,
          expectedVersion: article.version,
        });
      else await tickets.createHelpArticle(fields);
      onSaved(!article);
    } catch (failure) {
      setError(
        failure instanceof ApiError && [400, 403, 409].includes(failure.status)
          ? failure.message || 'Check the article and try again.'
          : 'Not saved. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={article ? 'Change help article' : 'New help article'}
    >
      <form
        className="lv-sp-form lv-sp-ha-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          label="Question"
          required
          minLength={3}
          maxLength={120}
          value={title}
          placeholder="How do I collect my item?"
          onChange={(e) => {
            setTitle(e.target.value);
            if (!slugTouched) setSlug(slugify(e.target.value));
          }}
        />
        <Input
          label="Web address"
          required
          maxLength={80}
          value={slug}
          hint={`giddydeal.ng/help/${slug || 'how-to-collect'}`}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value);
          }}
        />
        <Select
          label="Topic"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          {helpTopicMeta.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </Select>
        <Textarea
          label="Short answer"
          maxLength={240}
          rows={2}
          value={summary}
          hint="Shown in search results and in the assistant’s cards."
          onChange={(e) => setSummary(e.target.value)}
        />
        <Input
          label="Other words buyers use"
          maxLength={240}
          value={keywords}
          placeholder="collect, warehouse, pickup pass, Ikeja"
          hint="Helps search and the assistant find this article."
          onChange={(e) => setKeywords(e.target.value)}
        />
        <fieldset className="lv-sp-ha-blocks">
          <legend>Answer</legend>
          {drafts.map((d, i) => (
            <div key={i} className="lv-sp-ha-block">
              <div className="lv-sp-ha-block-head">
                <Select
                  label={`Part ${i + 1}`}
                  value={d.kind}
                  onChange={(e) =>
                    change(i, { kind: e.target.value as Draft['kind'] })
                  }
                >
                  {kinds.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </Select>
                <div className="lv-sp-ha-block-tools">
                  <button
                    type="button"
                    aria-label={`Move part ${i + 1} up`}
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move part ${i + 1} down`}
                    disabled={i === drafts.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove part ${i + 1}`}
                    disabled={drafts.length === 1}
                    onClick={() =>
                      setDrafts((all) => all.filter((_, j) => j !== i))
                    }
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
              </div>
              <Textarea
                label={
                  d.kind === 'text'
                    ? 'Text'
                    : d.kind === 'table'
                      ? 'Rows'
                      : 'Items'
                }
                rows={d.kind === 'text' ? 3 : 4}
                maxLength={d.kind === 'text' ? 2000 : 6000}
                value={d.text}
                hint={
                  d.kind === 'table'
                    ? 'One row per line, like: Buyer premium | 15% of the winning bid'
                    : d.kind === 'text'
                      ? undefined
                      : 'One item per line.'
                }
                onChange={(e) => change(i, { text: e.target.value })}
              />
            </div>
          ))}
          {drafts.length < 30 && (
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() =>
                setDrafts((d) => [...d, { kind: 'text', text: '' }])
              }
            >
              <Plus size={14} aria-hidden /> Add a part
            </Button>
          )}
        </fieldset>
        <label className="lv-sp-check">
          <input
            type="checkbox"
            checked={published}
            onChange={(e) => setPublished(e.target.checked)}
          />
          Published: buyers can read it and the assistant can suggest it
        </label>
        {blocks.length > 0 && (
          <div className="lv-sp-preview">
            <p className="lv-sp-menu-label">How buyers see it</p>
            <b>{title || 'Question'}</b>
            <Preview blocks={blocks} />
          </div>
        )}
        {error && (
          <p className="lv-sp-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-sp-form-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              busy || title.trim().length < 3 || !slug.trim() || !blocks.length
            }
          >
            {busy ? 'Saving…' : article ? 'Save changes' : 'Save article'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function HelpArticlesPage({
  tickets,
  onToast,
}: {
  tickets: Tickets;
  onToast: (message: string) => void;
}) {
  const [status, setStatus] = useState<Status>('all');
  const [topic, setTopic] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<HelpArticleStaff[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rowError, setRowError] = useState('');
  const [editing, setEditing] = useState<HelpArticleStaff | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError('');
      try {
        const page = await tickets.helpArticles({
          status,
          q: q.trim(),
          limit: 20,
          ...(topic ? { topic: topic as HelpArticleStaff['topic'] } : {}),
          ...(cursor ? { cursor } : {}),
        });
        setItems((current) =>
          cursor ? [...current, ...page.items] : page.items,
        );
        setNext(page.nextCursor);
        setCanEdit(page.canEdit);
      } catch {
        setError('Help articles couldn’t be loaded. Check your connection.');
      } finally {
        setLoading(false);
      }
    },
    [tickets, status, topic, q],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  async function quick(
    article: HelpArticleStaff,
    change: { published?: boolean; archived?: boolean },
    done: string,
  ) {
    setRowError('');
    try {
      await tickets.updateHelpArticle(article.id, {
        ...change,
        expectedVersion: article.version,
      });
      onToast(done);
      void load();
    } catch (failure) {
      setRowError(
        failure instanceof ApiError && failure.status === 409
          ? 'Someone changed this article. The list has been refreshed.'
          : 'That didn’t work. Check your connection and try again.',
      );
      void load();
    }
  }

  return (
    <section className="lv-sp-replies-page" aria-label="Help articles list">
      <div className="lv-sp-replies-head">
        <p>
          Buyers read these in the help centre, and the assistant suggests them
          in chat. You can also send one from the reply box with Insert link.
          {canEdit
            ? ' As a team lead you can write, publish and archive articles.'
            : ' Team leads write and publish articles.'}
        </p>
        {canEdit && (
          <Button onClick={() => setCreating(true)}>New article</Button>
        )}
      </div>
      <div className="lv-sp-replies-tools">
        <div className="lv-sp-tabs" role="tablist" aria-label="Which articles">
          {statuses.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={status === s.id}
              onClick={() => setStatus(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <label className="lv-sp-search">
          <Search size={16} aria-hidden />
          <span className="lv-sp-sr">Search help articles</span>
          <input
            value={q}
            maxLength={60}
            placeholder="Search questions and keywords"
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select
          className="lv-sp-ha-topic"
          aria-label="Topic"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">Every topic</option>
          {helpTopicMeta.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </div>
      {rowError && (
        <p className="lv-sp-error" role="alert">
          {rowError}
        </p>
      )}
      {error ? (
        <div className="lv-sp-thread-state" role="alert">
          {error}{' '}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : loading && !items.length ? (
        <div className="lv-sp-thread-state" aria-busy="true">
          Loading help articles…
        </div>
      ) : !items.length ? (
        <div className="lv-sp-thread-state">
          {q
            ? `No article matches “${q}”.`
            : status === 'archived'
              ? 'No archived articles.'
              : status === 'draft'
                ? 'No drafts.'
                : 'No articles yet.'}
        </div>
      ) : (
        <ul className="lv-sp-reply-list">
          {items.map((a) => (
            <li key={a.id}>
              <div className="lv-sp-reply-main">
                <b>
                  {a.title}{' '}
                  <span
                    className="lv-sp-as-state"
                    data-on={a.published && !a.archived}
                  >
                    {a.archived
                      ? 'Archived'
                      : a.published
                        ? 'Published'
                        : 'Draft'}
                  </span>
                </b>
                <p>{a.summary}</p>
                <small>
                  {topicTitle(a.topic)} · /help/{a.slug} · Updated{' '}
                  {shortWhen(a.updatedAt)}
                  {a.updatedByName ? ` by ${a.updatedByName}` : ''}
                </small>
              </div>
              {canEdit && (
                <div className="lv-sp-reply-actions">
                  {!a.archived && (
                    <>
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() => setEditing(a)}
                      >
                        <Pencil size={14} aria-hidden /> Edit
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        onClick={() =>
                          void quick(
                            a,
                            { published: !a.published },
                            a.published
                              ? 'Article moved to drafts.'
                              : 'Article published.',
                          )
                        }
                      >
                        {a.published ? 'Unpublish' : 'Publish'}
                      </Button>
                    </>
                  )}
                  <Button
                    size="small"
                    variant="secondary"
                    onClick={() =>
                      void quick(
                        a,
                        { archived: !a.archived },
                        a.archived ? 'Article restored.' : 'Article archived.',
                      )
                    }
                  >
                    {a.archived ? (
                      <>
                        <ArchiveRestore size={14} aria-hidden /> Restore
                      </>
                    ) : (
                      <>
                        <Archive size={14} aria-hidden /> Archive
                      </>
                    )}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {next && (
        <Button
          variant="secondary"
          disabled={loading}
          onClick={() => void load(next)}
        >
          {loading ? 'Loading…' : 'Show more'}
        </Button>
      )}
      <ArticleForm
        open={creating || !!editing}
        article={editing}
        tickets={tickets}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        onSaved={(created) => {
          setCreating(false);
          setEditing(null);
          onToast(created ? 'Help article added.' : 'Help article changed.');
          void load();
        }}
      />
    </section>
  );
}
