'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  removalDate,
  type RecordRetention,
  type RecordRetentionDays,
} from '@auction-ng/shared';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Trash2 } from '@auction-ng/ui/web/icons';
import { LoadState, useBatchLoad } from '../batches/batch-ui';
import { useChange } from '../expenses/expense-ui';

// Deleted items (owner 2026-12-12): restorable for 30 or 60 days, then the
// nightly clean-up removes them permanently. Records with history stay.

type Credentials = { apiUrl: string; accessToken: string; deviceId: string };

const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** The days, read once per page; null while loading or if it can't be read. */
export function useRetentionDays({
  apiUrl,
  accessToken,
  deviceId,
}: Credentials) {
  const [days, setDays] = useState<RecordRetentionDays | null>(null);
  useEffect(() => {
    let live = true;
    createStaffAdminClient(apiUrl, { accessToken, deviceId })
      .recordRetention()
      .then((r) => live && setDays(r.days))
      .catch(() => live && setDays(null));
    return () => {
      live = false;
    };
  }, [apiUrl, accessToken, deviceId]);
  return days;
}

/** "Removed permanently on 14 Jan 2027" under a deleted item. */
export function RemovalNote({
  deletedAt,
  days,
}: {
  deletedAt: string;
  days: number | null;
}) {
  if (!days) return null;
  return (
    <small className="lv-removal-note">
      Removed permanently on {day.format(removalDate(deletedAt, days))}
    </small>
  );
}

/** Archived records › the setting, for people with records.purge. */
export function RecordRetentionCard({
  apiUrl,
  accessToken,
  deviceId,
  online,
}: Credentials & { online: boolean }) {
  const client = useMemo(
    () => createStaffAdminClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const setting = useBatchLoad(() => client.recordRetention(), [client]);
  const current: RecordRetention | undefined = setting.data;
  const [choice, setChoice] = useState<RecordRetentionDays | ''>('');
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState('');
  const change = useChange((message) => {
    setSaved(message);
    setChoice('');
    setReason('');
    setting.reload();
  });
  const next = choice || current?.days;
  const shortening = current?.days === 60 && next === 30 && current.dueAt30 > 0;
  return (
    <section
      className="agn-wallet-controls-panel lv-retention-card"
      aria-labelledby="record-retention-title"
    >
      <div className="agn-admin-heading">
        <div>
          <h2 id="record-retention-title">
            <Trash2 size={24} aria-hidden="true" />
            Deleted items
          </h2>
          <p>
            Deleted lots, lot setup items, inventory batches and roles can be
            restored until they are removed permanently. Anything with bids,
            payments, invoices or pickups is always kept.
          </p>
        </div>
      </div>
      {!current ? (
        <LoadState error={setting.error} onRetry={setting.reload} />
      ) : (
        <form
          className="agn-buyer-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!choice || choice === current.days) return;
            setSaved('');
            void change.run(async (key) => {
              const r = await client.saveRecordRetention({
                days: choice,
                expectedRevision: current.revision,
                reason: reason.trim(),
                idempotencyKey: key,
              });
              return {
                message: `Saved. Deleted items are now removed after ${r.days} days.`,
              };
            });
          }}
        >
          <p>
            Now: removed permanently <strong>{current.days} days</strong> after
            they are deleted
            {current.updatedBy && <> · last changed by {current.updatedBy}</>}
          </p>
          <Select
            label="Remove deleted items after"
            value={next}
            onChange={(e) => {
              setSaved('');
              setChoice(Number(e.target.value) === 60 ? 60 : 30);
            }}
          >
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
          </Select>
          {shortening && (
            <p className="lv-retention-warning" role="status">
              {current.dueAt30 === 1
                ? '1 deleted item is already 30 days old and'
                : `${current.dueAt30} deleted items are already 30 days old and`}{' '}
              will be removed tonight, unless restored first or kept for their
              sale history.
            </p>
          )}
          <Input
            label="Why are you changing it?"
            value={reason}
            maxLength={240}
            onChange={(e) => setReason(e.target.value)}
            error={change.errors.reason}
          />
          {change.errors.form && (
            <p className="agn-field-error" role="alert">
              {change.errors.form}
            </p>
          )}
          {saved && <p role="status">{saved}</p>}
          <Button
            type="submit"
            busy={change.busy}
            disabled={
              !online ||
              !choice ||
              choice === current.days ||
              reason.trim().length < 5
            }
          >
            Save
          </Button>
        </form>
      )}
    </section>
  );
}
