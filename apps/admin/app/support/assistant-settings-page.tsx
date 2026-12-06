'use client';
import { useCallback, useEffect, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  SUPPORT_ASSISTANT_LABEL_MAX,
  SUPPORT_ASSISTANT_TEXT_MAX,
  supportAssistantLabelKeys,
  type SupportAssistantFlow,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { Pencil } from '@auction-ng/ui/web/icons';
import { shortWhen } from './support-ui';

// Support › Assistant (part 3a, 2026-12-06). Each flow can be turned off and
// its words changed by a team lead; everyone in support sees the numbers.

type Tickets = ReturnType<typeof createSupportTicketsClient>;

// "notAsDescribed" → "Not as described".
const fieldLabel = (key: string) => {
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const percent = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : '–';

function WordsForm({
  flow,
  tickets,
  onClose,
  onSaved,
}: {
  flow: SupportAssistantFlow | null;
  tickets: Tickets;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [words, setWords] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!flow) return;
    setWords({ ...flow.copy });
    setError('');
  }, [flow]);
  if (!flow) return null;
  const labels: readonly string[] = supportAssistantLabelKeys[flow.key] ?? [];
  // Send only what changed; a text matching the default is stored as "use
  // the default", so later default changes still reach it.
  const changes = Object.fromEntries(
    Object.keys(flow.defaults)
      .filter((k) => (words[k] ?? '').trim() !== (flow.copy[k] ?? ''))
      .map((k) => {
        const text = (words[k] ?? '').trim();
        return [k, text === flow.defaults[k] ? '' : text];
      }),
  );
  async function save() {
    if (!flow) return;
    setBusy(true);
    setError('');
    try {
      await tickets.updateAssistant(flow.key, {
        copy: changes,
        expectedVersion: flow.version,
      });
      onSaved();
    } catch (failure) {
      setError(
        failure instanceof ApiError && [400, 403, 409].includes(failure.status)
          ? failure.message || 'Check the words and try again.'
          : 'Not saved. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`Words: ${flow.label}`}>
      <form
        className="lv-sp-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p>
          Keep words in braces, such as {'{first_name}'} or {'{amount}'}: they
          are filled in from the buyer’s account. Leave a box empty to use the
          default.
        </p>
        {Object.keys(flow.defaults).map((k) => {
          const short = labels.includes(k);
          const props = {
            label: fieldLabel(k) + (short ? ' (button)' : ''),
            value: words[k] ?? '',
            maxLength: short
              ? SUPPORT_ASSISTANT_LABEL_MAX
              : SUPPORT_ASSISTANT_TEXT_MAX,
            hint:
              (words[k] ?? '') === flow.defaults[k]
                ? 'Default'
                : `Default: ${flow.defaults[k]}`,
            onChange: (
              e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
            ) => setWords((w) => ({ ...w, [k]: e.target.value })),
          };
          return short ? (
            <Input key={k} {...props} />
          ) : (
            <Textarea key={k} rows={3} {...props} />
          );
        })}
        {error && (
          <p className="lv-sp-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-sp-form-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !Object.keys(changes).length}>
            {busy ? 'Saving…' : 'Save words'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function AssistantSettingsPage({
  tickets,
  onToast,
}: {
  tickets: Tickets;
  onToast: (message: string) => void;
}) {
  const [items, setItems] = useState<SupportAssistantFlow[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rowError, setRowError] = useState('');
  const [editing, setEditing] = useState<SupportAssistantFlow | null>(null);
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const page = await tickets.assistant();
      setItems(page.items);
      setCanEdit(page.canEdit);
    } catch {
      setError('Assistant settings couldn’t be loaded. Check your connection.');
    } finally {
      setLoading(false);
    }
  }, [tickets]);
  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(flow: SupportAssistantFlow) {
    setRowError('');
    setBusyKey(flow.key);
    try {
      const page = await tickets.updateAssistant(flow.key, {
        enabled: !flow.enabled,
        expectedVersion: flow.version,
      });
      setItems(page.items);
      onToast(
        `${flow.label} is ${flow.enabled ? 'off' : 'on'}. Buyers see the change in new messages.`,
      );
    } catch (failure) {
      setRowError(
        failure instanceof ApiError && failure.status === 409
          ? 'Someone changed the assistant. The page has been refreshed.'
          : 'That didn’t work. Check your connection and try again.',
      );
      void load();
    } finally {
      setBusyKey('');
    }
  }

  const total = items.find((f) => f.key === 'greeting')?.stats.started ?? 0;
  return (
    <section className="lv-sp-replies-page" aria-label="Assistant settings">
      <div className="lv-sp-replies-head">
        <p>
          The assistant answers first, checks the buyer’s own top-ups, pickups
          and orders, and hands over to a person when it can’t help. It never
          moves money.
          {canEdit
            ? ' As a team lead you can turn steps off and change the words.'
            : ' Team leads can change these settings.'}
        </p>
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
          Loading assistant settings…
        </div>
      ) : (
        <>
          <p className="lv-sp-as-summary">
            Last 30 days: <b>{total}</b> chats started with the assistant.
          </p>
          <ul className="lv-sp-reply-list lv-sp-as-list">
            {items.map((f) => (
              <li key={f.key} data-enabled={f.enabled}>
                <div className="lv-sp-reply-main">
                  <b>
                    {f.label}{' '}
                    <span className="lv-sp-as-state" data-on={f.enabled}>
                      {f.enabled ? 'On' : 'Off'}
                    </span>
                  </b>
                  <p>{f.copy.text ?? Object.values(f.copy)[0]}</p>
                  <dl className="lv-sp-as-stats">
                    <div>
                      <dt>Started</dt>
                      <dd>{f.stats.started}</dd>
                    </div>
                    <div>
                      <dt>Solved by the assistant</dt>
                      <dd>
                        {f.stats.solved}{' '}
                        <small>
                          {percent(f.stats.solved, f.stats.started)}
                        </small>
                      </dd>
                    </div>
                    <div>
                      <dt>Handed to a person</dt>
                      <dd>
                        {f.stats.handedOver}{' '}
                        <small>
                          {percent(f.stats.handedOver, f.stats.started)}
                        </small>
                      </dd>
                    </div>
                  </dl>
                  <small>
                    {f.updatedByName
                      ? `Changed ${shortWhen(f.updatedAt)} by ${f.updatedByName}`
                      : 'Using the original words'}
                  </small>
                </div>
                {canEdit && (
                  <div className="lv-sp-reply-actions">
                    <Button
                      size="small"
                      variant="secondary"
                      onClick={() => setEditing(f)}
                    >
                      <Pencil size={14} aria-hidden /> Edit words
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={busyKey === f.key}
                      onClick={() => void toggle(f)}
                    >
                      {f.enabled ? 'Turn off' : 'Turn on'}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <WordsForm
        flow={editing}
        tickets={tickets}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          onToast('Assistant words saved.');
          void load();
        }}
      />
    </section>
  );
}
