'use client';
import {
  formatSupportMinutes,
  supportCategoryLabels,
  supportChannelLabels,
  supportPriorityLabels,
  supportSlaView,
  supportTicketStateLabels,
  type SupportCategory,
  type SupportChannel,
  type SupportPriority,
  type SupportTicketRow,
  type SupportTicketState,
} from '@auction-ng/shared';

// Small shared pieces for Support › Inbox and All tickets (2026-12-05).

const lagosTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const lagosDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
});
const lagosKey = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(d);

/** 07:31 today, Yesterday, or 4 Dec. */
export function shortWhen(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (lagosKey(at) === lagosKey(now)) return lagosTime.format(at);
  if (lagosKey(at) === lagosKey(new Date(now.getTime() - 86_400_000)))
    return 'Yesterday';
  return lagosDate.format(at);
}
/** Today, Yesterday or 4 Dec, for day separators. */
export function dayLabel(iso: string, now = new Date()) {
  const at = new Date(iso);
  if (lagosKey(at) === lagosKey(now)) return 'Today';
  if (lagosKey(at) === lagosKey(new Date(now.getTime() - 86_400_000)))
    return 'Yesterday';
  return lagosDate.format(at);
}
export const timeOf = (iso: string) => lagosTime.format(new Date(iso));
export const sameLagosDay = (a: string, b: string) =>
  lagosKey(new Date(a)) === lagosKey(new Date(b));

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    (
      (parts[0]?.[0] ?? '') +
      (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')
    ).toUpperCase() || '?'
  );
}
/** A steady colour per person, from the brand palette. */
export function tone(id: string) {
  let n = 0;
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n % 6;
}
export function Avatar({
  id,
  name,
  presence,
  size = 'md',
}: {
  id: string;
  name: string;
  presence?: 'online' | 'away' | 'offline';
  size?: 'sm' | 'md' | 'lg';
}) {
  return (
    <span className="lv-sp-avatar" data-tone={tone(id)} data-size={size}>
      {initials(name)}
      {presence && (
        <span
          className="lv-sp-dot"
          data-presence={presence}
          aria-label={
            presence === 'online'
              ? 'Online'
              : presence === 'away'
                ? 'Away'
                : 'Offline'
          }
        />
      )}
    </span>
  );
}

export function ChannelBadge({ channel }: { channel: SupportChannel }) {
  return (
    <span className="lv-sp-badge" data-channel={channel}>
      {supportChannelLabels[channel]}
    </span>
  );
}
export function StateBadge({
  state,
  pastSla,
  assistantSolved,
}: {
  state: SupportTicketState;
  pastSla?: boolean;
  assistantSolved?: boolean;
}) {
  if (pastSla)
    return (
      <span className="lv-sp-state" data-state="past">
        Past SLA
      </span>
    );
  return (
    <span className="lv-sp-state" data-state={state}>
      {assistantSolved && (state === 'solved' || state === 'closed')
        ? 'Solved by assistant'
        : supportTicketStateLabels[state]}
    </span>
  );
}
export function PriorityText({ priority }: { priority: SupportPriority }) {
  return (
    <span className="lv-sp-priority" data-priority={priority}>
      {supportPriorityLabels[priority]}
    </span>
  );
}
export const categoryLabel = (category: string | null) =>
  category
    ? (supportCategoryLabels[category as SupportCategory] ?? 'Other')
    : 'Other';

/** "38m left", "Past by 40m", "9m waiting", "paused" or "—". */
export function SlaText({
  row,
  now,
}: {
  row: Pick<
    SupportTicketRow,
    'state' | 'channel' | 'slaDueAt' | 'waitingSince'
  >;
  now: Date;
}) {
  const view = supportSlaView({
    state: row.state,
    channel: row.channel,
    dueAt: row.slaDueAt ? new Date(row.slaDueAt) : null,
    now,
  });
  if (view.tone === 'breached')
    return (
      <b className="lv-sp-sla" data-tone="breached">
        Past by {formatSupportMinutes(view.minutes)}
      </b>
    );
  if (row.state === 'waiting' && row.waitingSince) {
    const waited = Math.max(
      0,
      Math.floor(
        (now.getTime() - new Date(row.waitingSince).getTime()) / 60_000,
      ),
    );
    return (
      <b className="lv-sp-sla" data-tone={waited >= 5 ? 'breached' : 'soon'}>
        {formatSupportMinutes(waited)} waiting
      </b>
    );
  }
  if (view.tone === 'paused')
    return (
      <span className="lv-sp-sla" data-tone="paused">
        paused
      </span>
    );
  if (view.tone === 'none')
    return (
      <span className="lv-sp-sla" data-tone="none">
        —
      </span>
    );
  return (
    <b className="lv-sp-sla" data-tone={view.tone}>
      {formatSupportMinutes(view.minutes)} left
    </b>
  );
}
export function isPastSla(row: Pick<SupportTicketRow, 'slaDueAt'>, now: Date) {
  return !!row.slaDueAt && new Date(row.slaDueAt).getTime() < now.getTime();
}
/** Minutes after midnight as "8am" or "8:30pm". */
export function clockLabel(minutes: number) {
  const h = Math.floor(minutes / 60) % 24,
    m = minutes % 60;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}
export function hoursSentence(hours: {
  opensMinute: number;
  closesMinute: number;
  openDays: number[];
}) {
  const days =
    hours.openDays.length === 7
      ? 'every day'
      : hours.openDays.length === 5 &&
          [1, 2, 3, 4, 5].every((d) => hours.openDays.includes(d))
        ? 'Monday to Friday'
        : hours.openDays
            .map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d])
            .join(', ');
  return `Support hours ${clockLabel(hours.opensMinute)}–${clockLabel(hours.closesMinute)}, ${days}.`;
}
export function newKey() {
  return crypto.randomUUID();
}
