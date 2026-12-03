'use client';
import { useState } from 'react';
import {
  expenseStatusLabels,
  formatNaira,
  type ExpenseStatus,
} from '@auction-ng/shared';
import { fieldErrors } from '../batches/batch-ui';

/** Two decimals always, so columns of money line up. */
export function money(kobo: number) {
  const text = formatNaira(kobo);
  return text.includes('.') ? text : text + '.00';
}
/** A typed Naira amount as kobo; undefined when it isn't one. */
export function nairaValue(text: string) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(
    text.replace(/[₦,\s]/g, ''),
  );
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
/** Kobo as an editable Naira value: "12500" or "12500.50". */
export const nairaText = (kobo: number) =>
  kobo % 100 ? (kobo / 100).toFixed(2) : String(kobo / 100);
export const typingNaira = (text: string) =>
  /^[0-9,]*(?:\.[0-9]{0,2})?$/.test(text);

const wat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const short = wat({ day: 'numeric', month: 'short' });
const long = wat({ day: 'numeric', month: 'short', year: 'numeric' });
const monthName = wat({ month: 'long', year: 'numeric' });
/** A YYYY-MM-DD date as "6 Nov". */
export const onDay = (date: string) => short.format(new Date(date));
export const onLongDay = (date: string) => long.format(new Date(date));
/** A YYYY-MM month as "November 2026". */
export const monthLabel = (month: string) =>
  monthName.format(new Date(month + '-01'));
export const when = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
/** The twelve months up to this one, newest first. */
export function recentMonths(current: string) {
  const [y, m] = current.split('-').map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return d.toISOString().slice(0, 7);
  });
}

const tones: Record<ExpenseStatus, string> = {
  recorded: 'green',
  pending: 'amber',
  rejected: 'red',
  voided: 'grey',
};
export function ExpenseStatusPill({ status }: { status: ExpenseStatus }) {
  return (
    <span className="lv-setup-pill" data-tone={tones[status]}>
      <span aria-hidden="true">●</span> {expenseStatusLabels[status]}
    </span>
  );
}

/** One confirmed change with its retry key: a retry never applies it twice. */
export function useChange(onDone: (message: string) => void) {
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  return {
    busy,
    errors,
    clear: () => setErrors({}),
    run: async (work: (key: string) => Promise<{ message: string }>) => {
      setBusy(true);
      setErrors({});
      try {
        const done = await work(key);
        setKey(crypto.randomUUID());
        setBusy(false);
        onDone(done.message);
      } catch (failure) {
        const next = fieldErrors(failure);
        // Only an unconfirmed request keeps its key.
        if (!next.form?.includes('couldn’t be confirmed'))
          setKey(crypto.randomUUID());
        setErrors(next);
        setBusy(false);
      }
    },
  };
}
