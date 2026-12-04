'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  CircleAlert,
  CreditCard,
  Landmark,
  LockKeyhole,
} from 'lucide-react';
import { Button } from './button';

export function WalletNotice({
  children,
  onRetry,
}: {
  children: ReactNode;
  onRetry: () => void;
}) {
  return (
    <div className="agn-wallet-notice" role="alert">
      <CircleAlert size={22} aria-hidden="true" />
      <p>{children}</p>
      <Button variant="ghost" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/**
 * Finance put the wallet on hold. Never shows the staff reason; points the
 * buyer to support (owner wording, 2026-12-04).
 */
export function WalletHoldNotice({
  children,
  supportHref = '/customer-service',
}: {
  children: ReactNode;
  supportHref?: string;
}) {
  return (
    <div className="agn-wallet-hold" role="status">
      <LockKeyhole size={20} aria-hidden="true" />
      <p>
        {children} <a href={supportHref}>Contact support</a>
      </p>
    </div>
  );
}

export function WalletHistoryPanel({
  children,
  label = 'Transactions',
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <section className="agn-wallet-history" aria-label={label}>
      {children}
    </section>
  );
}

export function WalletTable({
  label,
  columns,
  children,
}: {
  label: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <div
      className="agn-wallet-table-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className="agn-wallet-table">
        <caption className="agn-sr-only">{label}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function WalletBalanceArea({ children }: { children: ReactNode }) {
  return <div className="agn-wallet-balance-area">{children}</div>;
}
export function WalletMethodBadge({
  method,
}: {
  method: 'card' | 'checkout_transfer' | 'bank_transfer';
}) {
  const Icon = method === 'card' ? CreditCard : Landmark;
  return (
    <span
      className={`agn-wallet-method-badge agn-wallet-method-badge--${method}`}
    >
      <Icon size={14} aria-hidden="true" />
      {method === 'card'
        ? 'Card'
        : method === 'checkout_transfer'
          ? 'One-time transfer'
          : 'Personal account transfer'}
    </span>
  );
}
export function WalletWithdrawalHeading({
  minimum,
  daily,
}: {
  minimum?: ReactNode;
  daily?: ReactNode;
}) {
  return (
    <div className="agn-wallet-withdraw-heading-row">
      <h2 className="agn-wallet-withdraw-heading">Withdraw funds</h2>
      {minimum && daily && (
        <div className="agn-wallet-limits">
          <span>
            Min <strong>{minimum}</strong>
          </span>
          <span>
            Daily limit <strong>{daily}</strong> in total
          </span>
        </div>
      )}
      {/* Refunds and payouts (owner 2026-12-04): large withdrawals wait for
          a finance approval; the amount is set by admins, so no figure here. */}
      {minimum && daily && (
        <p className="agn-wallet-limits-note">
          Larger withdrawals are checked by our team first and may take
          longer.
        </p>
      )}
    </div>
  );
}

export type WalletTone = 'info' | 'warning' | 'success' | 'danger' | 'muted';
export function WalletTag({
  children,
  compact = false,
  tone = 'info',
  onClick,
}: {
  children: ReactNode;
  compact?: boolean;
  tone?: WalletTone;
  onClick?: () => void;
}) {
  const className = `agn-wallet-tag agn-wallet-tag--${tone}`;
  return onClick ? (
    <button
      type="button"
      className={`${className}${compact ? ' agn-wallet-tag--compact' : ''}`}
      onClick={onClick}
    >
      {compact ? <span className={className}>{children}</span> : children}
    </button>
  ) : (
    <span className={className}>{children}</span>
  );
}

export function WalletPagination({
  page,
  size,
  hasNext,
  onPrevious,
  onNext,
}: {
  page: number;
  size: number;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <nav className="agn-wallet-pagination" aria-label="Table pagination">
      <Button
        variant="primary"
        size="small"
        disabled={page === 1}
        onClick={onPrevious}
      >
        Previous
      </Button>
      <span role="status">
        Page {page}
        <span>{size} per page</span>
      </span>
      <Button
        variant="primary"
        size="small"
        disabled={!hasNext}
        onClick={onNext}
      >
        Next
      </Button>
    </nav>
  );
}

const methods = [
  { value: 'transfer', label: 'One-time bank transfer' },
  { value: 'local', label: 'Nigerian card' },
  { value: 'international', label: 'International card' },
] as const;
export type WalletPaymentMethod = (typeof methods)[number]['value'];

// Keep the three local choices mounted: opening this control never waits on a bank API.
export function WalletPaymentSelect({
  value,
  onChange,
  disabled,
}: {
  value: WalletPaymentMethod;
  onChange: (value: WalletPaymentMethod) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  function select(method: WalletPaymentMethod) {
    if (disabled) return;
    onChange(method);
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    root.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div
      ref={root}
      className="agn-field agn-wallet-method"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <span id={`${id}-label`}>Payment method</span>
      <button
        ref={trigger}
        type="button"
        className="agn-input"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-expanded={open}
        aria-controls={`${id}-choices`}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span id={`${id}-value`}>
          {methods.find((method) => method.value === value)?.label}
        </span>
        <ChevronDown size={20} aria-hidden="true" />
      </button>
      <fieldset id={`${id}-choices`} hidden={!open}>
        <legend className="agn-sr-only">Payment method</legend>
        {methods.map((method) => (
          <label
            key={method.value}
            onPointerDown={(event) => event.preventDefault()}
            onClick={(event) => {
              if (event.target instanceof HTMLInputElement) return;
              event.preventDefault();
              select(method.value);
            }}
          >
            <input
              type="radio"
              name={id}
              value={method.value}
              checked={value === method.value}
              disabled={disabled}
              onChange={() => select(method.value)}
            />
            <span>{method.label}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}
