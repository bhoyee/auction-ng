'use client';
import { useEffect, useRef, useState } from 'react';
import {
  emailPlaceholderLabels,
  staffEmailPlaceholders,
  type BuyerDetail,
  type BuyerEmailLinkOptions,
  type BuyerEmailPreview,
  type EmailTemplate,
} from '@auction-ng/shared';
import type { BuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { fieldErrors } from '../batches/batch-ui';

const MESSAGE_ID = 'lv-send-email-message';

/** Send email to one buyer (owner brief, 2026-12-01). Always a service email. */
export function SendEmailDialog({
  open,
  b,
  client,
  online,
  onClose,
  onSent,
}: {
  open: boolean;
  b: BuyerDetail;
  client: BuyersAdminClient;
  online: boolean;
  onClose: () => void;
  onSent: (message: string) => void;
}) {
  const [templates, setTemplates] = useState<EmailTemplate[]>();
  const [links, setLinks] = useState<BuyerEmailLinkOptions>();
  const [templateId, setTemplateId] = useState<string>('own');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<BuyerEmailPreview>();
  const [previewError, setPreviewError] = useState('');
  const [busy, setBusy] = useState<'send' | 'test'>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const sendKey = useRef(crypto.randomUUID());
  const testKey = useRef(crypto.randomUUID());

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setNote('');
    sendKey.current = crypto.randomUUID();
    void client
      .templates()
      .then((r) => setTemplates(r.items))
      .catch(() => setTemplates([]));
    void client
      .emailLinks(b.id)
      .then(setLinks)
      .catch(() => setLinks({ invoices: [], lots: [] }));
  }, [open, client, b.id]);

  const parsedLink = link
    ? {
        kind: link.startsWith('invoice:')
          ? ('invoice' as const)
          : ('lot' as const),
        id: link.slice(link.indexOf(':') + 1),
      }
    : undefined;

  // The preview is rendered by the API, so it is exactly what the buyer gets.
  useEffect(() => {
    if (!open || !subject.trim() || !message.trim()) {
      setPreview(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      client
        .previewEmail(b.id, {
          subject,
          message,
          ...(parsedLink ? { link: parsedLink } : {}),
          ...(templateId !== 'own' ? { templateId } : {}),
        })
        .then((value) => {
          if (!active) return;
          setPreview(value);
          setPreviewError('');
        })
        .catch(() => active && setPreviewError('The preview couldn’t load.'));
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, client, b.id, subject, message, link, templateId]);

  function choose(id: string) {
    setTemplateId(id);
    const t = templates?.find((x) => x.id === id);
    setSubject(t ? t.subject : '');
    setMessage(t ? t.body : '');
    sendKey.current = crypto.randomUUID();
  }
  /** Wraps the selection (or inserts) in the editor's simple markup. */
  function insert(before: string, after = '', fallback = '') {
    const el = document.getElementById(
      MESSAGE_ID,
    ) as HTMLTextAreaElement | null;
    const start = el?.selectionStart ?? message.length;
    const end = el?.selectionEnd ?? message.length;
    const chosen = message.slice(start, end) || fallback;
    const next =
      message.slice(0, start) + before + chosen + after + message.slice(end);
    setMessage(next);
    setTimeout(() => {
      el?.focus();
      const at = start + before.length + chosen.length + after.length;
      el?.setSelectionRange(at, at);
    }, 0);
  }
  async function submit(test: boolean) {
    setBusy(test ? 'test' : 'send');
    setErrors({});
    setNote('');
    try {
      const r = await client.sendEmail(b.id, {
        idempotencyKey: test ? testKey.current : sendKey.current,
        subject,
        message,
        test,
        ...(parsedLink ? { link: parsedLink } : {}),
        ...(templateId !== 'own' ? { templateId } : {}),
      });
      if (test) {
        testKey.current = crypto.randomUUID();
        setNote(r.message);
      } else onSent(r.message);
    } catch (failure) {
      setErrors(fieldErrors(failure));
    } finally {
      setBusy(undefined);
    }
  }

  const reachable = b.emailStatus === 'ok' && !!b.email;
  const missing = preview?.missing ?? [];
  const ready = !!subject.trim() && !!message.trim() && !missing.length;
  const firstName = b.name.trim().split(/\s+/)[0] ?? b.name;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Email ${b.name}`}
      className="lv-send-email"
    >
      <div className="lv-send-email-grid">
        <form
          className="lv-send-email-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(false);
          }}
        >
          <div className="lv-send-email-to">
            <span className="lv-buyer-avatar" aria-hidden="true">
              {b.initials}
            </span>
            <div>
              <strong>{b.name}</strong>
              <small>
                {preview?.to ?? b.email ?? 'No email address'} ·{' '}
                {reachable ? (
                  b.verified.email ? (
                    'verified'
                  ) : (
                    'not verified'
                  )
                ) : (
                  <span className="lv-buyer-bad">not reachable</span>
                )}
              </small>
            </div>
          </div>

          <fieldset className="lv-send-email-chips">
            <legend>Start from a template</legend>
            {(templates ?? []).map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={templateId === t.id}
                onClick={() => choose(t.id)}
              >
                {t.name}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={templateId === 'own'}
              onClick={() => choose('own')}
            >
              Write my own
            </button>
          </fieldset>

          <Input
            label="Subject"
            value={subject}
            maxLength={150}
            hint={`${subject.length} of 150 characters`}
            error={errors.subject}
            onChange={(e) => setSubject(e.target.value)}
          />

          <div className="agn-field">
            <label htmlFor={MESSAGE_ID}>Message</label>
            <div className="lv-send-email-editor">
              <div
                className="lv-send-email-tools"
                role="toolbar"
                aria-label="Formatting"
              >
                <button
                  type="button"
                  onClick={() => insert('**', '**', 'bold text')}
                >
                  <b>B</b>
                </button>
                <button
                  type="button"
                  onClick={() => insert('*', '*', 'italic text')}
                >
                  <i>I</i>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    insert('[', '](https://giddydeal.ng)', 'link text')
                  }
                >
                  Link
                </button>
                <button
                  type="button"
                  onClick={() => insert('\n- ', '', 'item')}
                >
                  List
                </button>
                <select
                  aria-label="Insert a detail"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) insert(`{{${e.target.value}}}`);
                  }}
                >
                  <option value="">+ Insert detail</option>
                  {staffEmailPlaceholders.map((p) => (
                    <option key={p} value={p}>
                      {emailPlaceholderLabels[p]}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                id={MESSAGE_ID}
                className="agn-input agn-textarea lv-send-email-text"
                value={message}
                maxLength={5000}
                rows={8}
                aria-invalid={Boolean(errors.message)}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
            {errors.message && (
              <p className="agn-field-error" role="alert">
                {errors.message}
              </p>
            )}
          </div>

          <Select
            label="Link to"
            value={link}
            error={errors.link}
            onChange={(e) => setLink(e.target.value)}
          >
            <option value="">Nothing (no button)</option>
            {links?.invoices.length ? (
              <optgroup label="Invoices (adds a “View invoice” button)">
                {links.invoices.map((i) => (
                  <option key={i.id} value={'invoice:' + i.id}>
                    {i.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {links?.lots.length ? (
              <optgroup label="Lots they bid on (adds a “View lot” button)">
                {links.lots.map((l) => (
                  <option key={l.id} value={'lot:' + l.id}>
                    {l.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>

          {missing.length > 0 && (
            <p className="lv-send-email-missing" role="status">
              Still to fill:{' '}
              {missing.map((m) => emailPlaceholderLabels[m]).join(', ')}.
              {link.startsWith('invoice:')
                ? ' This invoice doesn’t have it yet; remove it from the message.'
                : ' Link an invoice to fill invoice details, or remove them.'}
            </p>
          )}
          <p className="lv-buyer-hint">
            It’s a service email, so it always sends. Replies go to the support
            inbox. A copy is saved on {firstName}’s page under Emails.
          </p>
          {note && (
            <p className="lv-send-email-ok" role="status">
              {note}
            </p>
          )}
          {errors.form && (
            <p className="agn-field-error" role="alert">
              {errors.form}
            </p>
          )}
          <div className="lv-buyer-dialog-actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              busy={busy === 'test'}
              disabled={!online || !ready || !!busy}
              onClick={() => void submit(true)}
            >
              Send test to me
            </Button>
            <Button
              type="submit"
              busy={busy === 'send'}
              disabled={!online || !ready || !reachable || !!busy}
            >
              Send email
            </Button>
          </div>
        </form>

        <section className="lv-send-email-preview" aria-label="Preview">
          <p className="lv-buyer-hint">What {firstName} gets in their inbox</p>
          {preview ? (
            <>
              <p className="lv-send-email-subject">{preview.subject}</p>
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={preview.html}
                className="lv-send-email-frame"
              />
            </>
          ) : (
            <p className="lv-buyer-empty">
              {previewError ||
                'Pick a template or write a subject and message to see it here.'}
            </p>
          )}
        </section>
      </div>
    </Dialog>
  );
}

/** One email exactly as the buyer got it (Emails tab). */
export function EmailViewDialog({
  buyerId,
  emailId,
  client,
  onClose,
}: {
  buyerId: string;
  emailId: string | undefined;
  client: BuyersAdminClient;
  onClose: () => void;
}) {
  const [data, setData] =
    useState<Awaited<ReturnType<BuyersAdminClient['viewEmail']>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    setData(undefined);
    setError('');
    if (!emailId) return;
    let active = true;
    client
      .viewEmail(buyerId, emailId)
      .then((v) => active && setData(v))
      .catch((failure: unknown) => {
        if (active)
          setError(
            Object.values(fieldErrors(failure))[0] ??
              'This email couldn’t be shown.',
          );
      });
    return () => {
      active = false;
    };
  }, [client, buyerId, emailId]);
  return (
    <Dialog
      open={!!emailId}
      onClose={onClose}
      title={data?.subject ?? 'Email'}
      className="lv-send-email"
    >
      {data ? (
        <div className="lv-send-email-view">
          <p className="lv-buyer-hint">
            {data.kind === 'news' ? 'News and offers' : 'Service'} · sent by{' '}
            {data.sentBy ?? 'the system'} ·{' '}
            {new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Africa/Lagos',
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(new Date(data.createdAt))}{' '}
            · {data.status}
          </p>
          <iframe
            title="Email as sent"
            sandbox=""
            srcDoc={data.html}
            className="lv-send-email-frame"
          />
        </div>
      ) : (
        <p className="lv-buyer-empty">{error || 'Loading…'}</p>
      )}
    </Dialog>
  );
}
