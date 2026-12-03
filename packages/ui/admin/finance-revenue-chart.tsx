'use client';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMetricMoney } from '@auction-ng/shared';
import { compactMoney } from './overview-widgets';

// Finance overview (Finance part 3, 2026-12-03): net revenue's parts by
// month. Delivery is left out on purpose (owner, 2026-12-01).
export type RevenueMonth = {
  month: string;
  premium: number;
  lotFees: number;
  storageFees: number;
  cancellationFees: number;
};
const parts = [
  ['premium', 'Buyer premium', 'var(--color-chart-indigo)'],
  ['lotFees', 'Lot fees', 'var(--color-chart-teal)'],
  ['storageFees', 'Storage fees', 'var(--color-chart-amber)'],
  ['cancellationFees', 'Cancellation charges', 'var(--color-chart-previous)'],
] as const;
const monthName = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  month: 'short',
  year: '2-digit',
});
const label = (month: string) => monthName.format(new Date(month + '-01'));
const money = (v: unknown) =>
  typeof v === 'number' ? formatMetricMoney(v) : '–';

export function FinanceRevenueChart({ rows }: { rows: RevenueMonth[] }) {
  const [table, setTable] = useState(false);
  const empty = rows.every((r) => parts.every(([key]) => !r[key]));
  return (
    <div className="lv-fin-chart-wrap">
      <div className="lv-fin-chart-tools">
        <ul className="lv-fin-legend" aria-label="Chart key">
          {parts.map(([key, name]) => (
            <li key={key} data-part={key}>
              <i aria-hidden="true" />
              {name}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="lv-setup-link"
          onClick={() => setTable((v) => !v)}
        >
          {table ? 'View chart' : 'View as table'}
        </button>
      </div>
      {empty ? (
        <p className="lv-fin-empty">No fees earned in these months.</p>
      ) : table ? (
        <div className="lv-fin-table-wrap">
          <table>
            <caption className="sr-only">Net revenue parts by month</caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                {parts.map(([key, name]) => (
                  <th key={key} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month}>
                  <th scope="row">{label(r.month)}</th>
                  <td>{money(r.premium)}</td>
                  <td>{money(r.lotFees)}</td>
                  <td>{money(r.storageFees)}</td>
                  <td>{money(r.cancellationFees)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="lv-fin-chart"
          role="img"
          aria-label="Net revenue parts by month. A table is available with View as table."
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={rows}
              margin={{ top: 8, right: 4, left: -12, bottom: 0 }}
            >
              <CartesianGrid vertical={false} stroke="var(--color-line)" />
              <XAxis
                dataKey="month"
                tickFormatter={label}
                tickLine={false}
                axisLine={false}
                minTickGap={8}
              />
              <YAxis
                tickFormatter={(v: number) => compactMoney(v)}
                width={64}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                formatter={money}
                labelFormatter={(v) => label(String(v))}
                cursor={{ fill: 'var(--color-canvas)' }}
              />
              {parts.map(([key, name, colour], i) => (
                <Bar
                  key={key}
                  dataKey={key}
                  name={name}
                  stackId="revenue"
                  fill={colour}
                  isAnimationActive={false}
                  radius={i === parts.length - 1 ? [4, 4, 0, 0] : 0}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
