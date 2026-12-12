'use client';
import { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import {
  TWO_FACTOR_REMINDER_TITLE,
  twoFactorReminderDue,
  twoFactorReminderKey,
  twoFactorReminderSnoozeUntil,
} from '@auction-ng/shared/two-factor-reminder';

function readSnooze(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Calm reminder for accounts without two-step sign-in (2026-12-11). Hidden
 * for a week when closed; gone once `enabled` turns true.
 */
export function TwoFactorReminder({
  ownerId,
  enabled,
  message,
  action,
}: {
  ownerId: string;
  enabled: boolean | undefined;
  message: string;
  action: { label: string; href: string } | { label: string; onClick(): void };
}) {
  const key = twoFactorReminderKey(ownerId);
  // Start hidden: the snooze lives in the browser, so the server render can't
  // know it, and flashing the reminder before hiding it would be worse.
  const [due, setDue] = useState(false);
  useEffect(() => {
    setDue(twoFactorReminderDue(enabled, readSnooze(key), Date.now()));
  }, [enabled, key]);
  if (!due) return null;
  const close = () => {
    try {
      window.localStorage.setItem(
        key,
        twoFactorReminderSnoozeUntil(Date.now()),
      );
    } catch {
      // Private browsing may block storage; still hide it for this visit.
    }
    setDue(false);
  };
  return (
    <aside
      className="agn-two-factor-reminder"
      aria-label="Two-step sign-in reminder"
    >
      <ShieldCheck size={20} strokeWidth={1.75} aria-hidden="true" />
      <div>
        <strong>{TWO_FACTOR_REMINDER_TITLE}</strong>
        <p>{message}</p>
        {'href' in action ? (
          <a className="agn-two-factor-reminder-action" href={action.href}>
            {action.label}
          </a>
        ) : (
          <button
            type="button"
            className="agn-two-factor-reminder-action"
            onClick={action.onClick}
          >
            {action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        className="agn-two-factor-reminder-close"
        aria-label="Hide this reminder for 7 days"
        title="Hide for 7 days"
        onClick={close}
      >
        <X size={20} aria-hidden="true" />
      </button>
    </aside>
  );
}
