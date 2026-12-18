'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { createSupportTicketsClient } from '@auction-ng/api-client/support-tickets';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  SERVICE_NOTICE_MAX,
  serviceNoticeHours,
  serviceNoticeMessageSchema,
  serviceNoticePresets,
  type ServiceNoticeStaff,
  type ServiceNoticeTone,
} from '@auction-ng/shared/service-notice';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Info, TriangleAlert } from '@auction-ng/ui/web/icons';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { newKey } from './support-ui';

// Support › Status message (owner-approved 2026-12-17): one short message at
// the top of every buyer page and in the app. Team leads and admins write it;
// it always ends by itself and can be taken down at any time.

type Tickets = ReturnType<typeof createSupportTicketsClient>;
const lagos = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const until = (iso: string) => lagos.format(new Date(iso)) + ' WAT';
const hourLabel = (h: number) =>
  h < 24
    ? `${h} ${h === 1 ? 'hour' : 'hours'}`
    : `${h / 24} ${h === 24 ? 'day' : 'days'}`;

function Preview({
  message,
  tone,
}: {
  message: string;
  tone: ServiceNoticeTone;
}) {
  const Icon = tone === 'warning' ? TriangleAlert : Info;
  return (
    <div className={'agn-service-notice is-' + tone}>
      <Icon size={18} aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}

export function StatusMessagePage({
  tickets,
  onToast,
}: {
  tickets: Tickets;
  onToast: (message: string) => void;
}) {
  const [data, setData] = useState<ServiceNoticeStaff>();
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState<ServiceNoticeTone>('warning');
  const [hours, setHours] = useState<number>(3);
  const [confirm, setConfirm] = useState<'show' | 'clear' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A retry after a dropped connection reuses the key, so nothing happens twice.
  const pending = useRef<{ request: string; key: string } | null>(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      setData(await tickets.serviceNotice());
    } catch {
      setLoadError(
        'The status message couldn’t be loaded. Check your connection.',
      );
    }
  }, [tickets]);
  useEffect(() => {
    void load();
  }, [load]);

  const check = serviceNoticeMessageSchema.safeParse(message);
  const problem =
    message.trim() && !check.success
      ? (check.error.issues[0]?.message ?? '')
      : '';

  async function save(action: 'show' | 'clear') {
    if (!data) return;
    const body =
      action === 'show'
        ? {
            action,
            message: message.trim(),
            tone,
            hours,
            expectedRevision: data.revision,
          }
        : { action, expectedRevision: data.revision };
    const request = JSON.stringify(body);
    if (pending.current?.request !== request)
      pending.current = { request, key: newKey() };
    setBusy(true);
    setError('');
    try {
      const next = await tickets.saveServiceNotice({
        ...body,
        idempotencyKey: pending.current.key,
      });
      pending.current = null;
      setData(next);
      setConfirm(null);
      if (action === 'show') setMessage('');
      onToast(
        action === 'show'
          ? 'Status message is showing to buyers.'
          : 'Status message taken down.',
      );
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 409
          ? 'Someone else changed the status message. It has been reloaded; check it before trying again.'
          : failure instanceof ApiError && failure.status === 400
            ? failure.message
            : failure instanceof ApiError && failure.status === 403
              ? 'Only support team leads and admins can change the status message.'
              : 'That didn’t work. Check your connection and try again.',
      );
      if (failure instanceof ApiError && failure.status === 409) {
        pending.current = null;
        setConfirm(null);
        void load();
      }
    } finally {
      setBusy(false);
    }
  }

  if (loadError)
    return (
      <section className="lv-sp-replies-page" aria-label="Status message">
        <div className="lv-sp-thread-state" role="alert">
          {loadError}{' '}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      </section>
    );
  if (!data)
    return (
      <section className="lv-sp-replies-page" aria-label="Status message">
        <p className="lv-sp-check-muted" role="status">
          Loading the status message…
        </p>
      </section>
    );

  return (
    <section
      className="lv-sp-replies-page lv-sp-sm"
      aria-label="Status message"
    >
      <div className="lv-sp-replies-head">
        <p>
          A short message at the top of every page on the website and in the
          app. Use it when something affects many buyers. It ends by itself;
          take it down sooner when the problem is fixed. If the whole server is
          down, buyers can’t see it, so use email and social media too.
        </p>
      </div>

      <div className="lv-sp-sm-now">
        <h2>Showing now</h2>
        {data.notice ? (
          <>
            <Preview message={data.notice.message} tone={data.notice.tone} />
            <p className="lv-sp-check-muted">
              Until {until(data.notice.endsAt)}.
            </p>
            {data.canEdit && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setConfirm('clear');
                }}
              >
                Take it down now
              </Button>
            )}
          </>
        ) : (
          <p className="lv-sp-check-muted">
            No message is showing. Buyers see the site as normal.
          </p>
        )}
      </div>

      {data.canEdit ? (
        <form
          className="lv-sp-form lv-sp-sm-form"
          aria-label="New status message"
          onSubmit={(e) => {
            e.preventDefault();
            if (!check.success) return;
            setError('');
            setConfirm('show');
          }}
        >
          <h2>{data.notice ? 'Replace it' : 'Show a message'}</h2>
          <div
            className="lv-sp-sm-presets"
            role="group"
            aria-label="Ready messages"
          >
            {serviceNoticePresets.map((p) => (
              <button
                key={p.label}
                type="button"
                className="lv-sp-chip"
                onClick={() => {
                  setMessage(p.message);
                  setTone(p.tone);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Textarea
            label="Message"
            rows={3}
            maxLength={SERVICE_NOTICE_MAX}
            value={message}
            hint={
              problem ||
              `${message.trim().length} of ${SERVICE_NOTICE_MAX} characters. Plain words only, no links.`
            }
            aria-invalid={problem ? true : undefined}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="lv-sp-sm-row">
            <Select
              label="Look"
              value={tone}
              onChange={(e) => setTone(e.target.value as ServiceNoticeTone)}
            >
              <option value="warning">Warning (yellow)</option>
              <option value="info">Information (indigo)</option>
            </Select>
            <Select
              label="Show for"
              value={String(hours)}
              onChange={(e) => setHours(Number(e.target.value))}
            >
              {serviceNoticeHours.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </Select>
          </div>
          {check.success && (
            <div className="lv-sp-sm-preview">
              <p className="lv-sp-check-muted">Preview</p>
              <Preview message={check.data} tone={tone} />
            </div>
          )}
          <Button type="submit" disabled={!check.success || busy}>
            {data.notice ? 'Review and replace' : 'Review and show'}
          </Button>
        </form>
      ) : (
        <p className="lv-sp-check-muted">
          Support team leads and admins can change the status message.
        </p>
      )}
      {error && !confirm && (
        <p className="lv-sp-error" role="alert">
          {error}
        </p>
      )}

      <Dialog
        open={confirm !== null}
        onClose={() => !busy && setConfirm(null)}
        title={
          confirm === 'clear'
            ? 'Take the status message down?'
            : 'Show this to every buyer?'
        }
      >
        <div className="lv-sp-form">
          {confirm === 'show' && check.success ? (
            <>
              <Preview message={check.data} tone={tone} />
              <p>
                It shows on every page of the website and in the app for{' '}
                {hourLabel(hours)}
                {data.notice ? ', in place of the current message' : ''}.
              </p>
            </>
          ) : (
            <p>Buyers stop seeing it within a minute.</p>
          )}
          {error && (
            <p className="lv-sp-error" role="alert">
              {error}
            </p>
          )}
          <Button busy={busy} onClick={() => void save(confirm ?? 'show')}>
            {confirm === 'clear' ? 'Take it down' : 'Show to buyers'}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setConfirm(null)}
          >
            Cancel
          </Button>
        </div>
      </Dialog>
    </section>
  );
}
