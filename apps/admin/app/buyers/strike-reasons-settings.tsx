'use client';
import { useMemo, useRef, useState } from 'react';
import type { StrikeReasonOption } from '@auction-ng/shared';
import { createBuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Toast } from '@auction-ng/ui/web/toast';
import { fieldErrors, LoadState, useBatchLoad } from '../batches/batch-ui';

/**
 * Fees and rules › Strike reasons (owner, 2026-12-02): the reasons staff pick
 * when they give a buyer a strike. "Other" always stays.
 */
export function StrikeReasonsSettings({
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
  const list = useBatchLoad(() => client.strikeReasons(true), [client]);
  const [notice, setNotice] = useState('');
  const done = (message: string) => {
    setNotice(message);
    list.reload();
  };
  const active = (list.data?.items ?? []).filter((r) => !r.archived);
  const removed = (list.data?.items ?? []).filter((r) => r.archived);
  return (
    <section
      className="lv-setup-card lv-strike-reasons"
      aria-labelledby="lv-strike-reasons-title"
    >
      {notice && (
        <Toast tone="success" onClose={() => setNotice('')}>
          {notice}
        </Toast>
      )}
      <h2 id="lv-strike-reasons-title">Strike reasons</h2>
      <p className="lv-buyer-hint">
        Staff pick one of these when they give a buyer a strike. Three active
        strikes suspend bidding. Removing a reason keeps it on strikes already
        given.
      </p>
      {!list.data ? (
        <LoadState error={list.error} onRetry={list.reload} rows />
      ) : (
        <ul className="lv-template-list">
          {active.map((r) => (
            <ReasonRow
              key={r.code + r.label}
              reason={r}
              client={client}
              online={online}
              onDone={done}
            />
          ))}
        </ul>
      )}
      <AddReason client={client} online={online} onDone={done} />
      {removed.length > 0 && (
        <p className="lv-buyer-hint">
          Removed: {removed.map((r) => r.label).join(', ')}.{' '}
          {removed.map((r) => (
            <button
              key={r.code}
              type="button"
              className="lv-buyer-link"
              disabled={!online}
              onClick={() =>
                void client
                  .saveStrikeReason({
                    idempotencyKey: crypto.randomUUID(),
                    code: r.code,
                    label: r.label,
                  })
                  .then(() => done(`“${r.label}” is back on the list.`))
              }
            >
              Bring back “{r.label}”{' '}
            </button>
          ))}
        </p>
      )}
    </section>
  );
}

function ReasonRow({
  reason,
  client,
  online,
  onDone,
}: {
  reason: StrikeReasonOption;
  client: ReturnType<typeof createBuyersAdminClient>;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(reason.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  const fixed = reason.code === 'other';
  async function run(work: () => Promise<{ message: string }>) {
    setBusy(true);
    setError('');
    try {
      onDone((await work()).message);
    } catch (failure) {
      setError(Object.values(fieldErrors(failure))[0] ?? 'Not saved.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <li>
      {editing ? (
        <form
          className="lv-group-save"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() =>
              client.saveStrikeReason({
                idempotencyKey: key.current,
                code: reason.code,
                label,
              }),
            );
          }}
        >
          <Input
            label="Reason"
            value={label}
            maxLength={60}
            error={error}
            onChange={(e) => setLabel(e.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            size="small"
            busy={busy}
            disabled={!online || label.trim().length < 2}
          >
            Save
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="small"
            onClick={() => setEditing(false)}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <div>
            <strong>{reason.label}</strong>
            {fixed && <small>Always on the list</small>}
            {error && (
              <small className="agn-field-error" role="alert">
                {error}
              </small>
            )}
          </div>
          <div className="lv-buyer-actions">
            <Button
              variant="secondary"
              size="small"
              disabled={!online}
              onClick={() => setEditing(true)}
            >
              Rename
            </Button>
            {!fixed && (
              <Button
                variant="ghost"
                size="small"
                busy={busy}
                disabled={!online}
                onClick={() =>
                  void run(() => client.removeStrikeReason(reason.code))
                }
              >
                Remove
              </Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}

function AddReason({
  client,
  online,
  onDone,
}: {
  client: ReturnType<typeof createBuyersAdminClient>;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  return (
    <form
      className="lv-group-save"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        client
          .saveStrikeReason({ idempotencyKey: key.current, label })
          .then((r) => {
            key.current = crypto.randomUUID();
            setLabel('');
            onDone(r.message);
          })
          .catch((failure: unknown) =>
            setError(Object.values(fieldErrors(failure))[0] ?? 'Not saved.'),
          )
          .finally(() => setBusy(false));
      }}
    >
      <Input
        label="Add a reason"
        placeholder="For example: Threatened another buyer"
        value={label}
        maxLength={60}
        error={error}
        onChange={(e) => setLabel(e.target.value)}
      />
      <Button
        type="submit"
        variant="secondary"
        busy={busy}
        disabled={!online || label.trim().length < 2}
      >
        Add reason
      </Button>
    </form>
  );
}
