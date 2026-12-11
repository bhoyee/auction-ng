'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  canOpenReport,
  compactNaira,
  formatMetricMoney,
  reportCompareLabels,
  reportCompares,
  reportDescriptions,
  reportFilters,
  reportIds,
  reportPath,
  reportPeriodLabels,
  reportPeriods,
  reportQuerySchema,
  watDay,
  type ReportCompare,
  type ReportDrill,
  type ReportGroup,
  type ReportId,
  type ReportPeriod,
  type ReportQuery,
  type ReportResponse,
  type ReportsOverview,
} from '@auction-ng/shared';
import { createReportsClient } from '@auction-ng/api-client/reports';
import { ApiError } from '@auction-ng/api-client/auth';
import { ReportChart } from '@auction-ng/ui/admin/report-chart';
import { Button } from '@auction-ng/ui/web/button';
import { ChevronRight, X } from '@auction-ng/ui/web/icons';
import { useBatchLoad } from '../batches/batch-ui';
import {
  BarSpark,
  Heatmap,
  KpiCard,
  KpiSkeleton,
  ReportTableCard,
  cellText,
} from './report-parts';
import {
  CustomExportCard,
  ExportBuilder,
  ExportMenu,
  ExportsList,
  ExportsProvider,
} from './report-exports';
import {
  ScheduleButton,
  SchedulesList,
  SchedulesProvider,
} from './report-schedules';

// Insights › Reports (owner brief 2026-12-10). /reports is the overview;
// /reports/<report>?period=…&group=…&compare=… opens one report with every
// setting in the address, so a shared link opens the same view.

type Client = ReturnType<typeof createReportsClient>;
const emptyText: Record<ReportId, string> = {
  sales: 'No sales in this period.',
  auctions: 'No lots closed in this period.',
  inventory: 'No batch stock in this period.',
  buyers: 'No bids in this period.',
  finance: 'No fees earned in this period.',
  operations: 'No items collected in this period.',
  support: 'No tickets in this period.',
};
const groupLabels: Record<ReportGroup, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
};

type Page = ReportId | 'overview' | 'export' | 'schedules';
function readPath(): { page: Page; query: ReportQuery } {
  const segment = window.location.pathname.split('/')[2] ?? '';
  const page: Page = (reportIds as readonly string[]).includes(segment)
    ? (segment as ReportId)
    : segment === 'export' || segment === 'schedules'
      ? segment
      : 'overview';
  const raw = Object.fromEntries(new URLSearchParams(window.location.search));
  const parsed = reportQuerySchema.safeParse(raw);
  return {
    page,
    query: parsed.success ? parsed.data : reportQuerySchema.parse({}),
  };
}
const errorText = (cause: unknown) =>
  cause instanceof ApiError
    ? cause.message
    : 'Couldn’t load this. Check your connection and try again.';

export function ReportsArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
  permissions,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
  permissions: readonly string[];
}) {
  const client = useMemo(
    () => createReportsClient(apiUrl, { accessToken, deviceId }),
    [apiUrl, accessToken, deviceId],
  );
  const [state, setState] = useState(() => readPath());
  useEffect(() => {
    const sync = () => setState(readPath());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const go = useCallback((page: Page, query?: Partial<ReportQuery>) => {
    history.pushState(
      null,
      '',
      page === 'export' || page === 'schedules'
        ? '/reports/' + page
        : reportPath(page, query ?? {}),
    );
    setState(readPath());
    window.scrollTo({ top: 0 });
  }, []);
  const allowed = reportIds.filter((r) => canOpenReport(r, permissions));
  const manage = permissions.includes('reports.manage');
  const report =
    state.page === 'overview' ||
    state.page === 'export' ||
    state.page === 'schedules'
      ? null
      : state.page;
  return (
    <ExportsProvider client={client} online={online}>
      <SchedulesProvider client={client} online={online}>
        <div className="lv-rep">
          <nav className="lv-rep-nav" aria-label="Reports">
            <p>Reports</p>
            <a
              href="/reports"
              aria-current={state.page === 'overview' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                go('overview');
              }}
            >
              Overview
            </a>
            {allowed.map((r) => (
              <a
                key={r}
                href={'/reports/' + r}
                aria-current={state.page === r ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(r);
                }}
              >
                {reportDescriptions[r].name}
              </a>
            ))}
          </nav>
          <div className="lv-rep-main">
            {!online && (
              <p className="lv-setup-inline-note" role="status">
                You’re offline. Figures are from your last connection.
              </p>
            )}
            {state.page === 'overview' ? (
              <Overview
                client={client}
                online={online}
                onOpen={(r) => go(r)}
                onBuild={manage ? () => go('export') : null}
                manage={manage}
              />
            ) : state.page === 'schedules' ? (
              manage ? (
                <section aria-labelledby="lv-rep-title">
                  <header className="lv-rep-head">
                    <div>
                      <p className="lv-rep-crumb">Reports</p>
                      <h1 id="lv-rep-title">Scheduled reports</h1>
                      <p className="lv-rep-desc">
                        Reports emailed to admins on a schedule
                      </p>
                    </div>
                  </header>
                  <SchedulesList client={client} online={online} />
                </section>
              ) : (
                <div className="lv-rep-card lv-rep-state" role="alert">
                  <h1>You can’t schedule reports</h1>
                  <p>
                    Your account does not have permission to schedule reports.
                    Ask an admin for access.
                  </p>
                </div>
              )
            ) : state.page === 'export' ? (
              manage ? (
                <ExportBuilder
                  client={client}
                  online={online}
                  onBack={() => go('overview')}
                />
              ) : (
                <div className="lv-rep-card lv-rep-state" role="alert">
                  <h1>You can’t build exports</h1>
                  <p>
                    Your account does not have permission to build custom
                    exports. Ask an admin for access.
                  </p>
                </div>
              )
            ) : !canOpenReport(state.page, permissions) ? (
              <div className="lv-rep-card lv-rep-state" role="alert">
                <h1>You can’t open this report</h1>
                <p>
                  Your account does not have permission to see the{' '}
                  {reportDescriptions[state.page].name} report. Ask an admin for
                  access.
                </p>
              </div>
            ) : report ? (
              <ReportPage
                key={state.page}
                report={report}
                client={client}
                online={online}
                manage={manage}
                query={state.query}
                onQuery={(query) => {
                  history.replaceState(null, '', reportPath(report, query));
                  setState(readPath());
                }}
              />
            ) : null}
          </div>
        </div>
      </SchedulesProvider>
    </ExportsProvider>
  );
}

function Overview({
  client,
  online,
  onOpen,
  onBuild,
  manage,
}: {
  client: Client;
  online: boolean;
  onOpen: (report: ReportId) => void;
  onBuild: (() => void) | null;
  manage: boolean;
}) {
  const load = useBatchLoad<ReportsOverview>(() => client.overview(), [client]);
  return (
    <section aria-labelledby="lv-rep-title">
      <header className="lv-rep-head">
        <div>
          <p className="lv-rep-crumb">Insights</p>
          <h1 id="lv-rep-title">Reports</h1>
          <p className="lv-rep-desc">
            Seven reports, each with filters, comparisons and tables you can
            export · numbers match the dashboards exactly
          </p>
        </div>
        {onBuild && (
          <div className="lv-rep-head-actions">
            <Button variant="secondary" onClick={onBuild}>
              Build an export
            </Button>
          </div>
        )}
      </header>
      {load.error && !load.data ? (
        <div className="lv-rep-card lv-rep-state" role="alert">
          <p>{load.error}</p>
          <Button variant="secondary" onClick={load.reload}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="lv-rep-cards">
          {(load.data?.cards ?? Array.from({ length: 4 }, () => null)).map(
            (card, i) =>
              card ? (
                <button
                  key={card.report}
                  type="button"
                  className="lv-rep-card lv-rep-report-card"
                  disabled={!card.available}
                  onClick={() => onOpen(card.report)}
                >
                  <span className="lv-rep-report-name">
                    {reportDescriptions[card.report].name}
                    {card.available && (
                      <span className="lv-rep-open">
                        Open <ChevronRight size={14} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                  <span className="lv-rep-report-blurb">
                    {reportDescriptions[card.report].blurb}
                  </span>
                  <span className="lv-rep-report-foot">
                    <span>
                      {card.value !== null && (
                        <b
                          title={
                            card.format === 'money'
                              ? formatMetricMoney(card.value)
                              : undefined
                          }
                        >
                          {card.format === 'money'
                            ? compactNaira(card.value)
                            : card.format === 'percent'
                              ? `${card.value.toLocaleString('en-NG')}%`
                              : card.value.toLocaleString('en-NG')}
                        </b>
                      )}
                      <small>{card.label}</small>
                    </span>
                    {card.spark.length > 0 && (
                      <BarSpark values={card.spark} label={card.label} />
                    )}
                  </span>
                </button>
              ) : (
                <div key={i} className="lv-rep-card lv-rep-report-card">
                  <KpiSkeleton />
                </div>
              ),
          )}
          {load.data && onBuild && <CustomExportCard onOpen={onBuild} />}
        </div>
      )}
      {manage && <SchedulesList client={client} online={online} />}
      <ExportsList online={online} />
    </section>
  );
}

function ReportPage({
  report,
  client,
  online,
  manage,
  query,
  onQuery,
}: {
  report: ReportId;
  client: Client;
  online: boolean;
  manage: boolean;
  query: ReportQuery;
  onQuery: (query: ReportQuery) => void;
}) {
  const [customFrom, setCustomFrom] = useState(query.from ?? '');
  const [customTo, setCustomTo] = useState(query.to ?? '');
  const [drill, setDrill] = useState<{ id: string; name: string } | null>(null);
  const key = JSON.stringify(query);
  const load = useBatchLoad<ReportResponse>(
    () => client.report(report, query),
    [client, key],
    300_000,
  );
  const d = load.data;
  const set = (patch: Partial<ReportQuery>) => {
    const next = { ...query, ...patch };
    if (next.period !== 'custom') {
      delete next.from;
      delete next.to;
    }
    if ('period' in patch) delete next.group;
    onQuery(next);
  };
  const against = d?.range.previousFrom
    ? reportCompareLabels[query.compare]
    : null;
  const name = reportDescriptions[report].name;
  const uses = reportFilters[report];
  const today = watDay();
  return (
    <section aria-labelledby="lv-rep-title">
      <header className="lv-rep-head">
        <div>
          <p className="lv-rep-crumb">Reports</p>
          <h1 id="lv-rep-title">{name}</h1>
          <p className="lv-rep-desc">
            {d ? d.description : ' '}
            {d?.updatedAt && (
              <>
                {' '}
                · updated{' '}
                {new Intl.DateTimeFormat('en-GB', {
                  timeZone: 'Africa/Lagos',
                  hour: 'numeric',
                  minute: '2-digit',
                  hour12: true,
                }).format(new Date(d.updatedAt))}
              </>
            )}
          </p>
        </div>
        <div className="lv-rep-head-actions">
          {manage && (
            <ScheduleButton report={report} query={query} online={online} />
          )}
          <ExportMenu report={report} query={query} data={d} online={online} />
        </div>
      </header>
      <div className="lv-rep-controls">
        <div className="lv-fin-periods" role="group" aria-label="Period">
          {reportPeriods.map((p: ReportPeriod) => (
            <button
              key={p}
              type="button"
              aria-pressed={query.period === p}
              onClick={() =>
                p === 'custom'
                  ? set({
                      period: 'custom',
                      from: customFrom || d?.range.from || today,
                      to: customTo || d?.range.to || today,
                    })
                  : set({ period: p })
              }
            >
              {reportPeriodLabels[p]}
            </button>
          ))}
        </div>
        {uses.groups && (
          <div className="lv-fin-periods" role="group" aria-label="Group by">
            {(['day', 'week', 'month'] as const).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={d?.range.group === g}
                disabled={!!d && !d.range.groups.includes(g)}
                onClick={() => set({ group: g })}
              >
                {groupLabels[g]}
              </button>
            ))}
          </div>
        )}
        <label className="lv-rep-pick">
          <span>Compare:</span>
          <select
            value={query.compare}
            onChange={(e) => set({ compare: e.target.value as ReportCompare })}
          >
            {reportCompares.map((c) => (
              <option key={c} value={c}>
                {c === 'none' ? 'none' : reportCompareLabels[c]}
              </option>
            ))}
          </select>
        </label>
        {uses.location && (
          <label className="lv-rep-pick">
            <span>Location:</span>
            <select
              value={query.location}
              onChange={(e) => set({ location: e.target.value })}
            >
              <option value="all">All</option>
              {d?.filters.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {uses.category && (
          <label className="lv-rep-pick">
            <span>Category:</span>
            <select
              value={query.category}
              onChange={(e) => set({ category: e.target.value })}
            >
              <option value="all">All</option>
              {d?.filters.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {query.period === 'custom' && (
        <form
          className="lv-rep-custom"
          onSubmit={(e) => {
            e.preventDefault();
            set({ period: 'custom', from: customFrom, to: customTo });
          }}
        >
          <label>
            From
            <input
              className="agn-input"
              type="date"
              value={customFrom || query.from || ''}
              max={today}
              onChange={(e) => setCustomFrom(e.target.value)}
            />
          </label>
          <label>
            To
            <input
              className="agn-input"
              type="date"
              value={customTo || query.to || ''}
              max={today}
              onChange={(e) => setCustomTo(e.target.value)}
            />
          </label>
          <Button type="submit" variant="secondary">
            Show these dates
          </Button>
        </form>
      )}
      {load.error && (
        <div className="lv-rep-card lv-rep-state" role="alert">
          <p>{load.error}</p>
          <Button variant="secondary" onClick={load.reload}>
            Try again
          </Button>
        </div>
      )}
      {!d && !load.error ? (
        <>
          <div className="lv-rep-kpis">
            {[0, 1, 2, 3].map((i) => (
              <KpiSkeleton key={i} />
            ))}
          </div>
          <div className="lv-rep-card lv-rep-shimmer lv-rep-shimmer--chart" />
        </>
      ) : d && d.status === 'preparing' ? (
        <div className="lv-rep-card lv-rep-state" role="status">
          <p>
            Report figures are being prepared for the first time. They appear
            here within five minutes.
          </p>
        </div>
      ) : d ? (
        <div aria-busy={load.loading} className="lv-rep-body">
          <div className="lv-rep-kpis">
            {d.kpis.map((k) => (
              <KpiCard key={k.metric} kpi={k} against={against} />
            ))}
          </div>
          <section className="lv-rep-card">
            <ReportChart
              chart={d.chart}
              compareLabel={against ? capital(against) : null}
              currentLabel={
                query.compare === 'prev_year' && query.period === 'last12m'
                  ? 'This year'
                  : 'This period'
              }
              emptyText={emptyText[report]}
            />
          </section>
          {d.tables[0] && (
            <ReportTableCard
              table={d.tables[0]}
              fileName={`${report}-${d.tables[0].id}-${d.range.from}-to-${d.range.to}`}
              drilled={drill?.id ?? null}
              onDrill={(id, label) =>
                setDrill((current) =>
                  current?.id === id ? null : { id, name: label },
                )
              }
            />
          )}
          {drill && (
            <DrillCard
              key={drill.id + key}
              client={client}
              id={drill.id}
              query={query}
              against={against}
              onClose={() => setDrill(null)}
            />
          )}
          <div className={d.heatmap ? 'lv-rep-pair' : 'lv-rep-stack'}>
            {d.heatmap && <Heatmap heat={d.heatmap} />}
            {d.tables.slice(1).map((t) => (
              <ReportTableCard
                key={t.id}
                table={t}
                fileName={`${report}-${t.id}-${d.range.from}-to-${d.range.to}`}
              />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function DrillCard({
  client,
  id,
  query,
  against,
  onClose,
}: {
  client: Client;
  id: string;
  query: ReportQuery;
  against: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<ReportDrill>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    client
      .salesDrill('category', id, query)
      .then((value) => active && setData(value))
      .catch((cause: unknown) => active && setError(errorText(cause)));
    return () => {
      active = false;
    };
  }, [client, id, query, attempt]);
  const money = { key: 'hammer', label: 'Hammer', format: 'money' as const };
  return (
    <section
      className="lv-rep-card lv-rep-drill"
      aria-label={data ? `${data.name} drill-down` : 'Drill-down'}
    >
      <button
        type="button"
        className="lv-rep-close"
        onClick={onClose}
        aria-label="Close drill-down"
      >
        <X size={18} aria-hidden="true" />
      </button>
      {error ? (
        <div className="lv-rep-state" role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div
          className="lv-rep-shimmer lv-rep-shimmer--chart"
          aria-busy="true"
        />
      ) : (
        <>
          <ReportChart
            chart={data.chart}
            compareLabel={against ? capital(against) : null}
            emptyText={`No ${data.name} sales in this period.`}
            height={220}
          />
          <h3 className="lv-rep-subhead">Top lots in {data.name}</h3>
          {data.topLots.length === 0 ? (
            <p className="lv-rep-empty">No lots sold in this period.</p>
          ) : (
            <div className="lv-rep-scroll">
              <table className="lv-rep-table">
                <caption className="sr-only">Top lots in {data.name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Lot</th>
                    <th scope="col">Item</th>
                    <th scope="col">Closed</th>
                    <th scope="col" className="lv-rep-num">
                      Hammer
                    </th>
                    <th scope="col" className="lv-rep-num">
                      Retail
                    </th>
                    <th scope="col" className="lv-rep-num">
                      Bids
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.topLots.map((l) => (
                    <tr key={l.id}>
                      <th scope="row">
                        <a href={'/lots/' + l.id}>{l.lotNumber}</a>
                      </th>
                      <td>{l.title}</td>
                      <td>
                        {new Intl.DateTimeFormat('en-GB', {
                          timeZone: 'UTC',
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        }).format(new Date(l.closedOn + 'T00:00:00Z'))}
                      </td>
                      <td className="lv-rep-num">
                        {cellText(money, l.hammerKobo, true)}
                      </td>
                      <td className="lv-rep-num">
                        {cellText(money, l.retailKobo, true)}
                      </td>
                      <td className="lv-rep-num">{l.bids}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
