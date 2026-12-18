'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createSupportClient } from '@auction-ng/api-client/support';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  supportCheckNote,
  type SupportGuideId,
  type SupportTicketCheck,
} from '@auction-ng/shared/support-playbook';
import { Button } from '@auction-ng/ui/web/button';
import { newKey } from './support-ui';

// Ticket check beside each ticket (owner-approved 2026-12-17). It reads our
// records and suggests a guide; it has no buttons that change anything except
// adding the result to the ticket as a staff-only note.

type Tickets = ReturnType<typeof createSupportTicketsClient>;
type Chat = ReturnType<typeof createSupportClient>;

export function TicketCheckBlock({
  ticketId,
  tickets,
  chat,
  onGuide,
  onNoted,
}: {
  ticketId: string;
  tickets: Tickets;
  chat: Chat;
  onGuide: (id: SupportGuideId) => void;
  onNoted: () => void;
}) {
  const [check, setCheck] = useState<SupportTicketCheck>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [noting, setNoting] = useState(false);
  const [noted, setNoted] = useState('');
  const [noteError, setNoteError] = useState('');
  // A retry after a dropped connection reuses the key, so the note is
  // added once.
  const noteKey = useRef<{ at: string; key: string } | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    setError('');
    try {
      const value = await tickets.check(ticketId);
      if (request === latest.current) setCheck(value);
    } catch (failure) {
      if (request !== latest.current) return;
      setCheck(undefined);
      setError(
        failure instanceof ApiError && failure.status === 410
          ? 'This ticket has been cleared, so there is nothing to check.'
          : 'The check couldn’t be loaded. Check your connection.',
      );
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [tickets, ticketId]);
  useEffect(() => {
    setNoted('');
    setNoteError('');
    void load();
  }, [load]);

  async function addNote() {
    if (!check || noting) return;
    if (noteKey.current?.at !== check.checkedAt)
      noteKey.current = { at: check.checkedAt, key: newKey() };
    setNoting(true);
    setNoteError('');
    try {
      await chat.send(ticketId, {
        text: supportCheckNote(check),
        internal: true,
        images: [],
        files: [],
        idempotencyKey: noteKey.current.key,
      });
      setNoted(check.checkedAt);
      onNoted();
    } catch (failure) {
      setNoteError(
        failure instanceof ApiError && failure.status === 429
          ? 'Too many changes in the last minute. Wait a moment, then try again.'
          : failure instanceof ApiError && failure.status === 409
            ? 'This ticket is closed, so notes can’t be added.'
            : 'The note wasn’t added. Check your connection and try again.',
      );
    } finally {
      setNoting(false);
    }
  }

  const checkedAt = check
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Lagos',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(check.checkedAt))
    : '';

  return (
    <section className="lv-sp-side-block" aria-labelledby="lv-sp-check-title">
      <div className="lv-sp-side-head">
        <h3 id="lv-sp-check-title">Ticket check</h3>
        {check && !loading && (
          <button
            type="button"
            className="lv-sp-link lv-sp-link-button"
            onClick={() => void load()}
          >
            Check again
          </button>
        )}
      </div>
      {loading && !check ? (
        <p className="lv-sp-check-muted" role="status">
          Checking our records…
        </p>
      ) : error ? (
        <p className="lv-sp-check-muted" role="alert">
          {error}{' '}
          {!error.startsWith('This ticket') && (
            <button
              type="button"
              className="lv-sp-link lv-sp-link-button"
              onClick={() => void load()}
            >
              Try again
            </button>
          )}
        </p>
      ) : check ? (
        <>
          <ul className="lv-sp-check-list" aria-busy={loading}>
            {check.findings.map((f) => (
              <li key={f.id} data-tone={f.tone}>
                <span>{f.text}</span>
                {f.guide && (
                  <a
                    className="lv-sp-link"
                    href={`/?section=support&view=playbook&guide=${f.guide}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      if (f.guide) onGuide(f.guide);
                    }}
                  >
                    Open guide
                  </a>
                )}
              </li>
            ))}
          </ul>
          <div className="lv-sp-check-foot">
            <span>
              From our records at {checkedAt} WAT. It suggests; you decide.
            </span>
            <Button
              variant="secondary"
              disabled={noting || noted === check.checkedAt}
              onClick={() => void addNote()}
            >
              {noted === check.checkedAt
                ? 'Added as a staff note'
                : noting
                  ? 'Adding…'
                  : 'Add as staff note'}
            </Button>
          </div>
          {noteError && (
            <p className="lv-sp-error" role="alert">
              {noteError}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
