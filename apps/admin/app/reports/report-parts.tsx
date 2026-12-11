'use client';
import { useMemo, useState } from 'react';
import {
  changeIsGood,
  compactNaira,
  formatMetricMoney,
  heatBlocks,
  heatWeekdays,
  reportChange,
  type ReportColumn,
  type ReportHeatmap,
  type ReportKpi,
  type ReportTable,
} from '@auction-ng/shared';
import { exportRows } from '@auction-ng/ui/admin/overview-widgets';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Download,
  Info,
} from '@auction-ng/ui/web/icons';

// Insights › Reports (2026-12-10): the pieces every report page shares.

const counts = new Intl.NumberFormat('en-NG');
const oneDecimal = new Intl.NumberFormat('en-NG', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Money on a card: ₦1M and above compact, with the exact amount on hover. */
function Money({ kobo }: { kobo: number }) {
  return Math.abs(kobo) >= 100_000_000 ? (
    <span title={formatMetricMoney(kobo)}>{compactNaira(kobo)}</span>
  ) : (
    <span>{formatMetricMoney(kobo)}</span>
  );
}
export function kpiText(kpi: ReportKpi, value: number) {
  switch (kpi.format) {
    case 'money':
      return formatMetricMoney(value);
    case 'percent':
      return oneDecimal.format(value) + '%';
    case 'days':
      return `${oneDecimal.format(value)} days`;
    case 'minutes':
      return `${counts.format(Math.round(value))} min`;
    default:
      return counts.format(value);
  }
}

export function KpiCard({
  kpi,
  against,
}: {
  kpi: ReportKpi;
  /** "year before", or null without a comparison. */
  against: string | null;
}) {
  const change = reportChange(kpi.format, kpi.value, kpi.previous);
  const good = change ? changeIsGood(kpi.good, change.value) : null;
  const Arrow = change && change.value < 0 ? ArrowDown : ArrowUp;
  const tail = kpi.note ?? (against ? `vs ${against}` : null);
  return (
    <div className="lv-rep-kpi">
      <span className="lv-rep-kpi-label">
        {kpi.label}
        <span className="lv-rep-info" title={kpi.definition} tabIndex={0}>
          <Info size={14} aria-hidden="true" />
          <span className="sr-only">{kpi.definition}</span>
        </span>
      </span>
      <b>
        {kpi.value === null ? (
          '—'
        ) : kpi.format === 'money' ? (
          <Money kobo={kpi.value} />
        ) : (
          kpiText(kpi, kpi.value)
        )}
      </b>
      <small>
        {change ? (
          <span
            className="lv-rep-change"
            data-tone={good === null ? 'info' : good ? 'good' : 'bad'}
          >
            <Arrow size={13} aria-hidden="true" />
            {oneDecimal.format(Math.abs(change.value)).replace(/\.0$/, '')}
            {change.unit === '%' ? '%' : ' pts'}
            <span className="sr-only">
              {change.value >= 0 ? ' up' : ' down'}
            </span>
          </span>
        ) : against ? (
          <span
            className="lv-rep-muted"
            title="There is nothing to compare with in that period."
          >
            —
          </span>
        ) : null}
        {tail && (change || against) ? ' · ' : ''}
        {tail && <span className="lv-rep-muted">{tail}</span>}
      </small>
    </div>
  );
}

export function KpiSkeleton() {
  return (
    <div className="lv-rep-kpi" aria-hidden="true">
      <span className="lv-rep-shimmer" style={{ width: '50%' }} />
      <span className="lv-rep-shimmer lv-rep-shimmer--big" />
      <span className="lv-rep-shimmer" style={{ width: '70%' }} />
    </div>
  );
}

/** A table cell as text, and as CSV. */
export function cellText(column: ReportColumn, value: unknown, exact = false) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value !== 'number') return String(value);
  switch (column.format) {
    case 'money':
      // ₦1M and above reads better compact; the exact value is on hover.
      return !exact && Math.abs(value) >= 100_000_000
        ? compactNaira(value)
        : formatMetricMoney(value);
    case 'percent':
      return oneDecimal.format(value) + '%';
    case 'days':
      return oneDecimal.format(value);
    case 'minutes':
      return counts.format(Math.round(value));
    default:
      return counts.format(value);
  }
}
const csvValue = (column: ReportColumn, value: unknown) =>
  typeof value === 'number'
    ? column.format === 'money'
      ? value / 100
      : value
    : value === null || value === undefined
      ? ''
      : String(value);

export function ReportTableCard({
  table,
  fileName,
  onDrill,
  drilled,
  className = '',
}: {
  table: ReportTable;
  fileName: string;
  onDrill?: (id: string, name: string) => void;
  drilled?: string | null;
  className?: string;
}) {
  const [sort, setSort] = useState<{ key: string; down: boolean } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return table.rows;
    const sorted = [...table.rows].sort((a, b) => {
      const x = a.cells[sort.key];
      const y = b.cells[sort.key];
      if (typeof x === 'number' && typeof y === 'number') return x - y;
      return String(x ?? '').localeCompare(String(y ?? ''));
    });
    return sort.down ? sorted.reverse() : sorted;
  }, [table.rows, sort]);
  const shareMax = Math.max(
    1,
    ...table.columns
      .filter((c) => c.share)
      .flatMap((c) => table.rows.map((r) => Number(r.cells[c.key] ?? 0))),
  );
  const drill = table.drill && onDrill ? onDrill : null;
  return (
    <section className={'lv-rep-card ' + className}>
      <header className="lv-rep-card-head">
        <div>
          <h2>{table.title}</h2>
          <p>{table.subtitle}</p>
        </div>
        {table.rows.length > 0 && (
          <button
            type="button"
            className="lv-rep-tool"
            onClick={() =>
              exportRows(
                fileName,
                table.columns.map(
                  (c) => c.label + (c.format === 'money' ? ' (₦)' : ''),
                ),
                [
                  ...rows.map((r) =>
                    table.columns.map((c) => csvValue(c, r.cells[c.key])),
                  ),
                  ...(table.totals
                    ? [
                        table.columns.map((c) =>
                          csvValue(c, table.totals?.[c.key]),
                        ),
                      ]
                    : []),
                ] as (string | number | null)[][],
              )
            }
          >
            <Download size={16} aria-hidden="true" /> Export table
          </button>
        )}
      </header>
      {table.rows.length === 0 ? (
        <p className="lv-rep-empty">Nothing to show in this period.</p>
      ) : (
        <div className="lv-rep-scroll">
          <table className="lv-rep-table">
            <caption className="sr-only">{table.title}</caption>
            <thead>
              <tr>
                {table.columns.map((c) => {
                  const active = sort?.key === c.key;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      className={c.format === 'text' ? '' : 'lv-rep-num'}
                      aria-sort={
                        active
                          ? sort.down
                            ? 'descending'
                            : 'ascending'
                          : 'none'
                      }
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSort((s) =>
                            s?.key === c.key
                              ? { key: c.key, down: !s.down }
                              : { key: c.key, down: c.format !== 'text' },
                          )
                        }
                      >
                        {c.label}
                        {active &&
                          (sort.down ? (
                            <ChevronDown size={14} aria-hidden="true" />
                          ) : (
                            <ChevronUp size={14} aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className={drill ? 'is-clickable' : undefined}
                  aria-selected={drill ? drilled === r.id : undefined}
                  onClick={
                    drill
                      ? () => drill(r.id, String(r.cells.name ?? ''))
                      : undefined
                  }
                >
                  {table.columns.map((c, i) => {
                    const value = r.cells[c.key];
                    const text = cellText(c, value);
                    const content = c.share ? (
                      <span className="lv-rep-share">
                        <i aria-hidden="true">
                          <i
                            style={{
                              width: `${Math.max(2, (Number(value ?? 0) / shareMax) * 100)}%`,
                            }}
                          />
                        </i>
                        {text}
                      </span>
                    ) : (
                      text
                    );
                    return i === 0 ? (
                      <th key={c.key} scope="row">
                        {drill ? (
                          <button
                            type="button"
                            className="lv-rep-row-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              drill(r.id, String(value ?? ''));
                            }}
                          >
                            {content}
                          </button>
                        ) : (
                          content
                        )}
                      </th>
                    ) : (
                      <td
                        key={c.key}
                        className={
                          c.format === 'text' ? undefined : 'lv-rep-num'
                        }
                        title={
                          c.format === 'money' && typeof value === 'number'
                            ? cellText(c, value, true)
                            : undefined
                        }
                      >
                        {content}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            {table.totals && (
              <tfoot>
                <tr>
                  {table.columns.map((c, i) =>
                    i === 0 ? (
                      <th key={c.key} scope="row">
                        {cellText(c, table.totals?.[c.key])}
                      </th>
                    ) : (
                      <td
                        key={c.key}
                        className={
                          c.format === 'text' ? undefined : 'lv-rep-num'
                        }
                      >
                        {cellText(c, table.totals?.[c.key])}
                      </td>
                    ),
                  )}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      {table.note && <p className="lv-rep-note">{table.note}</p>}
    </section>
  );
}

/** Seven shades of indigo, light to dark, by where a value sits. */
function shade(value: number, low: number, high: number) {
  if (high <= low) return 3;
  return Math.min(6, Math.floor(((value - low) / (high - low)) * 7));
}
export function Heatmap({ heat }: { heat: ReportHeatmap }) {
  const values = heat.cells.flat().filter((v): v is number => v !== null);
  const low = Math.min(...values);
  const high = Math.max(...values);
  return (
    <section className="lv-rep-card lv-rep-heat-card">
      <header className="lv-rep-card-head">
        <div>
          <h2>{heat.title}</h2>
          <p>{heat.subtitle}</p>
        </div>
      </header>
      {values.length === 0 ? (
        <p className="lv-rep-empty">No lots ended in this period.</p>
      ) : (
        <div className="lv-rep-scroll">
          <table className="lv-rep-heat">
            <caption className="sr-only">
              Average bids per lot by weekday and the 3-hour block the lot ended
              in
            </caption>
            <thead>
              <tr>
                <td />
                {heatBlocks.map((b) => (
                  <th key={b} scope="col">
                    {b}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {heat.cells.map((row, d) => (
                <tr key={heatWeekdays[d]}>
                  <th scope="row">{heatWeekdays[d]}</th>
                  {row.map((v, b) => (
                    <td
                      key={b}
                      className={
                        v === null
                          ? 'lv-rep-heat-none'
                          : 'lv-rep-heat-' + shade(v, low, high)
                      }
                    >
                      {v === null ? '—' : oneDecimal.format(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {heat.takeaway && <p className="lv-rep-note">{heat.takeaway}</p>}
    </section>
  );
}

/** Twelve tiny bars, the last one indigo. */
export function BarSpark({
  values,
  label,
}: {
  values: number[];
  label: string;
}) {
  const high = Math.max(1, ...values);
  return (
    <svg
      viewBox="0 0 72 36"
      className="lv-rep-spark"
      role="img"
      aria-label={label}
    >
      {values.map((v, i) => {
        const h = Math.max(2, (v / high) * 34);
        return (
          <rect
            key={i}
            x={i * 6}
            y={36 - h}
            width={3}
            height={h}
            rx={1}
            className={i === values.length - 1 ? 'is-last' : undefined}
          />
        );
      })}
    </svg>
  );
}
