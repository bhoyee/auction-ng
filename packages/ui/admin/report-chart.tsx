'use client';
import { useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  formatMetricMoney,
  metricChange,
  type ReportChart as Chart,
} from '@auction-ng/shared';

// Insights › Reports (2026-12-10): one chart for every report. Current period
// solid indigo; the comparison period dashed grey (#A3AAB8). Value labels sit
// on the bars when there are 12 or fewer; every chart has a table view.

const colours = [
  'var(--color-chart-indigo)',
  'var(--color-chart-teal)',
  'var(--color-chart-amber)',
  'var(--color-chart-magenta)',
];
const counts = new Intl.NumberFormat('en-NG');
const scales = [
  { at: 1e11, div: 1e11, word: 'billions', short: 'bn' },
  { at: 1e8, div: 1e8, word: 'millions', short: 'M' },
  { at: 1e5, div: 1e5, word: 'thousands', short: 'k' },
  { at: 0, div: 100, word: '', short: '' },
] as const;
/** The unit a chart's money axis uses, from its largest value (kobo). */
export function moneyScale(max: number) {
  return scales.find((s) => max >= s.at) ?? scales[3];
}
const trim = (v: number) =>
  new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 }).format(v);

export function formatValue(format: Chart['format'], value: number) {
  return format === 'money'
    ? formatMetricMoney(value)
    : format === 'percent'
      ? trim(value) + '%'
      : counts.format(value);
}
function changeText(current: number, previous: number) {
  const change = metricChange(current, previous);
  if (change === null) return '—';
  return `${change >= 0 ? '▲' : '▼'} ${trim(Math.abs(change))}%`;
}

type Row = Record<string, number | string | null>;

export function ReportChart({
  chart,
  compareLabel,
  currentLabel = 'This period',
  emptyText,
  height = 300,
}: {
  chart: Chart;
  /** e.g. "Year before". Null when there is no comparison. */
  compareLabel: string | null;
  currentLabel?: string;
  emptyText: string;
  height?: number;
}) {
  const [table, setTable] = useState(false);
  const comparing = compareLabel !== null && chart.kind === 'bars';
  const keys = chart.series.map((s) => s.key);
  const rows: Row[] = chart.points.map((p) => {
    const row: Row = { label: p.label, bucket: p.bucket };
    for (const k of keys) {
      row[k] = p.values[k] ?? 0;
      if (comparing) row['prev_' + k] = p.previous?.[k] ?? 0;
    }
    return row;
  });
  const values = chart.points.flatMap((p) => [
    ...Object.values(p.values),
    ...(comparing ? Object.values(p.previous ?? {}) : []),
  ]);
  const max =
    chart.kind === 'stacked'
      ? Math.max(
          0,
          ...chart.points.map((p) =>
            Object.values(p.values).reduce((a, b) => a + b, 0),
          ),
        )
      : Math.max(0, ...values);
  const scale = moneyScale(max);
  const axis = (v: number) =>
    chart.format === 'money'
      ? `₦${trim(v / scale.div)}${scale.short}`
      : chart.format === 'percent'
        ? trim(v) + '%'
        : counts.format(v);
  const label = (v: unknown) =>
    typeof v !== 'number' || v === 0
      ? ''
      : chart.format === 'money'
        ? trim(v / scale.div)
        : axis(v);
  const empty = chart.points.every((p) =>
    Object.values(p.values).every((v) => v === 0),
  );
  const first = keys[0] ?? 'value';
  const showLabels = chart.points.length <= 12 && chart.kind === 'bars';
  return (
    <div className="lv-rep-chart">
      <div className="lv-rep-chart-head">
        <div>
          <h2>{chart.title}</h2>
          <p>
            {chart.format === 'money' && scale.word ? `₦ ${scale.word} · ` : ''}
            {comparing
              ? `solid = ${currentLabel.toLowerCase()}, dashed = ${compareLabel.toLowerCase()}`
              : chart.subtitle}
          </p>
        </div>
        <div className="lv-rep-chart-tools">
          <ul className="lv-rep-legend" aria-label="Chart key">
            {chart.kind !== 'bars' ? (
              chart.series.map((s, i) => (
                <li key={s.key}>
                  <i style={{ background: colours[i] }} aria-hidden="true" />
                  {s.label}
                </li>
              ))
            ) : (
              <>
                <li>
                  <i style={{ background: colours[0] }} aria-hidden="true" />
                  {currentLabel}
                </li>
                {comparing && (
                  <li>
                    <i className="lv-rep-legend-dashed" aria-hidden="true" />
                    {compareLabel}
                  </li>
                )}
              </>
            )}
          </ul>
          <button
            type="button"
            className="lv-rep-tool"
            aria-pressed={table}
            onClick={() => setTable((v) => !v)}
          >
            {table ? 'View as chart' : 'View as table'}
          </button>
        </div>
      </div>
      {empty ? (
        <p className="lv-rep-empty">{emptyText}</p>
      ) : table ? (
        <div className="lv-rep-scroll">
          <table className="lv-rep-table">
            <caption className="sr-only">{chart.title}</caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                {chart.series.map((s) => (
                  <th scope="col" key={s.key} className="lv-rep-num">
                    {s.label}
                  </th>
                ))}
                {comparing && (
                  <>
                    <th scope="col" className="lv-rep-num">
                      {compareLabel}
                    </th>
                    <th scope="col" className="lv-rep-num">
                      Change
                    </th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {chart.points.map((p) => (
                <tr key={p.bucket}>
                  <th scope="row">{p.label}</th>
                  {keys.map((k) => (
                    <td key={k} className="lv-rep-num">
                      {formatValue(chart.format, p.values[k] ?? 0)}
                    </td>
                  ))}
                  {comparing && (
                    <>
                      <td className="lv-rep-num">
                        {formatValue(chart.format, p.previous?.[first] ?? 0)}
                      </td>
                      <td className="lv-rep-num">
                        {changeText(
                          p.values[first] ?? 0,
                          p.previous?.[first] ?? 0,
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="lv-rep-plot"
          style={{ height }}
          role="img"
          aria-label={`${chart.title}. A table is available with View as table.`}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart
              data={rows}
              margin={{ top: 22, right: 4, left: 0, bottom: 0 }}
              barCategoryGap={chart.points.length > 24 ? 2 : '18%'}
              barGap={4}
            >
              <CartesianGrid vertical={false} stroke="#EEF0F3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                minTickGap={8}
                tick={{ fontSize: 12, fill: 'var(--color-slate-600)' }}
              />
              <YAxis
                tickFormatter={axis}
                width={64}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 12, fill: 'var(--color-slate-600)' }}
              />
              <Tooltip
                cursor={{ fill: 'var(--color-canvas)' }}
                content={(props: {
                  active?: boolean;
                  payload?: readonly { payload?: unknown }[];
                  label?: unknown;
                }) => {
                  const { active, payload, label: name } = props;
                  if (!active || !payload?.length) return null;
                  const row = payload[0]?.payload as Row | undefined;
                  if (!row) return null;
                  const current = Number(row[first] ?? 0);
                  const before = Number(row['prev_' + first] ?? 0);
                  return (
                    <div className="lv-rep-tip">
                      <b>{String(name)}</b>
                      {chart.series.map((s) => (
                        <span key={s.key}>
                          {s.label}{' '}
                          <strong>
                            {formatValue(chart.format, Number(row[s.key] ?? 0))}
                          </strong>
                        </span>
                      ))}
                      {comparing && (
                        <>
                          <span>
                            {compareLabel}{' '}
                            <strong>{formatValue(chart.format, before)}</strong>
                          </span>
                          <span>
                            Change{' '}
                            <strong>{changeText(current, before)}</strong>
                          </span>
                        </>
                      )}
                    </div>
                  );
                }}
              />
              {comparing &&
                keys.map((k) => (
                  <Bar
                    key={'prev_' + k}
                    dataKey={'prev_' + k}
                    name={compareLabel ?? ''}
                    fill="transparent"
                    stroke="var(--color-chart-previous)"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                ))}
              {chart.kind === 'lines' &&
                keys.map((k, i) => (
                  <Line
                    key={k}
                    type="monotone"
                    dataKey={k}
                    name={chart.series[i]?.label ?? k}
                    stroke={colours[i] ?? colours[0]}
                    strokeWidth={2}
                    dot={chart.points.length <= 31}
                    isAnimationActive={false}
                  />
                ))}
              {chart.kind !== 'lines' &&
                keys.map((k, i) => (
                  <Bar
                    key={k}
                    dataKey={k}
                    name={chart.series[i]?.label ?? k}
                    stackId={chart.kind === 'stacked' ? 'all' : undefined}
                    fill={colours[i] ?? colours[0]}
                    radius={
                      chart.kind === 'stacked' && i < keys.length - 1
                        ? 0
                        : [4, 4, 0, 0]
                    }
                    isAnimationActive={false}
                  >
                    {showLabels && (
                      <LabelList
                        dataKey={k}
                        position="top"
                        formatter={label}
                        className="lv-rep-bar-label"
                      />
                    )}
                  </Bar>
                ))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
