'use client';
import { useEffect, useRef, useState } from 'react';
import {
  buyerSegmentLabels,
  buyerSegments,
  buyerSpentBandLabels,
  buyerSpentBands,
  formatNaira,
  GROUP_MAX_LOTS,
  groupJoined,
  groupJoinedLabels,
  groupLastActive,
  groupLastActiveLabels,
  groupPresets,
  groupStatusLabels,
  isGroupQuietHour,
  type BuyerSegment,
  type GroupCampaign,
  type GroupCampaignRow,
  type GroupCount,
  type GroupFilters,
  type GroupKind,
  type GroupPreviewInput,
} from '@auction-ng/shared';
import type { EmailGroupsClient } from '@auction-ng/api-client/email-groups';
import type { BuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import type { EmailTemplate } from '@auction-ng/shared';
import { Button } from '@auction-ng/ui/web/button';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { Input } from '@auction-ng/ui/web/input';
import { Select } from '@auction-ng/ui/web/select';
import { Textarea } from '@auction-ng/ui/web/textarea';
import {
  fieldErrors,
  LoadState,
  Pager,
  useBatchLoad,
  useCursor,
} from '../batches/batch-ui';

type Option = { id: string; name: string };
type Lot = {
  id: string;
  lotNumber: string;
  title: string;
  startPriceKobo: number;
};
const MESSAGE_ID = 'lv-group-message';
const LIVE_MS = 15_000;

const dayTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});
const n = (v: number) => v.toLocaleString('en-NG');
const percent = (part: number, whole: number) =>
  whole ? `${Math.round((part * 100) / whole)}%` : '–';
function lagosDate(days = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}
/** "2026-12-02" + "16:00" in Lagos (UTC+1) as an ISO instant. */
function lagosInstant(date: string, time: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  if (!y || !m || !d || h === undefined || min === undefined) return null;
  return new Date(Date.UTC(y, m - 1, d, h - 1, min));
}

function StatusChip({ status }: { status: GroupCampaignRow['status'] }) {
  const tone =
    status === 'sent'
      ? 'good'
      : status === 'rejected' || status === 'cancelled'
        ? 'bad'
        : 'plain';
  return (
    <span className="lv-buyer-chip" data-tone={tone}>
      {groupStatusLabels[status]}
    </span>
  );
}

/** Email a group of buyers (owner brief, 2026-12-01): /buyers/email-group. */
export function EmailGroupPage({
  client,
  buyers,
  canSaveTemplate = false,
  hubs,
  categories,
  online,
  draftId,
  go,
  onNotice,
}: {
  client: EmailGroupsClient;
  /** Group email templates live with the other email templates. */
  buyers: BuyersAdminClient;
  canSaveTemplate?: boolean;
  hubs: Option[];
  categories: Option[];
  online: boolean;
  draftId?: string;
  go: (path: string) => void;
  onNotice: (message: string) => void;
}) {
  const [filters, setFilters] = useState<GroupFilters>({});
  const [kind, setKind] = useState<GroupKind>('service');
  const [subject, setSubject] = useState('');
  // The email already starts “Hi Kelechi,”, so the message starts after it.
  const [message, setMessage] = useState('');
  const [lots, setLots] = useState<Lot[]>([]);
  const [button, setButton] = useState<{ label: string; path: string }>();
  const [when, setWhen] = useState<'now' | 'schedule'>('now');
  const [date, setDate] = useState(lagosDate(0));
  const [time, setTime] = useState('10:00');
  const [count, setCount] = useState<GroupCount>();
  const [preview, setPreview] = useState<{ subject: string; html: string }>();
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [saved, setSaved] = useState<{ id: string; revision: number }>();
  const [busy, setBusy] = useState<'draft' | 'send' | 'test'>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState<
    'lots' | 'button' | 'members' | 'templates' | 'save-template'
  >();
  const draftKey = useRef(crypto.randomUUID());
  const savedGroups = useBatchLoad(() => client.saved(), [client]);
  const [recentText, setRecentText] = useState('');
  const [recentQ, setRecentQ] = useState('');
  const recentPager = useCursor();
  const recent = useBatchLoad(
    () => client.campaigns(recentPager.cursor, recentQ || undefined),
    [client, recentPager.cursor, recentQ],
    LIVE_MS,
  );
  // Live search: a short pause after typing, then back to page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setRecentQ(recentText.trim());
      recentPager.reset();
    }, 300);
    return () => clearTimeout(timer);
  }, [recentText]);

  // Editing a draft (or a rejected email) loads it back in.
  useEffect(() => {
    if (!draftId) return;
    let active = true;
    void client
      .campaign(draftId)
      .then((c) => {
        if (!active) return;
        setFilters(c.filters);
        setKind(c.kind);
        setSubject(c.subject);
        setMessage(c.message);
        setLots(c.lots);
        setButton(c.button ?? undefined);
        setSaved({ id: c.id, revision: c.revision });
        if (c.status === 'rejected' && c.approvalNote)
          setNote(
            `Rejected by ${c.approvedBy ?? 'an admin'}: ${c.approvalNote}`,
          );
      })
      .catch((failure: unknown) => setErrors(fieldErrors(failure)));
    return () => {
      active = false;
    };
  }, [client, draftId]);

  // Live count as filters change.
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      client
        .count(filters, kind)
        .then((c) => active && setCount(c))
        .catch(() => undefined);
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, filters, kind]);

  const content: GroupPreviewInput | undefined =
    subject.trim() && message.trim()
      ? {
          kind,
          subject,
          message,
          lotIds: lots.map((l) => l.id),
          ...(button ? { button } : {}),
        }
      : undefined;
  const contentKey = JSON.stringify(content ?? null);
  useEffect(() => {
    if (!content) {
      setPreview(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      client
        .preview(content)
        .then((p) => active && setPreview(p))
        .catch(() => undefined);
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, contentKey]);

  function insert(before: string, after = '', fallback = '') {
    const el = document.getElementById(
      MESSAGE_ID,
    ) as HTMLTextAreaElement | null;
    const start = el?.selectionStart ?? message.length;
    const end = el?.selectionEnd ?? message.length;
    const chosen = message.slice(start, end) || fallback;
    setMessage(
      message.slice(0, start) + before + chosen + after + message.slice(end),
    );
    setTimeout(() => el?.focus(), 0);
  }
  async function saveDraft() {
    if (!content) {
      setErrors({ form: 'Write a subject and a message first.' });
      return undefined;
    }
    const r = await client.saveDraft({
      idempotencyKey: draftKey.current,
      ...(saved ? { id: saved.id, expectedRevision: saved.revision } : {}),
      ...content,
      filters,
    });
    const next = { id: r.id, revision: r.revision ?? 1 };
    setSaved(next);
    draftKey.current = crypto.randomUUID();
    return next;
  }
  const scheduledAt = when === 'schedule' ? lagosInstant(date, time) : null;
  const quiet = !!scheduledAt && isGroupQuietHour(scheduledAt);
  const recipients = count?.recipients ?? 0;
  const needsApproval = !!count && recipients > count.approvalOver;
  async function run(action: 'draft' | 'send' | 'test') {
    setBusy(action);
    setErrors({});
    setNote('');
    try {
      if (action === 'test') {
        if (!content) throw Error('missing');
        const r = await client.test(content);
        setNote(r.message);
        return;
      }
      const draft = await saveDraft();
      if (!draft) return;
      if (action === 'draft') {
        onNotice('Draft saved.');
        return;
      }
      const r = await client.submit({
        id: draft.id,
        expectedRevision: draft.revision,
        ...(scheduledAt ? { scheduledFor: scheduledAt.toISOString() } : {}),
      });
      onNotice(r.message);
      go('/buyers/email-group/' + draft.id);
    } catch (failure) {
      setErrors(
        failure instanceof Error && failure.message === 'missing'
          ? { form: 'Write a subject and a message first.' }
          : fieldErrors(failure),
      );
    } finally {
      setBusy(undefined);
    }
  }
  const set = <K extends keyof GroupFilters>(key: K, value: GroupFilters[K]) =>
    setFilters((f) => {
      const next = { ...f };
      if (value === undefined || (Array.isArray(value) && !value.length))
        delete next[key];
      else next[key] = value;
      return next;
    });
  const chips = filterChips(filters, hubs, categories);

  return (
    <section className="lv-buyer-page" aria-labelledby="lv-group-title">
      <nav className="lv-buyer-crumbs" aria-label="Breadcrumb">
        <a
          href="/buyers"
          onClick={(e) => {
            e.preventDefault();
            go('/buyers');
          }}
        >
          Buyers
        </a>
        <span aria-hidden="true"> › </span>
        <span aria-current="page">Email a group</span>
      </nav>
      <header className="lv-setup-head">
        <div>
          <h1 id="lv-group-title">Email a group of buyers</h1>
          <p className="lv-buyers-note">
            Pick who gets it, write it once, and it goes to each buyer’s email
            address.
          </p>
        </div>
        <div className="lv-setup-head-actions">
          <Button variant="secondary" onClick={() => setPicking('templates')}>
            Templates
          </Button>
          <Button
            variant="secondary"
            busy={busy === 'draft'}
            disabled={!online || !!busy}
            onClick={() => void run('draft')}
          >
            Save draft
          </Button>
        </div>
      </header>

      <div className="lv-group-grid">
        <div className="lv-buyer-main">
          <section className="lv-setup-card lv-group-step">
            <h2>
              <span aria-hidden="true">1</span> Who gets it?
            </h2>
            {chips.length > 0 && (
              <ul className="lv-group-chips" aria-label="Filters">
                {chips.map((c) => (
                  <li key={c.key}>
                    <span>
                      {c.label} <b>{c.value}</b>
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${c.label} filter`}
                      onClick={() => set(c.key, undefined)}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <details className="lv-group-filters">
              <summary>+ Add filter</summary>
              <div className="lv-group-filter-grid">
                <Select
                  label="Segment"
                  value={filters.segments?.[0] ?? ''}
                  onChange={(e) =>
                    set(
                      'segments',
                      e.target.value
                        ? [e.target.value as BuyerSegment]
                        : undefined,
                    )
                  }
                >
                  <option value="">Any segment</option>
                  {buyerSegments.map((s) => (
                    <option key={s} value={s}>
                      {buyerSegmentLabels[s]}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Usual hub"
                  value={filters.locationId ?? ''}
                  onChange={(e) =>
                    set('locationId', e.target.value || undefined)
                  }
                >
                  <option value="">Any hub</option>
                  {hubs.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Usually bids on"
                  value={filters.categoryId ?? ''}
                  onChange={(e) =>
                    set('categoryId', e.target.value || undefined)
                  }
                >
                  <option value="">Any category</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Last active"
                  value={filters.lastActive ?? ''}
                  onChange={(e) =>
                    set(
                      'lastActive',
                      (e.target.value ||
                        undefined) as GroupFilters['lastActive'],
                    )
                  }
                >
                  <option value="">Any time</option>
                  {groupLastActive.map((v) => (
                    <option key={v} value={v}>
                      {groupLastActiveLabels[v]}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Total spent"
                  value={filters.spent ?? ''}
                  onChange={(e) =>
                    set(
                      'spent',
                      (e.target.value || undefined) as GroupFilters['spent'],
                    )
                  }
                >
                  <option value="">Any amount</option>
                  {(
                    Object.keys(
                      buyerSpentBands,
                    ) as (keyof typeof buyerSpentBands)[]
                  ).map((b) => (
                    <option key={b} value={b}>
                      {buyerSpentBandLabels[b]}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Joined"
                  value={filters.joined ?? ''}
                  onChange={(e) =>
                    set(
                      'joined',
                      (e.target.value || undefined) as GroupFilters['joined'],
                    )
                  }
                >
                  <option value="">Any time</option>
                  {groupJoined.map((v) => (
                    <option key={v} value={v}>
                      {groupJoinedLabels[v]}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Strikes"
                  value={
                    filters.maxStrikes === undefined
                      ? ''
                      : String(filters.maxStrikes)
                  }
                  onChange={(e) =>
                    set(
                      'maxStrikes',
                      e.target.value === ''
                        ? undefined
                        : (Number(e.target.value) as 0 | 1 | 2),
                    )
                  }
                >
                  <option value="">Any</option>
                  <option value="0">No strikes</option>
                  <option value="1">1 strike or fewer</option>
                  <option value="2">2 strikes or fewer</option>
                </Select>
                <label className="lv-group-check">
                  <input
                    type="checkbox"
                    checked={!!filters.toCollect}
                    onChange={(e) =>
                      set('toCollect', e.target.checked ? true : undefined)
                    }
                  />
                  Has items to collect
                </label>
              </div>
            </details>
            <p className="lv-buyer-hint">
              Or pick a saved group:{' '}
              {[
                ...groupPresets.map((p) => ({
                  key: p.key,
                  name: p.name,
                  filters: p.filters as GroupFilters,
                })),
                ...(savedGroups.data?.items ?? []).map((g) => ({
                  key: g.id,
                  name: g.name,
                  filters: g.filters,
                })),
              ].map((g, i) => (
                <span key={g.key}>
                  {i > 0 && ' · '}
                  <button
                    type="button"
                    className="lv-buyer-link"
                    onClick={() => setFilters({ ...g.filters })}
                  >
                    {g.name}
                  </button>
                </span>
              ))}
            </p>
            <SaveGroup
              client={client}
              filters={filters}
              online={online}
              onSaved={(m) => {
                onNotice(m);
                savedGroups.reload();
              }}
            />
            <div className="lv-group-count" aria-live="polite">
              <b className="lv-buyer-num">
                {count ? `${n(recipients)} buyers` : '–'}
              </b>
              <span>will get this email</span>
              {count && (
                <small>
                  {n(count.matches)} match · {n(count.excluded.noNews)} said no
                  to news and offers · {n(count.excluded.suspended)} suspended ·{' '}
                  {n(count.excluded.notReachable)} emails not reachable
                </small>
              )}
              {count && recipients > 0 && (
                <button
                  type="button"
                  className="lv-buyer-link"
                  onClick={() => setPicking('members')}
                >
                  See who’s in the group
                </button>
              )}
            </div>
          </section>

          <section className="lv-setup-card lv-group-step">
            <h2>
              <span aria-hidden="true">2</span> Write the email
            </h2>
            <fieldset className="lv-group-kinds">
              <legend>What kind of email is it?</legend>
              {(
                [
                  [
                    'service',
                    'Service update',
                    'About their orders, pickups or a closure. Goes to everyone in the group.',
                  ],
                  [
                    'news',
                    'News and offers',
                    'Promotions and new stock. Skips buyers who said no, adds an unsubscribe link.',
                  ],
                ] as const
              ).map(([value, title, text]) => (
                <label key={value} data-on={kind === value || undefined}>
                  <input
                    type="radio"
                    name="kind"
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
            <Input
              label="Subject"
              value={subject}
              maxLength={150}
              hint={`Short and specific works best. ${subject.length} of 60 characters.`}
              error={errors.subject}
              onChange={(e) => setSubject(e.target.value)}
            />
            <div className="agn-field">
              <label htmlFor={MESSAGE_ID}>Message</label>
              <small className="lv-buyer-hint">
                Each email already starts with “Hi” and the buyer’s first name.
              </small>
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
                    • List
                  </button>
                  <button
                    type="button"
                    className="lv-group-tool"
                    onClick={() => setPicking('lots')}
                  >
                    + Add lots
                  </button>
                  <button
                    type="button"
                    className="lv-group-tool"
                    onClick={() => setPicking('button')}
                  >
                    + Button
                  </button>
                  <button
                    type="button"
                    className="lv-group-tool"
                    onClick={() => insert('{{firstName}}')}
                  >
                    + First name
                  </button>
                </div>
                <textarea
                  id={MESSAGE_ID}
                  className="agn-input agn-textarea lv-send-email-text"
                  value={message}
                  rows={8}
                  maxLength={5000}
                  onChange={(e) => setMessage(e.target.value)}
                />
                {(lots.length > 0 || button) && (
                  <div className="lv-group-extras">
                    {lots.length > 0 && (
                      <span className="lv-group-extra">
                        {lots.length === 1 ? '1 lot' : `${lots.length} lots`}:{' '}
                        {lots.map((l) => l.lotNumber).join(', ')}
                        <button
                          type="button"
                          aria-label="Remove lots"
                          onClick={() => setLots([])}
                        >
                          ×
                        </button>
                      </span>
                    )}
                    {button && (
                      <span className="lv-group-extra lv-group-extra--button">
                        Button: {button.label}
                        <button
                          type="button"
                          aria-label="Remove button"
                          onClick={() => setButton(undefined)}
                        >
                          ×
                        </button>
                      </span>
                    )}
                  </div>
                )}
              </div>
              {canSaveTemplate && content && (
                <button
                  type="button"
                  className="lv-buyer-link lv-group-save-template"
                  onClick={() => setPicking('save-template')}
                >
                  Save as a template
                </button>
              )}
              {(errors.message || errors.lotIds) && (
                <p className="agn-field-error" role="alert">
                  {errors.message ?? errors.lotIds}
                </p>
              )}
            </div>
          </section>

          <section className="lv-setup-card lv-group-step">
            <h2>
              <span aria-hidden="true">3</span> When should it go?
            </h2>
            <div className="lv-group-when" role="group" aria-label="When">
              <button
                type="button"
                aria-pressed={when === 'now'}
                onClick={() => setWhen('now')}
              >
                Send now
              </button>
              <button
                type="button"
                aria-pressed={when === 'schedule'}
                onClick={() => setWhen('schedule')}
              >
                Schedule
              </button>
            </div>
            {when === 'schedule' && (
              <div className="lv-group-time">
                <Input
                  type="date"
                  label="Date"
                  value={date}
                  min={lagosDate(0)}
                  max={lagosDate(60)}
                  onChange={(e) => setDate(e.target.value)}
                />
                <Input
                  type="time"
                  label="Time (Lagos)"
                  value={time}
                  step={900}
                  error={
                    errors.scheduledFor ??
                    (quiet ? 'Pick a time between 7am and 9pm.' : undefined)
                  }
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
            )}
            <div className="lv-group-test">
              <Button
                variant="secondary"
                busy={busy === 'test'}
                disabled={!online || !content || !!busy}
                onClick={() => void run('test')}
              >
                Send a test to me
              </Button>
              {note && (
                <span className="lv-send-email-ok" role="status">
                  {note}
                </span>
              )}
            </div>
            {needsApproval && (
              <p className="lv-group-approval" role="status">
                This goes to more than {n(count.approvalOver)} buyers, so an
                admin must approve it before it sends. Admins who can approve
                are told straight away.
              </p>
            )}
            {errors.form && (
              <p className="agn-field-error" role="alert">
                {errors.form}
              </p>
            )}
            <div className="lv-buyer-dialog-actions">
              <Button variant="secondary" onClick={() => go('/buyers')}>
                Cancel
              </Button>
              <Button
                busy={busy === 'send'}
                disabled={!online || !content || !!busy || !recipients || quiet}
                onClick={() => void run('send')}
              >
                {needsApproval
                  ? 'Send for approval'
                  : when === 'schedule'
                    ? 'Schedule'
                    : `Send to ${n(recipients)} buyers`}
              </Button>
            </div>
          </section>
        </div>

        <aside className="lv-group-preview" aria-label="Preview">
          <div className="lv-group-preview-head">
            <span className="lv-buyer-hint">What buyers will see</span>
            <div role="group" aria-label="Preview size">
              <button
                type="button"
                aria-pressed={device === 'desktop'}
                onClick={() => setDevice('desktop')}
              >
                Desktop
              </button>
              <button
                type="button"
                aria-pressed={device === 'phone'}
                onClick={() => setDevice('phone')}
              >
                Phone
              </button>
            </div>
          </div>
          {preview ? (
            <div className="lv-setup-card lv-group-preview-card">
              <p className="lv-send-email-subject">{preview.subject}</p>
              <iframe
                title="Group email preview"
                sandbox=""
                srcDoc={preview.html}
                className="lv-send-email-frame"
                data-device={device}
              />
            </div>
          ) : (
            <p className="lv-buyer-empty lv-setup-card">
              Write a subject and a message to see the email here.
            </p>
          )}
        </aside>
      </div>

      <RecentGroupEmails
        rows={recent.data?.items}
        error={recent.error}
        onRetry={recent.reload}
        go={go}
        search={recentText}
        onSearch={setRecentText}
        searching={!!recentQ}
        pager={
          <Pager
            page={recentPager.page}
            next={!!recent.data?.nextCursor}
            onPrevious={recentPager.previous}
            onNext={() => recentPager.next(recent.data?.nextCursor)}
            label="Recent group email pages"
          />
        }
      />

      {picking === 'lots' && (
        <LotPicker
          client={client}
          chosen={lots}
          onClose={() => setPicking(undefined)}
          onChoose={(next) => {
            setLots(next);
            setPicking(undefined);
          }}
        />
      )}
      {picking === 'button' && (
        <ButtonDialog
          value={button}
          onClose={() => setPicking(undefined)}
          onSave={(next) => {
            setButton(next);
            setPicking(undefined);
          }}
        />
      )}
      {picking === 'templates' && (
        <TemplatePicker
          buyers={buyers}
          onClose={() => setPicking(undefined)}
          onChoose={(t) => {
            setKind(t.kind);
            setSubject(t.subject);
            setMessage(t.body);
            setPicking(undefined);
          }}
        />
      )}
      {picking === 'save-template' && content && (
        <SaveTemplateDialog
          buyers={buyers}
          kind={kind}
          subject={subject}
          message={message}
          onClose={() => setPicking(undefined)}
          onSaved={(m) => {
            setPicking(undefined);
            onNotice(m);
          }}
        />
      )}
      {picking === 'members' && (
        <MembersDialog
          client={client}
          filters={filters}
          kind={kind}
          onClose={() => setPicking(undefined)}
        />
      )}
    </section>
  );
}

function filterChips(
  f: GroupFilters,
  hubs: Option[],
  categories: Option[],
): { key: keyof GroupFilters; label: string; value: string }[] {
  const chips: { key: keyof GroupFilters; label: string; value: string }[] = [];
  if (f.segments?.length)
    chips.push({
      key: 'segments',
      label: 'Segment is',
      value: f.segments.map((s) => buyerSegmentLabels[s]).join(', '),
    });
  if (f.locationId)
    chips.push({
      key: 'locationId',
      label: 'Usual hub is',
      value: hubs.find((h) => h.id === f.locationId)?.name ?? 'a hub',
    });
  if (f.categoryId)
    chips.push({
      key: 'categoryId',
      label: 'Usually bids on',
      value:
        categories.find((c) => c.id === f.categoryId)?.name ?? 'a category',
    });
  if (f.lastActive)
    chips.push({
      key: 'lastActive',
      label: 'Last active',
      value: groupLastActiveLabels[f.lastActive],
    });
  if (f.spent)
    chips.push({
      key: 'spent',
      label: 'Total spent',
      value: buyerSpentBandLabels[f.spent],
    });
  if (f.toCollect)
    chips.push({ key: 'toCollect', label: 'Has', value: 'items to collect' });
  if (f.joined)
    chips.push({
      key: 'joined',
      label: 'Joined',
      value: groupJoinedLabels[f.joined],
    });
  if (f.maxStrikes !== undefined)
    chips.push({
      key: 'maxStrikes',
      label: 'Strikes',
      value: f.maxStrikes === 0 ? 'none' : `${f.maxStrikes} or fewer`,
    });
  return chips;
}

function SaveGroup({
  client,
  filters,
  online,
  onSaved,
}: {
  client: EmailGroupsClient;
  filters: GroupFilters;
  online: boolean;
  onSaved: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = useRef(crypto.randomUUID());
  if (!Object.keys(filters).length) return null;
  if (!open)
    return (
      <button
        type="button"
        className="lv-buyer-link"
        onClick={() => setOpen(true)}
      >
        Save this group for next time
      </button>
    );
  return (
    <form
      className="lv-group-save"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        client
          .saveGroup({ idempotencyKey: key.current, name, filters })
          .then((r) => {
            key.current = crypto.randomUUID();
            setOpen(false);
            setName('');
            onSaved(r.message);
          })
          .catch((failure: unknown) =>
            setError(Object.values(fieldErrors(failure))[0] ?? 'Not saved.'),
          )
          .finally(() => setBusy(false));
      }}
    >
      <Input
        label="Group name"
        value={name}
        maxLength={60}
        error={error}
        onChange={(e) => setName(e.target.value)}
      />
      <Button
        type="submit"
        variant="secondary"
        busy={busy}
        disabled={!online || name.trim().length < 2}
      >
        Save group
      </Button>
      <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

function LotPicker({
  client,
  chosen,
  onClose,
  onChoose,
}: {
  client: EmailGroupsClient;
  chosen: Lot[];
  onClose: () => void;
  onChoose: (lots: Lot[]) => void;
}) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Lot[]>(chosen);
  const [items, setItems] = useState<Lot[]>();
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      client
        .lots(q.trim() || undefined)
        .then((r) => active && setItems(r.items))
        .catch(() => active && setItems([]));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, q]);
  const has = (id: string) => picked.some((l) => l.id === id);
  return (
    <Dialog open onClose={onClose} title="Add lots">
      <div className="lv-buyer-dialog">
        <Input
          label="Search live or scheduled lots"
          value={q}
          placeholder="Lot number or title"
          onChange={(e) => setQ(e.target.value)}
        />
        <p className="lv-buyer-hint">
          Up to {GROUP_MAX_LOTS} lots show as cards with photo, title and
          starting price, linking to the lot page.
        </p>
        <ul className="lv-group-lots">
          {(items ?? []).map((l) => (
            <li key={l.id}>
              <label>
                <input
                  type="checkbox"
                  checked={has(l.id)}
                  disabled={!has(l.id) && picked.length >= GROUP_MAX_LOTS}
                  onChange={(e) =>
                    setPicked((p) =>
                      e.target.checked
                        ? [...p, l]
                        : p.filter((x) => x.id !== l.id),
                    )
                  }
                />
                <span>
                  <b>{l.title}</b>
                  <small>
                    {l.lotNumber} · from {formatNaira(l.startPriceKobo)}
                  </small>
                </span>
              </label>
            </li>
          ))}
          {items && !items.length && (
            <li className="lv-buyer-hint">No live or scheduled lots match.</li>
          )}
        </ul>
        <div className="lv-buyer-dialog-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onChoose(picked)}>
            Add {picked.length === 1 ? '1 lot' : `${picked.length} lots`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function ButtonDialog({
  value,
  onClose,
  onSave,
}: {
  value?: { label: string; path: string };
  onClose: () => void;
  onSave: (value: { label: string; path: string }) => void;
}) {
  const [label, setLabel] = useState(value?.label ?? '');
  const [path, setPath] = useState(value?.path ?? '/');
  const valid =
    label.trim().length >= 2 && /^\/(?!\/)[A-Za-z0-9\-._~/?=&%+]*$/.test(path);
  return (
    <Dialog open onClose={onClose} title="Add a button">
      <form
        className="lv-buyer-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSave({ label: label.trim(), path: path.trim() });
        }}
      >
        <Input
          label="Button text"
          value={label}
          maxLength={40}
          placeholder="See tonight’s phones"
          onChange={(e) => setLabel(e.target.value)}
        />
        <Input
          label="Page on the buyer site"
          value={path}
          hint="For example /search?q=phones or /top-deals"
          onChange={(e) => setPath(e.target.value)}
        />
        <div className="lv-buyer-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid}>
            Add button
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function MembersDialog({
  client,
  filters,
  kind,
  onClose,
}: {
  client: EmailGroupsClient;
  filters: GroupFilters;
  kind: GroupKind;
  onClose: () => void;
}) {
  const pager = useCursor();
  const page = useBatchLoad(
    () => client.members(filters, kind, pager.cursor),
    [client, JSON.stringify(filters), kind, pager.cursor],
  );
  return (
    <Dialog open onClose={onClose} title="Who’s in the group">
      <div className="lv-buyer-dialog">
        {!page.data ? (
          <LoadState error={page.error} onRetry={page.reload} rows />
        ) : (
          <ul className="lv-group-members">
            {page.data.items.map((m) => (
              <li key={m.id}>
                <b>{m.name}</b>
                <small>
                  {m.buyerNumber}
                  {m.hub ? ` · ${m.hub}` : ''}
                </small>
              </li>
            ))}
          </ul>
        )}
        <Pager
          page={pager.page}
          next={!!page.data?.nextCursor}
          onPrevious={pager.previous}
          onNext={() => pager.next(page.data?.nextCursor)}
          label="Group pages"
        />
      </div>
    </Dialog>
  );
}

function RecentGroupEmails({
  rows,
  error,
  onRetry,
  go,
  search,
  onSearch,
  searching,
  pager,
}: {
  rows: GroupCampaignRow[] | undefined;
  error: string;
  onRetry: () => void;
  go: (path: string) => void;
  search: string;
  onSearch: (value: string) => void;
  searching: boolean;
  pager: React.ReactNode;
}) {
  return (
    <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
      <div className="lv-buyer-panel-head">
        <div>
          <h2>Recent group emails</h2>
          <p className="lv-buyer-hint">
            Opened and clicked are estimates; some email apps hide opens.
          </p>
        </div>
        <SearchBox
          label="Search group emails"
          placeholder="Search by subject"
          value={search}
          onChange={onSearch}
        />
      </div>
      {!rows ? (
        <LoadState error={error} onRetry={onRetry} rows />
      ) : !rows.length ? (
        <p className="lv-buyer-empty">
          {searching
            ? 'No group emails match that search.'
            : 'No group emails yet.'}
        </p>
      ) : (
        <div className="lv-setup-table-wrap">
          <table className="lv-setup-table lv-buyer-table">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col" className="lv-setup-right">
                  Sent to
                </th>
                <th scope="col" className="lv-setup-right">
                  Delivered
                </th>
                <th scope="col" className="lv-setup-right">
                  Opened
                </th>
                <th scope="col" className="lv-setup-right">
                  Clicked
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a
                      className="lv-buyer-link lv-buyer-strong"
                      href={'/buyers/email-group/' + r.id}
                      onClick={(e) => {
                        e.preventDefault();
                        go('/buyers/email-group/' + r.id);
                      }}
                    >
                      {r.subject}
                      <small>
                        {r.kind === 'news'
                          ? 'News and offers'
                          : 'Service update'}
                      </small>
                    </a>
                  </td>
                  <td className="lv-setup-right lv-buyer-num">
                    {r.recipientCount === null ? '–' : n(r.recipientCount)}
                  </td>
                  <td className="lv-setup-right lv-buyer-num">
                    {r.sent ? n(r.delivered) : '–'}
                  </td>
                  <td className="lv-setup-right lv-buyer-num">
                    {r.sent ? percent(r.opened, r.delivered || r.sent) : '–'}
                  </td>
                  <td className="lv-setup-right lv-buyer-num">
                    {r.sent && r.clicked
                      ? percent(r.clicked, r.delivered || r.sent)
                      : '–'}
                  </td>
                  <td>
                    <StatusChip status={r.status} />
                    {r.status === 'sent' && r.finishedAt
                      ? ` · ${shortDay.format(new Date(r.finishedAt))}`
                      : r.status === 'scheduled' && r.scheduledFor
                        ? ` · ${dayTime.format(new Date(r.scheduledFor))}`
                        : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="lv-buyer-pad">{pager}</div>
    </section>
  );
}

/** One group email: report, approval and who it went to. */
export function GroupEmailReport({
  id,
  client,
  online,
  go,
  onNotice,
}: {
  id: string;
  client: EmailGroupsClient;
  online: boolean;
  go: (path: string) => void;
  onNotice: (message: string) => void;
}) {
  const [version, setVersion] = useState(0);
  const data = useBatchLoad(
    () => client.campaign(id),
    [client, id, version],
    LIVE_MS,
  );
  const c = data.data;
  const pager = useCursor();
  const [peopleText, setPeopleText] = useState('');
  const [peopleQ, setPeopleQ] = useState('');
  const people = useBatchLoad(
    () => client.recipients(id, pager.cursor, peopleQ || undefined),
    [client, id, pager.cursor, version, peopleQ],
    LIVE_MS,
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      setPeopleQ(peopleText.trim());
      pager.reset();
    }, 300);
    return () => clearTimeout(timer);
  }, [peopleText]);
  const [preview, setPreview] = useState<string>();
  const previewKey = c ? c.id + c.revision : '';
  useEffect(() => {
    if (!c) return;
    let active = true;
    client
      .preview({
        kind: c.kind,
        subject: c.subject,
        message: c.message,
        lotIds: c.lotIds,
        ...(c.button ? { button: c.button } : {}),
      })
      .then((p) => active && setPreview(p.html))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, previewKey]);
  if (!c)
    return (
      <section className="lv-buyer-page">
        <LoadState error={data.error} onRetry={data.reload} />
      </section>
    );
  const done = (message: string) => {
    onNotice(message);
    setVersion((v) => v + 1);
  };
  const editable = c.status === 'draft' || c.status === 'rejected';
  const cancellable = [
    'draft',
    'waiting_approval',
    'scheduled',
    'rejected',
  ].includes(c.status);
  return (
    <section className="lv-buyer-page" aria-labelledby="lv-report-title">
      <nav className="lv-buyer-crumbs" aria-label="Breadcrumb">
        <a
          href="/buyers/email-group"
          onClick={(e) => {
            e.preventDefault();
            go('/buyers/email-group');
          }}
        >
          Email a group
        </a>
        <span aria-hidden="true"> › </span>
        <span aria-current="page">{c.subject}</span>
      </nav>
      <header className="lv-setup-head">
        <div>
          <h1 id="lv-report-title">{c.subject}</h1>
          <p className="lv-buyer-facts">
            <StatusChip status={c.status} />
            <span>
              {c.kind === 'news' ? 'News and offers' : 'Service update'}
            </span>
            <span>by {c.createdBy}</span>
            {c.scheduledFor && (
              <span>
                {c.status === 'sent' ? 'Sent ' : 'Goes '}
                {dayTime.format(new Date(c.finishedAt ?? c.scheduledFor))}
              </span>
            )}
          </p>
        </div>
        <div className="lv-setup-head-actions">
          {editable && (
            <Button
              variant="secondary"
              onClick={() => go('/buyers/email-group?draft=' + c.id)}
            >
              Edit
            </Button>
          )}
          {cancellable && (
            <CancelButton client={client} c={c} online={online} onDone={done} />
          )}
        </div>
      </header>
      {c.status === 'rejected' && c.approvalNote && (
        <p className="lv-group-approval" role="status">
          Rejected by {c.approvedBy ?? 'an admin'}: “{c.approvalNote}”. Edit it
          and send it again, or cancel it.
        </p>
      )}
      {c.canDecide && (
        <Decision client={client} c={c} online={online} onDone={done} />
      )}
      <div className="lv-batch-kpis lv-buyers-kpis">
        {(
          [
            [
              'Sent to',
              c.recipientCount === null ? '–' : n(c.recipientCount),
              'buyers',
            ],
            [
              'Delivered',
              n(c.delivered),
              percent(c.delivered, c.sent) + ' of sent',
            ],
            [
              'Opened',
              percent(c.opened, c.delivered || c.sent),
              `${n(c.opened)} (estimate)`,
            ],
            [
              'Clicked',
              percent(c.clicked, c.delivered || c.sent),
              `${n(c.clicked)} buyers`,
            ],
            ['Bounced', n(c.bounced), 'addresses now marked not reachable'],
          ] as const
        ).map(([label, value, small]) => (
          <div key={label} className="lv-batch-kpi">
            <span>{label}</span>
            <b className="lv-buyer-num">{value}</b>
            <small>{small}</small>
          </div>
        ))}
      </div>
      <div className="lv-group-grid">
        <section className="lv-setup-card lv-setup-card--flush lv-buyer-panel">
          <div className="lv-buyer-panel-head">
            <h2>Who it went to</h2>
            <SearchBox
              label="Search who it went to"
              placeholder="Name or buyer ID"
              value={peopleText}
              onChange={setPeopleText}
            />
          </div>
          {!people.data ? (
            <LoadState error={people.error} onRetry={people.reload} rows />
          ) : !people.data.items.length ? (
            <p className="lv-buyer-empty">
              {peopleQ
                ? 'No one in this send matches that search.'
                : c.status === 'sent' || c.status === 'sending'
                  ? 'Nobody yet.'
                  : 'The group is fixed when sending starts.'}
            </p>
          ) : (
            <ul className="lv-group-members lv-buyer-pad">
              {people.data.items.map((p) => (
                <li key={p.id}>
                  <a
                    className="lv-buyer-link lv-buyer-strong"
                    href={'/buyers/' + p.id + '/emails'}
                    onClick={(e) => {
                      e.preventDefault();
                      go('/buyers/' + p.id + '/emails');
                    }}
                  >
                    {p.name}
                  </a>
                  <small>
                    {p.buyerNumber} · {p.status}
                  </small>
                </li>
              ))}
            </ul>
          )}
          <div className="lv-buyer-pad">
            <Pager
              page={pager.page}
              next={!!people.data?.nextCursor}
              onPrevious={pager.previous}
              onNext={() => pager.next(people.data?.nextCursor)}
              label="Recipient pages"
            />
          </div>
        </section>
        <aside className="lv-group-preview" aria-label="The email">
          {preview ? (
            <div className="lv-setup-card lv-group-preview-card">
              <iframe
                title="Group email as sent"
                sandbox=""
                srcDoc={preview}
                className="lv-send-email-frame"
              />
            </div>
          ) : null}
        </aside>
      </div>
    </section>
  );
}

function Decision({
  client,
  c,
  online,
  onDone,
}: {
  client: EmailGroupsClient;
  c: GroupCampaign;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject'>();
  const [error, setError] = useState('');
  const decide = (decision: 'approve' | 'reject') => {
    setBusy(decision);
    setError('');
    client
      .decide({ id: c.id, expectedRevision: c.revision, decision, note })
      .then((r) => onDone(r.message))
      .catch((failure: unknown) =>
        setError(Object.values(fieldErrors(failure))[0] ?? 'Not saved.'),
      )
      .finally(() => setBusy(undefined));
  };
  return (
    <section className="lv-setup-card lv-group-decision" aria-label="Approval">
      <h2>Waiting for your approval</h2>
      <p className="lv-buyer-hint">
        {c.createdBy} wants to send this to {n(c.recipientCount ?? 0)} buyers
        {c.scheduledFor
          ? ` at ${dayTime.format(new Date(c.scheduledFor))}`
          : ''}
        . Check the email on the right before you decide.
      </p>
      <Textarea
        label="Note"
        hint="At least 3 characters. The writer sees it."
        value={note}
        rows={2}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && (
        <p className="agn-field-error" role="alert">
          {error}
        </p>
      )}
      <div className="lv-buyer-dialog-actions">
        <Button
          variant="secondary"
          className="lv-buyer-danger"
          busy={busy === 'reject'}
          disabled={!online || !!busy || note.trim().length < 3}
          onClick={() => decide('reject')}
        >
          Reject
        </Button>
        <Button
          busy={busy === 'approve'}
          disabled={!online || !!busy || note.trim().length < 3}
          onClick={() => decide('approve')}
        >
          Approve and send
        </Button>
      </div>
    </section>
  );
}

function CancelButton({
  client,
  c,
  online,
  onDone,
}: {
  client: EmailGroupsClient;
  c: GroupCampaign;
  online: boolean;
  onDone: (message: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!asking)
    return (
      <Button
        variant="secondary"
        className="lv-buyer-danger"
        disabled={!online}
        onClick={() => setAsking(true)}
      >
        Cancel email
      </Button>
    );
  return (
    <span className="lv-template-confirm">
      <Button
        variant="danger"
        busy={busy}
        disabled={!online}
        onClick={() => {
          setBusy(true);
          setError('');
          client
            .cancel(c.id, c.revision)
            .then((r) => onDone(r.message))
            .catch((failure: unknown) =>
              setError(
                Object.values(fieldErrors(failure))[0] ?? 'Not cancelled.',
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        Yes, cancel it
      </Button>
      <Button variant="ghost" onClick={() => setAsking(false)}>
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

/** A small search box for lists (live search as you type). */
function SearchBox({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="lv-group-search">
      <span className="sr-only">{label}</span>
      <input
        type="search"
        className="agn-input"
        placeholder={placeholder}
        value={value}
        maxLength={80}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** Group email templates (Settings › Email templates, 2026-12-02). */
function TemplatePicker({
  buyers,
  onClose,
  onChoose,
}: {
  buyers: BuyersAdminClient;
  onClose: () => void;
  onChoose: (template: EmailTemplate) => void;
}) {
  const list = useBatchLoad(() => buyers.templates(true), [buyers]);
  return (
    <Dialog open onClose={onClose} title="Start from a template">
      <div className="lv-buyer-dialog">
        {!list.data ? (
          <LoadState error={list.error} onRetry={list.reload} rows />
        ) : !list.data.items.length ? (
          <p className="lv-buyer-hint">
            No group email templates yet. Write an email and use “Save as a
            template”, or add one in Settings › Email templates.
          </p>
        ) : (
          <ul className="lv-group-lots">
            {list.data.items.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className="lv-group-template"
                  onClick={() => onChoose(t)}
                >
                  <b>{t.name}</b>
                  <small>
                    {t.kind === 'news' ? 'News and offers' : 'Service update'} ·{' '}
                    {t.subject}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="lv-buyer-hint">
          Choosing one replaces the subject and message you have written.
        </p>
        <div className="lv-buyer-dialog-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function SaveTemplateDialog({
  buyers,
  kind,
  subject,
  message,
  onClose,
  onSaved,
}: {
  buyers: BuyersAdminClient;
  kind: GroupKind;
  subject: string;
  message: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef(crypto.randomUUID());
  return (
    <Dialog open onClose={onClose} title="Save as a template">
      <form
        className="lv-buyer-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          buyers
            .saveTemplate({
              idempotencyKey: key.current,
              name,
              subject,
              body: message,
              forGroups: true,
              kind,
            })
            .then(() => onSaved(`Saved “${name.trim()}” as a template.`))
            .catch((failure: unknown) =>
              setError(Object.values(fieldErrors(failure))[0] ?? 'Not saved.'),
            )
            .finally(() => setBusy(false));
        }}
      >
        <Input
          label="Template name"
          placeholder="For example: New phones tonight"
          value={name}
          maxLength={60}
          error={error}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="lv-buyer-hint">
          Saves the type, subject and message (not the group, lots or button).
        </p>
        <div className="lv-buyer-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={name.trim().length < 2}>
            Save template
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
