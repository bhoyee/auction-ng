'use client';
import { useMemo, useRef, useState } from 'react';
import {
  emailPlaceholderLabels,
  staffEmailPlaceholders,
  type EmailTemplate,
} from '@auction-ng/shared';
import { createBuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { createEmailGroupsClient } from '@auction-ng/api-client/email-groups';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Textarea } from '@auction-ng/ui/web/textarea';
import { Toast } from '@auction-ng/ui/web/toast';
import { fieldErrors, LoadState, useBatchLoad } from '../batches/batch-ui';

/**
 * Settings › Email templates (owner brief, 2026-12-01): the templates staff
 * start from when they email one buyer, and (2026-12-02) group email
 * templates and when a group email needs approval.
 */
export function EmailTemplatesSettings({
  apiUrl,
  accessToken,
  deviceId,
  online,
  canApprove = false,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
  canApprove?: boolean;
}) {
  const client = useMemo(
    () => createBuyersAdminClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [audience, setAudience] = useState<'buyer' | 'group'>('buyer');
  const forGroups = audience === 'group';
  const list = useBatchLoad(
    () => client.templates(forGroups),
    [client, forGroups],
  );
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
            {forGroups
              ? 'Staff start from these when they email a group. {{firstName}} becomes each buyer’s first name.'
              : 'Staff start from these when they email one buyer. Use details like {{firstName}} or {{invoiceNumber}}; they are filled in when an invoice is linked.'}
          </p>
        </div>
        <div className="lv-setup-head-actions">
          <Button disabled={!online} onClick={() => setEditing('new')}>
            Add template
          </Button>
        </div>
      </header>
      <nav className="lv-setup-tabs lv-buyer-tabs" aria-label="Template type">
        {(
          [
            ['buyer', 'Email one buyer'],
            ['group', 'Email a group'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-current={audience === value ? 'page' : undefined}
            onClick={() => {
              setAudience(value);
              setEditing(undefined);
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {forGroups && (
        <GroupApprovalSetting
          apiUrl={apiUrl}
          accessToken={accessToken}
          deviceId={deviceId}
          online={online}
          canEdit={canApprove}
          onSaved={setNotice}
        />
      )}
      {editing && (
        <TemplateForm
          key={editing === 'new' ? 'new' : editing.id + editing.revision}
          template={editing === 'new' ? undefined : editing}
          forGroups={forGroups}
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
                  <small>
                    {t.forGroups
                      ? (t.kind === 'news'
                          ? 'News and offers'
                          : 'Service update') + ' · '
                      : ''}
                    {t.subject}
                  </small>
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
  forGroups,
  client,
  online,
  onCancel,
  onSaved,
}: {
  template?: EmailTemplate;
  forGroups: boolean;
  client: ReturnType<typeof createBuyersAdminClient>;
  online: boolean;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [kind, setKind] = useState<'service' | 'news'>(
    template?.kind ?? 'service',
  );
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
        forGroups,
        kind: forGroups ? kind : 'service',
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
      <h2>
        {template
          ? `Edit “${template.name}”`
          : forGroups
            ? 'Add a group email template'
            : 'Add a template'}
      </h2>
      {forGroups && (
        <fieldset className="lv-group-kinds">
          <legend>What kind of email is it?</legend>
          {(
            [
              ['service', 'Service update', 'Goes to everyone in the group.'],
              ['news', 'News and offers', 'Skips buyers who said no.'],
            ] as const
          ).map(([value, title, text]) => (
            <label key={value} data-on={kind === value || undefined}>
              <input
                type="radio"
                name="template-kind"
                checked={kind === value}
                onChange={() => setKind(value)}
              />
              <span>
                <b>{title}</b>
                <small>{text}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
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

/** When a group email needs another admin's approval (2026-12-02). */
function GroupApprovalSetting({
  apiUrl,
  accessToken,
  deviceId,
  online,
  canEdit,
  onSaved,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
  canEdit: boolean;
  onSaved: (message: string) => void;
}) {
  const client = useMemo(
    () => createEmailGroupsClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const current = useBatchLoad(() => client.settings(), [client]);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!current.data)
    return <LoadState error={current.error} onRetry={current.reload} rows />;
  const shown = value || String(current.data.approvalOver);
  const number = Number(shown);
  const valid = Number.isInteger(number) && number >= 1 && number <= 1_000_000;
  return (
    <section className="lv-setup-card lv-buyer-dialog" aria-label="Approval">
      <h2>Approval for big groups</h2>
      <p className="lv-buyer-hint">
        A group email to more than{' '}
        <b>{current.data.approvalOver.toLocaleString('en-NG')} buyers</b> needs
        approval from another admin before it sends.
        {current.data.updatedBy
          ? ` Last changed by ${current.data.updatedBy}.`
          : ''}
      </p>
      {canEdit ? (
        <form
          className="lv-group-save"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setErrors({});
            client
              .saveSettings(number, reason)
              .then((r) => {
                setValue('');
                setReason('');
                current.reload();
                onSaved(r.message);
              })
              .catch((failure: unknown) => setErrors(fieldErrors(failure)))
              .finally(() => setBusy(false));
          }}
        >
          <Input
            label="Needs approval when it goes to more than"
            type="text"
            inputMode="numeric"
            value={shown}
            error={errors.approvalOver}
            onChange={(e) =>
              setValue(e.target.value.replace(/\D/g, '').slice(0, 7))
            }
          />
          <Input
            label="Why the change?"
            value={reason}
            maxLength={500}
            error={errors.reason ?? errors.form}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            busy={busy}
            disabled={
              !online ||
              !valid ||
              reason.trim().length < 5 ||
              number === current.data.approvalOver
            }
          >
            Save limit
          </Button>
        </form>
      ) : (
        <p className="lv-buyer-hint">
          Only admins who approve group emails can change this.
        </p>
      )}
    </section>
  );
}
