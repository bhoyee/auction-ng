'use client';
import { useMemo, useRef, useState } from 'react';
import {
  emailPlaceholderLabels,
  staffEmailPlaceholders,
  type EmailTemplate,
} from '@auction-ng/shared';
import { createBuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { Toast } from '@auction-ng/ui/web/toast';
import { fieldErrors, LoadState, useBatchLoad } from '../batches/batch-ui';

/**
 * Settings › Email templates (owner brief, 2026-12-01): the templates staff
 * start from when they email one buyer.
 */
export function EmailTemplatesSettings({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
}) {
  const client = useMemo(
    () => createBuyersAdminClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const list = useBatchLoad(() => client.templates(), [client]);
  const [editing, setEditing] = useState<EmailTemplate | 'new'>();
  const [notice, setNotice] = useState('');
  const items = list.data?.items ?? [];
  return (
    <section className="lv-buyers" aria-labelledby="lv-templates-title">
      {notice && (
        <Toast tone="success" onClose={() => setNotice('')}>
          {notice}
        </Toast>
      )}
      <header className="lv-setup-head">
        <div>
          <p className="lv-setup-eyebrow">Settings</p>
          <h1 id="lv-templates-title">Email templates</h1>
          <p className="lv-buyers-note">
            Staff start from these when they email one buyer. Use details like{' '}
            {'{{firstName}}'} or {'{{invoiceNumber}}'}; they are filled in when
            an invoice is linked.
          </p>
        </div>
        <div className="lv-setup-head-actions">
          <Button disabled={!online} onClick={() => setEditing('new')}>
            Add template
          </Button>
        </div>
      </header>
      {editing && (
        <TemplateForm
          key={editing === 'new' ? 'new' : editing.id + editing.revision}
          template={editing === 'new' ? undefined : editing}
          client={client}
          online={online}
          onCancel={() => setEditing(undefined)}
          onSaved={(message) => {
            setEditing(undefined);
            setNotice(message);
            list.reload();
          }}
        />
      )}
      <section className="lv-setup-card lv-setup-card--flush">
        {!list.data ? (
          <LoadState error={list.error} onRetry={list.reload} rows />
        ) : !items.length ? (
          <p className="lv-buyer-empty">
            No templates yet. Add one so staff can send common emails quickly.
          </p>
        ) : (
          <ul className="lv-template-list">
            {items.map((t) => (
              <li key={t.id}>
                <div>
                  <strong>{t.name}</strong>
                  <small>{t.subject}</small>
                  <small>
                    Last changed{' '}
                    {new Intl.DateTimeFormat('en-GB', {
                      timeZone: 'Africa/Lagos',
                      dateStyle: 'medium',
                    }).format(new Date(t.updatedAt))}
                    {t.updatedBy ? ` by ${t.updatedBy}` : ''}
                  </small>
                </div>
                <div className="lv-buyer-actions">
                  <Button
                    variant="secondary"
                    size="small"
                    disabled={!online}
                    onClick={() => setEditing(t)}
                  >
                    Edit
                  </Button>
                  <RemoveButton
                    template={t}
                    client={client}
                    online={online}
                    onDone={(message) => {
                      setNotice(message);
                      list.reload();
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function TemplateForm({
  template,
  client,
  online,
  onCancel,
  onSaved,
}: {
  template?: EmailTemplate;
  client: ReturnType<typeof createBuyersAdminClient>;
  online: boolean;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const key = useRef(crypto.randomUUID());
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await client.saveTemplate({
        idempotencyKey: key.current,
        ...(template
          ? { id: template.id, expectedRevision: template.revision }
          : {}),
        name,
        subject,
        body,
      });
      onSaved(template ? 'Template saved.' : 'Template added.');
    } catch (failure) {
      setErrors(fieldErrors(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="lv-setup-card lv-buyer-dialog"
      onSubmit={(e) => void save(e)}
    >
      <h2>{template ? `Edit “${template.name}”` : 'Add a template'}</h2>
      <Input
        label="Name"
        hint="Shown to staff as a chip, for example “Ready for pickup”."
        value={name}
        maxLength={60}
        error={errors.name}
        onChange={(e) => setName(e.target.value)}
      />
      <Input
        label="Subject"
        value={subject}
        maxLength={150}
        error={errors.subject}
        onChange={(e) => setSubject(e.target.value)}
      />
      <Textarea
        label="Message"
        hint={
          'Blank line for a new paragraph, **bold**, *italic*, “- ” for a list. Details: ' +
          staffEmailPlaceholders
            .map((p) => `{{${p}}} (${emailPlaceholderLabels[p]})`)
            .join(', ')
        }
        value={body}
        rows={8}
        maxLength={5000}
        onChange={(e) => setBody(e.target.value)}
      />
      {(errors.body || errors.form || errors.expectedRevision) && (
        <p className="agn-field-error" role="alert">
          {errors.body ?? errors.form ?? errors.expectedRevision}
        </p>
      )}
      <div className="lv-buyer-dialog-actions">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          busy={busy}
          disabled={
            !online || name.trim().length < 2 || !subject.trim() || !body.trim()
          }
        >
          {template ? 'Save template' : 'Add template'}
        </Button>
      </div>
    </form>
  );
}

function RemoveButton({
  template,
  client,
  online,
  onDone,
}: {
  template: EmailTemplate;
  client: ReturnType<typeof createBuyersAdminClient>;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!asking)
    return (
      <Button
        variant="ghost"
        size="small"
        disabled={!online}
        onClick={() => setAsking(true)}
      >
        Remove
      </Button>
    );
  return (
    <span className="lv-template-confirm">
      <Button
        variant="danger"
        size="small"
        busy={busy}
        disabled={!online}
        onClick={() => {
          setBusy(true);
          setError('');
          client
            .removeTemplate({
              idempotencyKey: crypto.randomUUID(),
              id: template.id,
              expectedRevision: template.revision,
            })
            .then((r) => onDone(r.message))
            .catch((failure: unknown) =>
              setError(
                Object.values(fieldErrors(failure))[0] ?? 'Not removed.',
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        Remove “{template.name}”
      </Button>
      <Button variant="ghost" size="small" onClick={() => setAsking(false)}>
        Keep
      </Button>
      {error && (
        <span className="agn-field-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
