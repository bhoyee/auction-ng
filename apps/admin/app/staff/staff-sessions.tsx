'use client';
import { useEffect, useState } from 'react';
import type { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { ApiError } from '@auction-ng/api-client/auth';
import type { StaffSessionRow } from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { StaffMessage } from '@auction-ng/ui/web/staff-dashboard-view';

type Client = ReturnType<typeof createStaffAdminClient>;
const when = new Intl.DateTimeFormat('en-NG', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** "Active sessions" tab: every staff sign-in that is live right now. */
export function StaffSessions({
  client,
  online,
  onOpenMember,
}: {
  client: Client;
  online: boolean;
  onOpenMember: (userId: string) => void;
}) {
  const [items, setItems] = useState<StaffSessionRow[]>(),
    [next, setNext] = useState<string | null>(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [target, setTarget] = useState<StaffSessionRow>(),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [actionError, setActionError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    client
      .staffSessions()
      .then((page) => {
        if (!active) return;
        setItems(page.items);
        setNext(page.nextCursor);
      })
      .catch(() => {
        if (active)
          setError(
            'We couldn’t load sign-ins. Check your connection and try again.',
          );
      });
    return () => {
      active = false;
    };
  }, [client, reload]);

  async function more() {
    if (!next) return;
    try {
      const page = await client.staffSessions(next);
      setItems((old) => [...(old ?? []), ...page.items]);
      setNext(page.nextCursor);
    } catch {
      setError('We couldn’t load more sign-ins. Try again.');
    }
  }
  async function signOut() {
    if (!target || busy) return;
    if (reason.trim().length < 5) {
      setActionError('Add a short reason (at least 5 characters) for the log.');
      return;
    }
    setBusy(true);
    setActionError('');
    try {
      const result = await client.staffMemberAction({
        idempotencyKey: crypto.randomUUID(),
        reason: reason.trim(),
        id: target.userId,
        action: 'sign-out',
        sessionId: target.id,
      });
      setNotice(`${target.name}: ${result.message}`);
      setTarget(undefined);
      setReason('');
      setReload((v) => v + 1);
    } catch (cause) {
      setActionError(
        cause instanceof ApiError && cause.status === 403
          ? 'Only an admin can sign this person out.'
          : 'That didn’t work. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="lv-staff-sessions" aria-label="Active sessions">
      {notice && <StaffMessage tone="success">{notice}</StaffMessage>}
      {error && (
        <StaffMessage>
          {error}{' '}
          <button
            type="button"
            className="lv-buyer-link"
            onClick={() => setReload((v) => v + 1)}
          >
            Try again
          </button>
        </StaffMessage>
      )}
      {!items && !error ? (
        <section className="lv-staff-panel" role="status">
          Loading sign-ins…
        </section>
      ) : items?.length === 0 ? (
        <section className="lv-staff-panel lv-staff-empty">
          <h3>Nobody is signed in right now</h3>
          <p>Staff sign-ins show here while they’re active.</p>
        </section>
      ) : (
        items && (
          <div className="lv-staff-table-wrap">
            <table className="lv-staff-table lv-staff-session-table">
              <thead>
                <tr>
                  <th>Staff member</th>
                  <th>Device</th>
                  <th>Signed in (WAT)</th>
                  <th>Last active (WAT)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <button
                        type="button"
                        className="lv-buyer-link lv-buyer-strong"
                        onClick={() => onOpenMember(s.userId)}
                      >
                        {s.name}
                      </button>
                    </td>
                    <td>
                      {s.device}
                      <small className="lv-staff-member-sub">{s.address}</small>
                    </td>
                    <td data-label="Signed in">
                      {when.format(new Date(s.signedInAt))}
                    </td>
                    <td data-label="Last active">
                      {when.format(new Date(s.lastActiveAt))}
                    </td>
                    <td>
                      {s.current ? (
                        <span className="lv-staff-member-chip">
                          This device
                        </span>
                      ) : (
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={!online}
                          onClick={() => setTarget(s)}
                        >
                          Sign out
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {next && (
        <Button variant="secondary" onClick={() => void more()}>
          Show more
        </Button>
      )}
      <Dialog
        open={!!target}
        title={target ? `Sign ${target.name} out of ${target.device}` : ''}
        onClose={() => {
          if (busy) return;
          setTarget(undefined);
          setReason('');
          setActionError('');
        }}
      >
        <form
          className="lv-staff-member-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void signOut();
          }}
        >
          <p>
            They’re signed out on this device straight away and must sign in
            again to use it.
          </p>
          <Input
            label="Reason (saved in the activity log)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. shared computer left signed in"
            required
          />
          {actionError && (
            <p className="agn-field-error" role="alert">
              {actionError}
            </p>
          )}
          <div className="lv-buyer-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setTarget(undefined)}
            >
              Cancel
            </Button>
            <Button type="submit" busy={busy} disabled={!online}>
              Sign out device
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
