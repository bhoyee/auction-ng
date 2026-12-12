'use client';
import { useCallback, useEffect, useState } from 'react';
import type { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { ApiError } from '@auction-ng/api-client/auth';
import {
  STAFF_PERMISSION_GROUPS,
  staffActivityLabel,
  type StaffHubOptions,
  type StaffMember,
  type StaffMemberAction,
} from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { StaffMessage } from '@auction-ng/ui/web/staff-dashboard-view';
import { Check, Minus } from '@auction-ng/ui/web/icons';
import { StaffHubPicker } from './staff-hub-picker';

type Client = ReturnType<typeof createStaffAdminClient>;
type Pending = {
  action: StaffMemberAction['action'];
  sessionId?: string;
  device?: string;
};

const when = new Intl.DateTimeFormat('en-NG', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const day = new Intl.DateTimeFormat('en-NG', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toLocaleUpperCase('en-NG') ?? '')
    .join('');
const statusLabel: Record<StaffMember['status'], string> = {
  active: 'Active',
  invited: 'Invite sent',
  deactivated: 'Deactivated',
  suspended: 'Suspended',
};

function copyFor(p: Pending, name: string) {
  if (p.action === 'unlock')
    return {
      title: `Unlock ${name}`,
      body: 'They can sign in again straight away. The wrong-attempt count starts again.',
      button: 'Unlock account',
    };
  if (p.action === 'password-reset')
    return {
      title: `Send ${name} a reset link`,
      body: 'We’ll email them a link to choose a new password. It works once, for 30 minutes, and signs them out everywhere when used.',
      button: 'Send reset link',
    };
  return p.sessionId
    ? {
        title: `Sign out ${p.device ?? 'this device'}`,
        body: `${name} is signed out on this device straight away and must sign in again to use it.`,
        button: 'Sign out device',
      }
    : {
        title: `Sign ${name} out everywhere`,
        body: `${name} is signed out on every device straight away. Unsaved work in their open pages may be lost.`,
        button: 'Sign out everywhere',
      };
}

/**
 * The staff member page (staff and roles part 3b, 2026-12-12): who they are,
 * what their role lets them do, their account security, live sign-ins and
 * recent activity. Role, name and deactivation use the existing dialogs.
 */
export function StaffMemberPage({
  client,
  id,
  online,
  revision,
  canDeactivate,
  onBack,
  onChangeRole,
  onRename,
  onDeactivate,
  onOpenAudit,
}: {
  client: Client;
  id: string;
  online: boolean;
  /** Bumped by the dashboard after its own dialogs change this person. */
  revision: number;
  canDeactivate: boolean;
  onBack: () => void;
  onChangeRole: (member: StaffMember) => void;
  onRename: (member: StaffMember) => void;
  onDeactivate: (member: StaffMember) => void;
  /** Left out when the viewer can't open the audit log. */
  onOpenAudit?: (auditId: string) => void;
}) {
  const [member, setMember] = useState<StaffMember>(),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [pending, setPending] = useState<Pending>(),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [actionError, setActionError] = useState('');
  // Hubs dialog (staff part 4).
  const [hubsOpen, setHubsOpen] = useState(false),
    [hubIds, setHubIds] = useState<string[]>([]),
    [hubOptions, setHubOptions] = useState<StaffHubOptions>(),
    [hubReason, setHubReason] = useState(''),
    [hubBusy, setHubBusy] = useState(false),
    [hubError, setHubError] = useState(''),
    [hubKey, setHubKey] = useState('');
  const refresh = useCallback(() => setReload((v) => v + 1), []);
  useEffect(() => {
    let active = true;
    setError('');
    client
      .staffMember(id)
      .then((value) => {
        if (active) setMember(value);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof ApiError && cause.status === 404
            ? 'We couldn’t find this staff member. They may have been removed.'
            : 'We couldn’t load this staff member. Check your connection and try again.',
        );
      });
    return () => {
      active = false;
    };
  }, [client, id, reload, revision]);

  async function confirm() {
    if (!pending || busy) return;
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
        id,
        action: pending.action,
        ...(pending.sessionId ? { sessionId: pending.sessionId } : {}),
      });
      setNotice(result.message);
      setPending(undefined);
      setReason('');
      refresh();
    } catch (cause) {
      setActionError(
        cause instanceof ApiError && cause.status === 403
          ? 'Only an admin can change this account.'
          : cause instanceof ApiError && cause.status === 409
            ? 'This account changed or can’t take that action now. Close this and check the page.'
            : 'That didn’t work. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  function openHubs(current: StaffMember) {
    setHubIds(current.hubs.map((h) => h.id));
    setHubReason('');
    setHubError('');
    setHubKey(crypto.randomUUID());
    setHubsOpen(true);
    setHubOptions(undefined);
    client
      .staffHubOptions()
      .then(setHubOptions)
      .catch(() =>
        setHubError(
          'We couldn’t load the hubs. Check your connection and try again.',
        ),
      );
  }
  async function saveHubs() {
    if (hubBusy) return;
    if (hubReason.trim().length < 5) {
      setHubError('Add a short reason (at least 5 characters) for the log.');
      return;
    }
    if (hubOptions && !hubOptions.canGiveAllHubs && hubIds.length === 0) {
      setHubError('Pick at least one hub.');
      return;
    }
    setHubBusy(true);
    setHubError('');
    try {
      const result = await client.staffMemberHubs({
        idempotencyKey: hubKey,
        reason: hubReason.trim(),
        id,
        locationIds: hubIds,
      });
      setNotice(result.message);
      setHubsOpen(false);
      refresh();
    } catch (cause) {
      setHubError(
        cause instanceof ApiError && cause.status === 403
          ? 'You can only give hubs you’re assigned to yourself, and only staff who work across all hubs can give every hub.'
          : cause instanceof ApiError && cause.status === 409
            ? 'This account or one of the hubs changed. Close this and check the page.'
            : 'That didn’t work. Check your connection and try again.',
      );
    } finally {
      setHubBusy(false);
    }
  }

  const crumbs = (
    <nav className="lv-buyer-crumbs" aria-label="Breadcrumb">
      <a
        href="/?section=staff"
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          onBack();
        }}
      >
        Staff and roles
      </a>
      {member && (
        <>
          <span aria-hidden="true"> › </span>
          <span aria-current="page">{member.name}</span>
        </>
      )}
    </nav>
  );
  if (!member)
    return (
      <section className="lv-buyer-page" aria-label="Staff member">
        {crumbs}
        {error ? (
          <section className="lv-setup-card lv-buyer-panel">
            <StaffMessage>{error}</StaffMessage>
            <Button variant="secondary" onClick={refresh}>
              Try again
            </Button>
          </section>
        ) : (
          <section className="lv-setup-card lv-buyer-panel" role="status">
            Loading staff member…
          </section>
        )}
      </section>
    );

  const m = member;
  const manage = m.canManage && online;
  const first = m.name.split(/\s+/)[0] ?? m.name;
  const copy = pending ? copyFor(pending, first) : undefined;
  const work = m.handback.supportChats + m.handback.storageJobs;
  return (
    <section className="lv-buyer-page" aria-labelledby="lv-staff-member-name">
      {crumbs}
      {notice && (
        <StaffMessage tone="success">
          {notice}{' '}
          <button
            type="button"
            className="lv-buyer-link"
            onClick={() => setNotice('')}
          >
            Dismiss
          </button>
        </StaffMessage>
      )}
      {error && <StaffMessage>{error}</StaffMessage>}
      {!m.canManage && (
        <StaffMessage tone="warning">
          You can view this account, but only an admin can change it.
        </StaffMessage>
      )}
      <header className="lv-buyer-head">
        <span
          className="lv-buyer-avatar lv-buyer-avatar--large"
          aria-hidden="true"
        >
          {initials(m.name)}
        </span>
        <div className="lv-buyer-title">
          <h1 id="lv-staff-member-name">{m.name}</h1>
          <p className="lv-buyer-facts">
            <span
              className="lv-buyer-status"
              data-status={m.status === 'active' ? 'active' : 'suspended'}
            >
              {statusLabel[m.status]}
            </span>
            <span className="lv-buyer-plain">
              {m.role?.name ?? m.accountRole}
            </span>
            <span className="lv-buyer-break">{m.email}</span>
            <span>joined {day.format(new Date(m.joinedAt))}</span>
          </p>
        </div>
        {m.status !== 'deactivated' && m.status !== 'invited' && (
          <div className="lv-buyer-actions">
            <Button
              variant="secondary"
              disabled={!manage}
              onClick={() => setPending({ action: 'sign-out' })}
            >
              Sign out everywhere
            </Button>
            {canDeactivate && (
              <Button
                variant="secondary"
                className="lv-buyer-danger"
                disabled={!manage}
                onClick={() => onDeactivate(m)}
              >
                Deactivate
              </Button>
            )}
          </div>
        )}
      </header>

      <div className="lv-buyer-overview">
        <div className="lv-buyer-main">
          <section className="lv-setup-card lv-buyer-panel">
            <div className="lv-staff-member-head">
              <h2>Role</h2>
              <div className="lv-buyer-actions">
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!manage || m.status === 'deactivated'}
                  onClick={() => onRename(m)}
                >
                  Edit name
                </Button>
                <Button
                  size="small"
                  disabled={!manage || m.status === 'deactivated'}
                  onClick={() => onChangeRole(m)}
                >
                  Change role
                </Button>
              </div>
            </div>
            <p className="lv-buyer-hint">
              {m.role?.name ?? m.accountRole}. One role per person; changing it
              signs them out so the new access applies straight away.
            </p>
          </section>

          <section className="lv-setup-card lv-buyer-panel">
            <div className="lv-staff-member-head">
              <h2>Hubs</h2>
              {m.accountRole !== 'admin' && (
                <div className="lv-buyer-actions">
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={!manage || m.status === 'deactivated'}
                    onClick={() => openHubs(m)}
                  >
                    Edit hubs
                  </Button>
                </div>
              )}
            </div>
            {m.accountRole === 'admin' ? (
              <p className="lv-buyer-hint">
                Admins always work across all hubs.
              </p>
            ) : m.hubs.length === 0 ? (
              <p className="lv-buyer-hint">
                All hubs. {first} sees lots, batches, bins and pickups
                everywhere.
              </p>
            ) : (
              <>
                <ul className="lv-staff-hub-list" aria-label="Hubs">
                  {m.hubs.map((h) => (
                    <li key={h.id} className="lv-staff-member-chip">
                      {h.name}
                      {h.closed ? ' · closed' : ''}
                    </li>
                  ))}
                </ul>
                <p className="lv-buyer-hint">
                  {first} only sees lots, batches, bins and pickups at{' '}
                  {m.hubs.length === 1 ? 'this hub' : 'these hubs'}.
                </p>
              </>
            )}
          </section>

          <section className="lv-setup-card lv-buyer-panel">
            <h2>What {first} can do</h2>
            <p className="lv-buyer-hint">
              Comes from the {m.role?.name ?? m.accountRole} role.
            </p>
            <ul className="lv-staff-can">
              {STAFF_PERMISSION_GROUPS.map((group) => {
                const allowed = group.items.filter((i) =>
                  m.permissions.includes(i.permission),
                );
                return (
                  <li key={group.key} data-allowed={allowed.length > 0}>
                    <span className="lv-staff-can-icon" aria-hidden="true">
                      {allowed.length ? (
                        <Check size={14} />
                      ) : (
                        <Minus size={14} />
                      )}
                    </span>
                    <strong>{group.title}</strong>
                    <span>
                      {allowed.length
                        ? allowed.map((i) => i.label).join(', ')
                        : 'No access'}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel lv-staff-member-devices">
            <div className="lv-buyer-panel-head">
              <h2>Signed in on</h2>
              <span className="lv-buyer-hint">
                Sessions end after 8 hours, or 15 minutes idle
              </span>
            </div>
            {m.sessions.length === 0 ? (
              <p className="lv-buyer-pad lv-buyer-hint">
                Not signed in anywhere right now.
              </p>
            ) : (
              <div className="lv-setup-table-wrap">
                <table className="lv-setup-table">
                  <thead>
                    <tr>
                      <th>Device</th>
                      <th>Last active</th>
                      <th>
                        <span className="agn-sr-only">Action</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.sessions.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <strong>{s.device}</strong>
                          <small className="lv-staff-member-sub">
                            {s.address} · signed in{' '}
                            {when.format(new Date(s.signedInAt))}
                          </small>
                        </td>
                        <td>{when.format(new Date(s.lastActiveAt))}</td>
                        <td className="lv-setup-right">
                          {s.current ? (
                            <span className="lv-staff-member-chip">
                              This device
                            </span>
                          ) : (
                            <Button
                              size="small"
                              variant="secondary"
                              disabled={!manage}
                              onClick={() =>
                                setPending({
                                  action: 'sign-out',
                                  sessionId: s.id,
                                  device: s.device,
                                })
                              }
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
            )}
          </section>
        </div>

        <aside className="lv-buyer-side" aria-label="Account">
          <section className="lv-setup-card lv-buyer-panel">
            <h2>Account</h2>
            <dl className="lv-buyer-profile">
              <dt>Two-step sign-in</dt>
              <dd>{m.twoFactor ? 'On · authenticator app' : 'Not set up'}</dd>
              <dt>Password</dt>
              <dd>
                {m.passwordChangedAt
                  ? `Changed ${day.format(new Date(m.passwordChangedAt))}`
                  : m.status === 'invited'
                    ? 'Not set yet'
                    : 'Set'}
              </dd>
              <dt>Last sign-in</dt>
              <dd>
                {m.lastSignIn
                  ? `${when.format(new Date(m.lastSignIn.at))} · ${m.lastSignIn.device}`
                  : 'Never'}
              </dd>
              <dt>Failed sign-ins</dt>
              <dd>{m.failedSignIns30d} in 30 days</dd>
              {m.invitedBy && (
                <>
                  <dt>Invited by</dt>
                  <dd>{m.invitedBy}</dd>
                </>
              )}
            </dl>
            {m.lockedUntil && (
              <div className="lv-staff-member-locked" role="status">
                <p>
                  Locked after 5 wrong attempts until{' '}
                  {when.format(new Date(m.lockedUntil))}.
                </p>
                <Button
                  size="small"
                  disabled={!manage}
                  onClick={() => setPending({ action: 'unlock' })}
                >
                  Unlock now
                </Button>
              </div>
            )}
            {m.status === 'active' && (
              <p className="lv-staff-member-reset">
                <Button
                  size="small"
                  variant="secondary"
                  disabled={!manage}
                  onClick={() => setPending({ action: 'password-reset' })}
                >
                  Send password reset link
                </Button>
              </p>
            )}
          </section>

          <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
            <div className="lv-buyer-panel-head">
              <h2>Recent activity</h2>
              {m.activity.length > 0 && (
                <span className="lv-buyer-hint">
                  Last {m.activity.length}{' '}
                  {m.activity.length === 1 ? 'action' : 'actions'}
                </span>
              )}
            </div>
            {m.activity.length === 0 ? (
              <p className="lv-buyer-pad lv-buyer-hint">
                Nothing recorded yet.
              </p>
            ) : (
              // Fixed height with its own scroll so 50 rows don't push the page down.
              <ul
                className="lv-staff-activity"
                tabIndex={0}
                aria-label="Recent activity"
              >
                {m.activity.map((a) => (
                  <li key={a.id}>
                    <span>{when.format(new Date(a.at))}</span>
                    {onOpenAudit ? (
                      <button
                        type="button"
                        className="lv-buyer-link"
                        onClick={() => onOpenAudit(a.id)}
                      >
                        {staffActivityLabel(a.action)}
                      </button>
                    ) : (
                      <strong>{staffActivityLabel(a.action)}</strong>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {m.status === 'active' && canDeactivate && (
            <section className="lv-setup-card lv-buyer-panel lv-staff-member-deactivate">
              <h2>Deactivate {first}</h2>
              <p>
                They’re signed out at once and can’t sign in again. Their name
                stays on everything they did.{' '}
                {work > 0
                  ? `${[
                      m.handback.supportChats &&
                        `${m.handback.supportChats} support ${m.handback.supportChats === 1 ? 'chat' : 'chats'}`,
                      m.handback.storageJobs &&
                        `${m.handback.storageJobs} storage ${m.handback.storageJobs === 1 ? 'job' : 'jobs'}`,
                    ]
                      .filter(Boolean)
                      .join(' and ')} go back to the queue unassigned.`
                  : 'They have no open work to hand back.'}
              </p>
            </section>
          )}
        </aside>
      </div>

      <Dialog
        open={!!pending}
        title={copy?.title ?? ''}
        onClose={() => {
          if (busy) return;
          setPending(undefined);
          setReason('');
          setActionError('');
        }}
      >
        <form
          className="lv-staff-member-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <p>{copy?.body}</p>
          <Input
            label="Reason (saved in the activity log)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. lost phone, reported by Halima"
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
              onClick={() => {
                setPending(undefined);
                setReason('');
                setActionError('');
              }}
            >
              Cancel
            </Button>
            <Button type="submit" busy={busy} disabled={!online}>
              {copy?.button}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={hubsOpen}
        title={`Hubs for ${first}`}
        onClose={() => {
          if (!hubBusy) setHubsOpen(false);
        }}
      >
        <form
          className="lv-staff-member-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void saveHubs();
          }}
        >
          <StaffHubPicker
            options={hubOptions}
            value={hubIds}
            onChange={setHubIds}
            disabled={hubBusy}
          />
          <p>
            Saving signs {first} out on every device, so the change applies
            straight away.
          </p>
          <Input
            label="Reason (saved in the activity log)"
            value={hubReason}
            onChange={(e) => setHubReason(e.target.value)}
            placeholder="e.g. moved to the Lekki hub from Monday"
            required
          />
          {hubError && (
            <p className="agn-field-error" role="alert">
              {hubError}
            </p>
          )}
          <div className="lv-buyer-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setHubsOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" busy={hubBusy} disabled={!online}>
              Save hubs
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
