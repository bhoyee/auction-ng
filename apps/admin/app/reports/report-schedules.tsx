'use client';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  SCHEDULE_MAX_EMAILS,
  hourLabel,
  reportDescriptions,
  scheduleLabel,
  scheduleTitle,
  weekdayNames,
  type ReportId,
  type ReportQuery,
  type ReportSchedule,
  type ScheduleFormat,
  type ScheduleFrequency,
  type ScheduleInput,
} from '@auction-ng/shared';
import type { createReportsClient } from '@auction-ng/api-client/reports';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Toast } from '@auction-ng/ui/web/toast';
import { CalendarClock, X } from '@auction-ng/ui/web/icons';
import { useBatchLoad } from '../batches/batch-ui';

// Scheduled email reports (Reports part 4, 2026-12-11). Reports go only to
// admins and to addresses an admin adds (owner decision).

type Client = ReturnType<typeof createReportsClient>;
type Notice = { tone: 'success' | 'error'; text: string };
type SchedulesApi = {
  version: number;
  changed: () => void;
  notify: (n: Notice) => void;
  edit: (s: ReportSchedule | { report: ReportId; query: ReportQuery }) => void;
};
const SchedulesContext = createContext<SchedulesApi | null>(null);
const errorText = (cause: unknown) =>
  cause instanceof ApiError
    ? cause.message
    : 'Couldn’t reach the server. Check your connection and try again.';
const when = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const statusText = {
  sent: 'Sent',
  partly_sent: 'Partly sent',
  failed: 'Didn’t send',
  queued: 'Waiting',
  running: 'Sending',
} as const;

/** Holds the drawer and the toast for every schedule control on the page. */
export function SchedulesProvider({
  client,
  online,
  children,
}: {
  client: Client;
  online: boolean;
  children: ReactNode;
}) {
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editing, setEditing] = useState<
    ReportSchedule | { report: ReportId; query: ReportQuery } | null
  >(null);
  const changed = useCallback(() => setVersion((v) => v + 1), []);
  const api = useMemo(
    () => ({ version, changed, notify: setNotice, edit: setEditing }),
    [version, changed],
  );
  return (
    <SchedulesContext.Provider value={api}>
      {children}
      {editing && (
        <ScheduleDrawer
          client={client}
          online={online}
          start={editing}
          onClose={() => setEditing(null)}
          onSaved={(s, created) => {
            setEditing(null);
            changed();
            setNotice({
              tone: 'success',
              text: `${s.title} ${created ? 'scheduled' : 'saved'}. Next send ${when.format(new Date(s.nextRunAt))}.`,
            });
          }}
        />
      )}
      {notice && (
        <Toast floating tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </Toast>
      )}
    </SchedulesContext.Provider>
  );
}
function useSchedules() {
  const api = useContext(SchedulesContext);
  if (!api) throw Error('Schedules are outside their provider.');
  return api;
}

/** The report header's Schedule button. */
export function ScheduleButton({
  report,
  query,
  online,
}: {
  report: ReportId;
  query: ReportQuery;
  online: boolean;
}) {
  const { edit } = useSchedules();
  return (
    <Button
      variant="secondary"
      disabled={!online}
      onClick={() => edit({ report, query })}
    >
      <CalendarClock size={16} aria-hidden="true" /> Schedule
    </Button>
  );
}

function ScheduleDrawer({
  client,
  online,
  start,
  onClose,
  onSaved,
}: {
  client: Client;
  online: boolean;
  start: ReportSchedule | { report: ReportId; query: ReportQuery };
  onClose: () => void;
  onSaved: (s: ReportSchedule, created: boolean) => void;
}) {
  const existing = 'id' in start ? start : null;
  const admins = useBatchLoad(() => client.scheduleAdmins(), [client]);
  const list = useBatchLoad(() => client.schedules(), [client]);
  const canAddEmails = list.data?.canAddEmails ?? false;
  const [frequency, setFrequency] = useState<ScheduleFrequency>(
    existing?.frequency ?? 'weekly',
  );
  const [sendHour, setSendHour] = useState(existing?.sendHour ?? 7);
  const [weekday, setWeekday] = useState(existing?.weekday ?? 1);
  const [monthDay, setMonthDay] = useState(existing?.monthDay ?? 1);
  const [formats, setFormats] = useState<ScheduleFormat[]>(
    existing?.formats ?? ['pdf'],
  );
  const [picked, setPicked] = useState<string[]>(
    existing?.admins.map((a) => a.id) ?? [],
  );
  const [emails, setEmails] = useState<string[]>(existing?.emails ?? []);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const report = start.report;
  const query = existing
    ? existing.query
    : {
        location: start.query.location,
        category: start.query.category,
        // Emails compare with the period before, unless the page compares
        // with nothing.
        compare: (start.query.compare === 'none' ? 'none' : 'prev_period') as
          'none' | 'prev_period',
      };
  const addEmail = () => {
    const value = draft.trim().toLowerCase();
    if (!value) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError('Enter a valid email address, like accounts@example.com.');
      return;
    }
    if (!emails.includes(value)) setEmails([...emails, value]);
    setDraft('');
    setError('');
  };
  const save = async () => {
    setError('');
    if (!formats.length) return setError('Pick PDF, Excel or both.');
    if (!picked.length && !emails.length)
      return setError('Pick at least one admin to receive this report.');
    const body: ScheduleInput = {
      report,
      query,
      formats,
      frequency,
      sendHour,
      weekday: frequency === 'weekly' ? weekday : null,
      monthDay: frequency === 'monthly' ? monthDay : null,
      admins: picked,
      ...(canAddEmails ? { emails } : {}),
    };
    setBusy(true);
    try {
      const saved = existing
        ? await client.updateSchedule(existing.id, body)
        : await client.createSchedule(body);
      onSaved(saved, !existing);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  const timing = { frequency, sendHour, weekday, monthDay };
  return (
    <Dialog
      open
      onClose={onClose}
      title={existing ? `Edit ${existing.title}` : 'Schedule this report'}
      presentation="drawer"
      className="lv-rep-schedule-drawer"
    >
      <div className="lv-rep-schedule-form">
        <p className="lv-rep-schedule-what">
          <b>{scheduleTitle(report, frequency)}</b>
          <span>
            {reportDescriptions[report].blurb}. Each email covers{' '}
            {frequency === 'daily'
              ? 'the day before'
              : frequency === 'weekly'
                ? 'the last full week, Monday to Sunday'
                : 'the last full month'}
            , with the same filters as this page.
          </span>
        </p>
        <fieldset>
          <legend>How often</legend>
          <div className="lv-fin-periods" role="group" aria-label="How often">
            {(['daily', 'weekly', 'monthly'] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={frequency === f}
                onClick={() => setFrequency(f)}
              >
                {f === 'daily'
                  ? 'Daily'
                  : f === 'weekly'
                    ? 'Weekly'
                    : 'Monthly'}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="lv-rep-fields">
          {frequency === 'weekly' && (
            <label>
              <span>Day</span>
              <select
                className="agn-input"
                value={weekday}
                onChange={(e) => setWeekday(Number(e.target.value))}
              >
                {weekdayNames.map((d, i) => (
                  <option key={d} value={i + 1}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}
          {frequency === 'monthly' && (
            <label>
              <span>Day of the month</span>
              <select
                className="agn-input"
                value={monthDay}
                onChange={(e) => setMonthDay(Number(e.target.value))}
              >
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>Time (WAT)</span>
            <select
              className="agn-input"
              value={sendHour}
              onChange={(e) => setSendHour(Number(e.target.value))}
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="lv-rep-schedule-summary">{scheduleLabel(timing)}</p>
        <fieldset className="lv-rep-columns">
          <legend>Files</legend>
          {(['pdf', 'xlsx'] as const).map((f) => (
            <label key={f}>
              <input
                type="checkbox"
                checked={formats.includes(f)}
                onChange={(e) =>
                  setFormats((list) =>
                    e.target.checked
                      ? [...list, f].sort()
                      : list.filter((x) => x !== f),
                  )
                }
              />
              <span>{f === 'pdf' ? 'PDF' : 'Excel'}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="lv-rep-columns">
          <legend>Admins who get it</legend>
          {admins.error && !admins.data ? (
            <p className="lv-rep-error" role="alert">
              {admins.error}
            </p>
          ) : !admins.data ? (
            <div className="lv-rep-shimmer" aria-busy="true" />
          ) : (
            admins.data.items.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(a.id)}
                  onChange={(e) =>
                    setPicked((list) =>
                      e.target.checked
                        ? [...list, a.id]
                        : list.filter((x) => x !== a.id),
                    )
                  }
                />
                <span>{a.name}</span>
              </label>
            ))
          )}
          <p className="lv-rep-columns-note">
            Scheduled reports go only to admins.
          </p>
        </fieldset>
        {(canAddEmails || emails.length > 0) && (
          <fieldset className="lv-rep-schedule-emails">
            <legend>Also send to</legend>
            {emails.length > 0 && (
              <ul>
                {emails.map((e) => (
                  <li key={e}>
                    {e}
                    {canAddEmails && (
                      <button
                        type="button"
                        aria-label={`Remove ${e}`}
                        onClick={() => setEmails(emails.filter((x) => x !== e))}
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canAddEmails ? (
              <>
                <div className="lv-rep-schedule-add">
                  <input
                    className="agn-input"
                    type="email"
                    inputMode="email"
                    placeholder="accounts@example.com"
                    aria-label="Email address to add"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addEmail();
                      }
                    }}
                  />
                  <Button
                    variant="secondary"
                    disabled={emails.length >= SCHEDULE_MAX_EMAILS}
                    onClick={addEmail}
                  >
                    Add
                  </Button>
                </div>
                <p className="lv-rep-columns-note">
                  Only admins can add addresses. Once a report reaches an
                  outside inbox, GiddyDeal can’t take it back. Each email has a
                  link to stop it.
                </p>
              </>
            ) : (
              <p className="lv-rep-columns-note">
                Added by an admin. Only an admin can change these.
              </p>
            )}
          </fieldset>
        )}
        {error && (
          <p className="lv-rep-error" role="alert">
            {error}
          </p>
        )}
        <div className="lv-rep-builder-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!online || busy} onClick={() => void save()}>
            {busy ? 'Saving…' : existing ? 'Save changes' : 'Schedule report'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Scheduled reports, with their next send and last result. */
export function SchedulesList({
  client,
  online,
}: {
  client: Client;
  online: boolean;
}) {
  const { version, changed, notify, edit } = useSchedules();
  const load = useBatchLoad(() => client.schedules(), [client, version]);
  const [busy, setBusy] = useState('');
  const [history, setHistory] = useState<ReportSchedule | null>(null);
  const [removing, setRemoving] = useState<ReportSchedule | null>(null);
  const act = async (
    s: ReportSchedule,
    what: 'pause' | 'resume' | 'test' | 'delete',
  ) => {
    setBusy(s.id + what);
    try {
      if (what === 'pause') await client.pauseSchedule(s.id);
      if (what === 'resume') await client.resumeSchedule(s.id);
      if (what === 'delete') await client.deleteSchedule(s.id);
      if (what === 'test') {
        const r = await client.testSchedule(s.id);
        notify({ tone: 'success', text: `Test sent to ${r.sentTo}.` });
      } else
        notify({
          tone: 'success',
          text: `${s.title} ${what === 'pause' ? 'paused' : what === 'resume' ? 'resumed' : 'deleted'}.`,
        });
      setRemoving(null);
      changed();
    } catch (cause) {
      notify({ tone: 'error', text: errorText(cause) });
    } finally {
      setBusy('');
    }
  };
  const items = load.data?.items;
  return (
    <section className="lv-rep-card" aria-labelledby="lv-rep-schedules-title">
      <header className="lv-rep-card-head">
        <div>
          <h2 id="lv-rep-schedules-title">Scheduled reports</h2>
          <p>
            Emailed to admins with the PDF or Excel file attached. Use Schedule
            on any report to add one.
          </p>
        </div>
      </header>
      {load.error && !items ? (
        <div className="lv-rep-state" role="alert">
          <p>{load.error}</p>
          <Button variant="secondary" onClick={load.reload}>
            Try again
          </Button>
        </div>
      ) : !items ? (
        <div className="lv-rep-shimmer lv-rep-shimmer--rows" aria-busy="true" />
      ) : items.length === 0 ? (
        <p className="lv-rep-empty">
          No scheduled reports yet. Open a report and choose Schedule.
        </p>
      ) : (
        <div className="lv-rep-scroll">
          <table className="lv-rep-table lv-rep-exports lv-rep-schedules">
            <caption className="sr-only">Scheduled reports</caption>
            <thead>
              <tr>
                <th scope="col">Report</th>
                <th scope="col">Goes to</th>
                <th scope="col">Next send</th>
                <th scope="col">Last send</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    {s.title}
                    <small>
                      {s.label} ·{' '}
                      {s.formats
                        .map((f) => (f === 'pdf' ? 'PDF' : 'Excel'))
                        .join(' and ')}
                    </small>
                  </th>
                  <td>
                    {s.admins.length} admin{s.admins.length === 1 ? '' : 's'}
                    {s.emails.length > 0 && (
                      <small>
                        + {s.emails.length} added address
                        {s.emails.length === 1 ? '' : 'es'}
                      </small>
                    )}
                  </td>
                  <td>
                    {s.status === 'paused' ? (
                      <>
                        <span className="lv-rep-chip is-expired">Paused</span>
                        {s.pausedReason && (
                          <small className="lv-rep-why">{s.pausedReason}</small>
                        )}
                      </>
                    ) : (
                      when.format(new Date(s.nextRunAt))
                    )}
                  </td>
                  <td>
                    {s.lastStatus ? (
                      <span
                        className={
                          'lv-rep-chip ' +
                          (s.lastStatus === 'sent'
                            ? 'is-ready'
                            : s.lastStatus === 'failed'
                              ? 'is-failed'
                              : 'is-running')
                        }
                      >
                        {statusText[s.lastStatus]}
                      </span>
                    ) : (
                      <span className="lv-rep-muted">Not sent yet</span>
                    )}
                  </td>
                  <td className="lv-rep-act">
                    <div className="lv-rep-schedule-actions">
                      {s.canEdit && (
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={!online}
                          onClick={() => edit(s)}
                          aria-label={`Edit ${s.title}`}
                        >
                          Edit
                        </Button>
                      )}
                      {(s.canEdit || s.status === 'active') && (
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={!online || busy !== ''}
                          onClick={() =>
                            void act(
                              s,
                              s.status === 'paused' ? 'resume' : 'pause',
                            )
                          }
                          aria-label={`${s.status === 'paused' ? 'Resume' : 'Pause'} ${s.title}`}
                        >
                          {s.status === 'paused' ? 'Resume' : 'Pause'}
                        </Button>
                      )}
                      {load.data?.canAddEmails && (
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={!online || busy !== ''}
                          onClick={() => void act(s, 'test')}
                          aria-label={`Send a test of ${s.title} to me`}
                        >
                          {busy === s.id + 'test' ? 'Sending…' : 'Send test'}
                        </Button>
                      )}
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => setHistory(s)}
                        aria-label={`History of ${s.title}`}
                      >
                        History
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        disabled={!online}
                        onClick={() => setRemoving(s)}
                        aria-label={`Delete ${s.title}`}
                      >
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history && (
        <RunHistory
          client={client}
          schedule={history}
          onClose={() => setHistory(null)}
        />
      )}
      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Delete this scheduled report?"
      >
        <p>{removing?.title} will stop being sent. Its send history is kept.</p>
        <div className="lv-rep-builder-actions">
          <Button variant="secondary" onClick={() => setRemoving(null)}>
            Keep it
          </Button>
          <Button
            variant="danger"
            disabled={!online || busy !== ''}
            onClick={() => removing && void act(removing, 'delete')}
          >
            Delete schedule
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

function RunHistory({
  client,
  schedule,
  onClose,
}: {
  client: Client;
  schedule: ReportSchedule;
  onClose: () => void;
}) {
  const load = useBatchLoad(
    () => client.scheduleRuns(schedule.id),
    [client, schedule.id],
  );
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  });
  return (
    <Dialog open onClose={onClose} title={`${schedule.title}: history`}>
      {load.error && !load.data ? (
        <p className="lv-rep-error" role="alert">
          {load.error}
        </p>
      ) : !load.data ? (
        <div className="lv-rep-shimmer lv-rep-shimmer--rows" aria-busy="true" />
      ) : load.data.items.length === 0 ? (
        <p className="lv-rep-empty">Nothing sent yet.</p>
      ) : (
        <div className="lv-rep-scroll">
          <table className="lv-rep-table">
            <caption className="sr-only">Send history</caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Result</th>
                <th scope="col" className="lv-rep-num">
                  Sent
                </th>
                <th scope="col" className="lv-rep-num">
                  Skipped
                </th>
                <th scope="col" className="lv-rep-num">
                  Failed
                </th>
              </tr>
            </thead>
            <tbody>
              {load.data.items.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    {day.format(new Date(r.from))}
                    {r.from !== r.to && ` – ${day.format(new Date(r.to))}`}
                    {r.isTest && <small>Test</small>}
                  </th>
                  <td>
                    {statusText[r.status]}
                    {r.error && <small className="lv-rep-why">{r.error}</small>}
                  </td>
                  <td className="lv-rep-num">{r.sent}</td>
                  <td className="lv-rep-num">{r.skipped}</td>
                  <td className="lv-rep-num">{r.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
