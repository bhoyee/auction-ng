'use client';
import { useCallback, useEffect, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  fillSavedReply,
  supportCategories,
  supportCategoryLabels,
  supportReplyPlaceholderLabels,
  supportReplyPlaceholders,
  type SupportSavedReply,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  Archive,
  ArchiveRestore,
  Pencil,
  Search,
} from '@auction-ng/ui/web/icons';
import { categoryLabel, shortWhen } from './support-ui';

// Support › Saved replies (part 2b, 2026-12-06): personal replies for
// everyone, shared team replies managed by support leads. Agents use them
// in the reply box by typing "/".

type Tickets = ReturnType<typeof createSupportTicketsClient>;
type Scope = 'all' | 'mine' | 'shared' | 'archived';
const scopes: { id: Scope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'Mine' },
  { id: 'shared', label: 'Team' },
  { id: 'archived', label: 'Archived' },
];
// Shown in the preview, so agents see how a reply reads.
const sample = {
  first_name: 'Adaeze',
  invoice: 'INV-7Q2M4K',
  pickup_slot: 'Saturday 10:00–12:00',
  ticket: 'T-1042',
};

function ReplyForm({
  open,
  reply,
  canShare,
  tickets,
  onClose,
  onSaved,
}: {
  open: boolean;
  reply: SupportSavedReply | null;
  canShare: boolean;
  tickets: Tickets;
  onClose: () => void;
  onSaved: (saved: SupportSavedReply, created: boolean) => void;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setTitle(reply?.title ?? '');
    setBody(reply?.body ?? '');
    setCategory(reply?.categoryKey ?? '');
    setShared(reply?.shared ?? false);
    setError('');
  }, [open, reply]);
  async function save() {
    setBusy(true);
    setError('');
    try {
      const saved = reply
        ? await tickets.updateReply(reply.id, {
            title: title.trim(),
            body: body.trim(),
            categoryKey: category || null,
            expectedVersion: reply.version,
          })
        : await tickets.createReply({
            title: title.trim(),
            body: body.trim(),
            categoryKey: category || null,
            shared,
          });
      onSaved(saved, !reply);
    } catch (failure) {
      setError(
        failure instanceof ApiError && [400, 403, 409].includes(failure.status)
          ? failure.message || 'Check the reply and try again.'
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
      title={reply ? 'Change saved reply' : 'New saved reply'}
    >
      <form
        className="lv-sp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          label="Title"
          required
          maxLength={80}
          value={title}
          placeholder="Pickup slot confirmed"
          hint="Type / and part of the title in the reply box to find it."
          onChange={(e) => setTitle(e.target.value)}
        />
        <Textarea
          label="Reply"
          required
          maxLength={4000}
          rows={6}
          value={body}
          placeholder="Hi {first_name}, your pickup slot is {pickup_slot}. Bring your pickup pass."
          onChange={(e) => setBody(e.target.value)}
        />
        <div className="lv-sp-placeholders" aria-label="Insert a detail">
          <span>Insert a detail:</span>
          {supportReplyPlaceholders.map((p) => (
            <button
              key={p}
              type="button"
              title={supportReplyPlaceholderLabels[p]}
              onClick={() => setBody((b) => (b + `{${p}}`).slice(0, 4000))}
            >
              {`{${p}}`}
            </button>
          ))}
        </div>
        <Select
          label="Category (for suggestions)"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">Any category</option>
          {supportCategories.map((c) => (
            <option key={c} value={c}>
              {supportCategoryLabels[c]}
            </option>
          ))}
        </Select>
        {!reply && canShare && (
          <label className="lv-sp-check">
            <input
              type="checkbox"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
            />
            Share with the support team
          </label>
        )}
        {body.trim() && (
          <div className="lv-sp-preview">
            <p className="lv-sp-menu-label">Preview with example details</p>
            <p>{fillSavedReply(body, sample)}</p>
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
            disabled={busy || !title.trim() || !body.trim()}
          >
            {busy ? 'Saving…' : reply ? 'Save changes' : 'Save reply'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SavedRepliesPage({
  tickets,
  onToast,
}: {
  tickets: Tickets;
  onToast: (message: string) => void;
}) {
  const [scope, setScope] = useState<Scope>('all');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SupportSavedReply[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<SupportSavedReply | null>(null);
  const [creating, setCreating] = useState(false);
  const [rowError, setRowError] = useState('');

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError('');
      try {
        const page = await tickets.savedReplies({
          scope,
          q: q.trim(),
          limit: 20,
          ...(cursor ? { cursor } : {}),
        });
        setItems((current) =>
          cursor ? [...current, ...page.items] : page.items,
        );
        setNext(page.nextCursor);
        setCanShare(page.canShare);
      } catch {
        setError('Saved replies couldn’t be loaded. Check your connection.');
      } finally {
        setLoading(false);
      }
    },
    [tickets, scope, q],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  async function archive(reply: SupportSavedReply, archived: boolean) {
    setRowError('');
    try {
      await tickets.updateReply(reply.id, {
        archived,
        expectedVersion: reply.version,
      });
      onToast(archived ? 'Reply archived.' : 'Reply restored.');
      void load();
    } catch (failure) {
      setRowError(
        failure instanceof ApiError && failure.status === 409
          ? 'Someone changed this reply. The list has been refreshed.'
          : 'That didn’t work. Check your connection and try again.',
      );
      void load();
    }
  }

  return (
    <section className="lv-sp-replies-page" aria-label="Saved replies list">
      <div className="lv-sp-replies-head">
        <div>
          <p>
            Type / in the reply box to use one. Details such as {'{first_name}'}{' '}
            are filled in from the ticket.
            {canShare
              ? ' As a team lead you can share replies with everyone.'
              : ' Team replies are managed by support leads.'}
          </p>
        </div>
        <Button onClick={() => setCreating(true)}>New saved reply</Button>
      </div>
      <div className="lv-sp-replies-tools">
        <div className="lv-sp-tabs" role="tablist" aria-label="Which replies">
          {scopes.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={scope === s.id}
              onClick={() => setScope(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <label className="lv-sp-search">
          <Search size={16} aria-hidden />
          <span className="lv-sp-sr">Search saved replies</span>
          <input
            value={q}
            maxLength={60}
            placeholder="Search titles and text"
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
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
          Loading saved replies…
        </div>
      ) : !items.length ? (
        <div className="lv-sp-thread-state">
          {q
            ? `No saved reply matches “${q}”.`
            : scope === 'archived'
              ? 'No archived replies.'
              : 'No saved replies yet. Save the answers you type most often.'}
        </div>
      ) : (
        <ul className="lv-sp-reply-list">
          {items.map((r) => (
            <li key={r.id}>
              <div className="lv-sp-reply-main">
                <b>{r.title}</b>
                <p>{r.body}</p>
                <small>
                  {r.shared ? 'Team' : 'Only me'}
                  {r.categoryKey && ` · ${categoryLabel(r.categoryKey)}`} ·
                  Updated {shortWhen(r.updatedAt)} by {r.updatedByName}
                </small>
              </div>
              {r.canEdit && (
                <div className="lv-sp-reply-actions">
                  {!r.archived && (
                    <Button
                      size="small"
                      variant="secondary"
                      onClick={() => setEditing(r)}
                    >
                      <Pencil size={14} aria-hidden /> Edit
                    </Button>
                  )}
                  <Button
                    size="small"
                    variant="secondary"
                    onClick={() => void archive(r, !r.archived)}
                  >
                    {r.archived ? (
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
      <ReplyForm
        open={creating || !!editing}
        reply={editing}
        canShare={canShare}
        tickets={tickets}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        onSaved={(_, created) => {
          setCreating(false);
          setEditing(null);
          onToast(created ? 'Saved reply added.' : 'Saved reply changed.');
          void load();
        }}
      />
    </section>
  );
}
