'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  EXPORT_KEEP_DAYS,
  formatMetricMoney,
  watDay,
  type CustomExportSpec,
  type DatasetCatalogue,
  type DatasetId,
  type DatasetPreview,
  type ExportJob,
  type ExportRequest,
  type ReportId,
  type ReportQuery,
  type ReportResponse,
} from '@auction-ng/shared';
import type { createReportsClient } from '@auction-ng/api-client/reports';
import { ApiError } from '@auction-ng/api-client/auth';
import { Button } from '@auction-ng/ui/web/button';
import { Toast } from '@auction-ng/ui/web/toast';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileText,
} from '@auction-ng/ui/web/icons';
import { useBatchLoad } from '../batches/batch-ui';

// Report files and the custom export builder (Reports part 3, 2026-12-11).
// Files are made in the background; this page watches the ones you asked
// for and offers the download as soon as each is ready.

type Client = ReturnType<typeof createReportsClient>;
type Notice = {
  tone: 'success' | 'error' | 'info';
  text: string;
  jobId?: string;
};
type NewExport =
  | Omit<Extract<ExportRequest, { kind: 'report' }>, 'idempotencyKey'>
  | Omit<Extract<ExportRequest, { kind: 'custom' }>, 'idempotencyKey'>;
type ExportsApi = {
  jobs: ExportJob[] | undefined;
  listError: string;
  reload: () => void;
  start: (request: NewExport) => Promise<boolean>;
  download: (id: string) => void;
  busy: boolean;
};
const ExportsContext = createContext<ExportsApi | null>(null);
const errorText = (cause: unknown) =>
  cause instanceof ApiError
    ? cause.message
    : 'Couldn’t reach the server. Check your connection and try again.';

export function ExportsProvider({
  client,
  online,
  children,
}: {
  client: Client;
  online: boolean;
  children: ReactNode;
}) {
  const [jobs, setJobs] = useState<ExportJob[]>();
  const [listError, setListError] = useState('');
  const [watching, setWatching] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    client
      .exports()
      .then((list) => {
        setJobs(list.items);
        setListError('');
      })
      .catch((cause: unknown) => setListError(errorText(cause)));
  }, [client]);
  useEffect(reload, [reload]);
  // Watch the files asked for on this page until each is ready or fails.
  useEffect(() => {
    if (!watching.length || !online) return;
    const timer = window.setInterval(() => {
      for (const id of watching)
        client
          .exportJob(id)
          .then((job) => {
            if (job.status === 'ready')
              setNotice({
                tone: 'success',
                text: `${job.title} is ready.`,
                jobId: job.id,
              });
            else if (job.status === 'failed')
              setNotice({
                tone: 'error',
                text: `${job.title} didn’t finish. ${job.error ?? ''}`.trim(),
              });
            else return;
            setWatching((list) => list.filter((x) => x !== id));
            reload();
          })
          .catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [client, online, watching, reload]);

  const start = useCallback(
    async (request: NewExport) => {
      setBusy(true);
      try {
        const job = await client.createExport({
          ...request,
          idempotencyKey: crypto.randomUUID(),
        } as ExportRequest);
        setWatching((list) => [...list, job.id]);
        setNotice({
          tone: 'info',
          text: `Preparing ${job.title}. We’ll tell you here and in your notifications when it’s ready.`,
        });
        reload();
        return true;
      } catch (cause) {
        setNotice({ tone: 'error', text: errorText(cause) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [client, reload],
  );
  const download = useCallback(
    (id: string) => {
      client
        .exportLink(id)
        .then((link) => {
          const a = document.createElement('a');
          a.href = link.url;
          a.rel = 'noopener';
          document.body.append(a);
          a.click();
          a.remove();
        })
        .catch((cause: unknown) => {
          setNotice({ tone: 'error', text: errorText(cause) });
          reload();
        });
    },
    [client, reload],
  );
  const api = useMemo(
    () => ({ jobs, listError, reload, start, download, busy }),
    [jobs, listError, reload, start, download, busy],
  );
  return (
    <ExportsContext.Provider value={api}>
      {children}
      {notice && (
        <Toast floating tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
          {notice.jobId && (
            <>
              {' '}
              <button
                type="button"
                className="lv-rep-toast-action"
                onClick={() => {
                  if (notice.jobId) download(notice.jobId);
                  setNotice(null);
                }}
              >
                <Download size={16} aria-hidden="true" /> Download
              </button>
            </>
          )}
        </Toast>
      )}
    </ExportsContext.Provider>
  );
}
export function useExports() {
  const api = useContext(ExportsContext);
  if (!api) throw Error('Exports are outside their provider.');
  return api;
}

/** The report header's Export menu: Excel, PDF, or one table as CSV. */
export function ExportMenu({
  report,
  query,
  data,
  online,
}: {
  report: ReportId;
  query: ReportQuery;
  data: ReportResponse | undefined;
  online: boolean;
}) {
  const { start, busy } = useExports();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const pick = (format: 'xlsx' | 'pdf' | 'csv', table?: string) => {
    setOpen(false);
    void start({ kind: 'report', format, report, query, table });
  };
  const tables = data
    ? [{ id: 'chart', title: data.chart.title }, ...data.tables]
    : [];
  return (
    <div className="lv-rep-export" ref={box}>
      <Button
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={!online || busy || !data || data.status !== 'ready'}
        onClick={() => setOpen((v) => !v)}
      >
        Export <ChevronDown size={16} aria-hidden="true" />
      </Button>
      {open && (
        <div className="lv-rep-menu" role="menu" aria-label="Export">
          <button type="button" role="menuitem" onClick={() => pick('xlsx')}>
            <FileSpreadsheet size={18} aria-hidden="true" />
            <span>
              <b>Excel</b>
              <small>A summary sheet and one sheet per table</small>
            </span>
          </button>
          <button type="button" role="menuitem" onClick={() => pick('pdf')}>
            <FileText size={18} aria-hidden="true" />
            <span>
              <b>PDF</b>
              <small>A4 landscape, to print or share</small>
            </span>
          </button>
          <p className="lv-rep-menu-label">CSV · one table per file</p>
          {tables.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitem"
              onClick={() => pick('csv', t.id)}
            >
              <Download size={18} aria-hidden="true" />
              <span>
                <b>{t.title}</b>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const statusText: Record<ExportJob['status'], string> = {
  queued: 'Waiting',
  running: 'Making the file',
  ready: 'Ready',
  failed: 'Didn’t finish',
  expired: 'Deleted after 7 days',
};
function size(bytes: number | null) {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
const when = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** The files you asked for in the last while, newest first. */
export function ExportsList({ online }: { online: boolean }) {
  const { jobs, listError, reload, download } = useExports();
  // Keep "Making the file" honest while something is still running.
  useEffect(() => {
    if (!jobs?.some((j) => j.status === 'queued' || j.status === 'running'))
      return;
    const timer = window.setInterval(reload, 5000);
    return () => window.clearInterval(timer);
  }, [jobs, reload]);
  return (
    <section className="lv-rep-card" aria-labelledby="lv-rep-exports-title">
      <header className="lv-rep-card-head">
        <div>
          <h2 id="lv-rep-exports-title">Your exports</h2>
          <p>
            Files are kept for {EXPORT_KEEP_DAYS} days. Only you can download
            the files you asked for.
          </p>
        </div>
      </header>
      {listError && !jobs ? (
        <div className="lv-rep-state" role="alert">
          <p>{listError}</p>
          <Button variant="secondary" onClick={reload}>
            Try again
          </Button>
        </div>
      ) : !jobs ? (
        <div className="lv-rep-shimmer lv-rep-shimmer--rows" aria-busy="true" />
      ) : jobs.length === 0 ? (
        <p className="lv-rep-empty">
          No exports yet. Use Export on any report, or build your own.
        </p>
      ) : (
        <div className="lv-rep-scroll">
          <table className="lv-rep-table lv-rep-exports">
            <caption className="sr-only">Your exports</caption>
            <thead>
              <tr>
                <th scope="col">Export</th>
                <th scope="col">Asked for</th>
                <th scope="col">Status</th>
                <th scope="col" className="lv-rep-num">
                  Size
                </th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <th scope="row">
                    {j.title}
                    {j.rowCount !== null && (
                      <small>
                        {j.rowCount.toLocaleString('en-NG')} rows
                        {j.truncated ? ' · stopped at the limit' : ''}
                      </small>
                    )}
                  </th>
                  <td>{when.format(new Date(j.createdAt))}</td>
                  <td>
                    <span className={'lv-rep-chip is-' + j.status}>
                      {statusText[j.status]}
                    </span>
                    {j.status === 'failed' && j.error && (
                      <small className="lv-rep-why">{j.error}</small>
                    )}
                  </td>
                  <td className="lv-rep-num">{size(j.byteSize)}</td>
                  <td className="lv-rep-act">
                    {j.status === 'ready' && (
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={!online}
                        onClick={() => download(j.id)}
                        aria-label={`Download ${j.title}`}
                      >
                        <Download size={16} aria-hidden="true" /> Download
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The dashed overview card that opens the builder. */
export function CustomExportCard({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="lv-rep-card lv-rep-custom-card">
      <h2>Custom export</h2>
      <p>
        Pick a table, columns, filters and dates, then download CSV or Excel
      </p>
      <Button variant="secondary" onClick={onOpen}>
        Build an export
      </Button>
    </div>
  );
}

function previewCell(
  type: DatasetPreview['columns'][number]['type'],
  value: string | number | null,
) {
  if (value === null || value === '') return '—';
  if (typeof value === 'number')
    return type === 'money'
      ? formatMetricMoney(value)
      : value.toLocaleString('en-NG');
  return value;
}
const statusLabel = (s: string) =>
  (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, ' ');
const daysAgo = (n: number) => {
  const d = new Date(watDay() + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/** Reports › Custom export: pick a dataset, columns and filters. */
export function ExportBuilder({
  client,
  online,
  onBack,
}: {
  client: Client;
  online: boolean;
  onBack: () => void;
}) {
  const { start, busy } = useExports();
  const load = useBatchLoad<DatasetCatalogue>(
    () => client.datasets(),
    [client],
    600_000,
  );
  const catalogue = load.data;
  const [dataset, setDataset] = useState<DatasetId>();
  const chosen =
    catalogue?.datasets.find((d) => d.id === dataset) ?? catalogue?.datasets[0];
  const [columns, setColumns] = useState<string[]>([]);
  const [from, setFrom] = useState(() => daysAgo(29));
  const [to, setTo] = useState(() => watDay());
  const [status, setStatus] = useState('');
  const [location, setLocation] = useState('');
  const [category, setCategory] = useState('');
  const [preview, setPreview] = useState<DatasetPreview>();
  const [previewing, setPreviewing] = useState(false);
  const [error, setError] = useState('');
  // A new dataset starts with its usual columns and no filters.
  useEffect(() => {
    if (!chosen) return;
    setColumns(chosen.columns.filter((c) => c.standard).map((c) => c.key));
    setStatus('');
    setLocation('');
    setCategory('');
    setPreview(undefined);
    setError('');
  }, [chosen]);
  const spec = (): CustomExportSpec | null => {
    if (!chosen) return null;
    if (!columns.length) {
      setError('Tick at least one column.');
      return null;
    }
    if (!from || !to || from > to) {
      setError('Pick a start date on or before the end date.');
      return null;
    }
    return {
      dataset: chosen.id,
      // Columns stay in the dataset's order, whatever order they were ticked.
      columns: chosen.columns
        .map((c) => c.key)
        .filter((k) => columns.includes(k)),
      from,
      to,
      ...(status ? { status } : {}),
      ...(location ? { location } : {}),
      ...(category ? { category } : {}),
    };
  };
  const runPreview = async () => {
    const s = spec();
    if (!s) return;
    setError('');
    setPreviewing(true);
    try {
      setPreview(await client.previewDataset(s));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPreviewing(false);
    }
  };
  const queue = (format: 'csv' | 'xlsx') => {
    const s = spec();
    if (!s) return;
    setError('');
    void start({ kind: 'custom', format, spec: s });
  };
  const today = watDay();
  return (
    <section aria-labelledby="lv-rep-title">
      <header className="lv-rep-head">
        <div>
          <button type="button" className="lv-rep-back" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" /> Reports
          </button>
          <h1 id="lv-rep-title">Custom export</h1>
          <p className="lv-rep-desc">
            Pick a table, columns, filters and dates, preview the first 50 rows,
            then download CSV or Excel · up to{' '}
            {(catalogue?.maxRows ?? 1_000_000).toLocaleString('en-NG')} rows per
            file
          </p>
        </div>
      </header>
      {load.error && !catalogue ? (
        <div className="lv-rep-card lv-rep-state" role="alert">
          <p>{load.error}</p>
          <Button variant="secondary" onClick={load.reload}>
            Try again
          </Button>
        </div>
      ) : !catalogue ? (
        <div className="lv-rep-card lv-rep-shimmer lv-rep-shimmer--chart" />
      ) : !chosen ? (
        <div className="lv-rep-card lv-rep-state" role="status">
          <p>
            Your role can’t export any of this data yet. Ask an admin for
            access.
          </p>
        </div>
      ) : (
        <>
          <div className="lv-rep-card lv-rep-builder">
            <div className="lv-rep-fields">
              <label>
                <span>Data</span>
                <select
                  className="agn-input"
                  value={chosen.id}
                  onChange={(e) => setDataset(e.target.value as DatasetId)}
                >
                  {catalogue.datasets.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <small>{chosen.blurb}</small>
              </label>
              <label>
                <span>From ({chosen.dateLabel.toLowerCase()})</span>
                <input
                  className="agn-input"
                  type="date"
                  value={from}
                  max={today}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </label>
              <label>
                <span>To</span>
                <input
                  className="agn-input"
                  type="date"
                  value={to}
                  max={today}
                  onChange={(e) => setTo(e.target.value)}
                />
              </label>
              {chosen.filters.includes('status') && (
                <label>
                  <span>Status</span>
                  <select
                    className="agn-input"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    <option value="">Any status</option>
                    {chosen.statuses.map((s) => (
                      <option key={s} value={s}>
                        {statusLabel(s)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {chosen.filters.includes('location') && (
                <label>
                  <span>Location</span>
                  <select
                    className="agn-input"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                  >
                    <option value="">All locations</option>
                    {catalogue.locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {chosen.filters.includes('category') && (
                <label>
                  <span>Category</span>
                  <select
                    className="agn-input"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  >
                    <option value="">All categories</option>
                    {catalogue.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <fieldset className="lv-rep-columns">
              <legend>
                Columns
                <span>
                  <button
                    type="button"
                    onClick={() => setColumns(chosen.columns.map((c) => c.key))}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setColumns(
                        chosen.columns
                          .filter((c) => c.standard)
                          .map((c) => c.key),
                      )
                    }
                  >
                    Usual
                  </button>
                </span>
              </legend>
              {chosen.columns.map((c) => (
                <label key={c.key}>
                  <input
                    type="checkbox"
                    checked={columns.includes(c.key)}
                    onChange={(e) =>
                      setColumns((list) =>
                        e.target.checked
                          ? [...list, c.key]
                          : list.filter((k) => k !== c.key),
                      )
                    }
                  />
                  <span>
                    {c.label}
                    {c.masked && <small> · masked</small>}
                  </span>
                </label>
              ))}
              <p className="lv-rep-columns-note">
                Only columns your role may see are listed. Phone numbers are
                masked unless your role can see full contact details.
              </p>
            </fieldset>
            {error && (
              <p className="lv-rep-error" role="alert">
                {error}
              </p>
            )}
            <div className="lv-rep-builder-actions">
              <Button
                variant="secondary"
                disabled={!online || previewing}
                onClick={() => void runPreview()}
              >
                {previewing ? 'Loading preview…' : 'Preview first 50 rows'}
              </Button>
              <span>
                <Button
                  variant="secondary"
                  disabled={!online || busy}
                  onClick={() => queue('csv')}
                >
                  <Download size={16} aria-hidden="true" /> Download CSV
                </Button>
                <Button
                  disabled={!online || busy}
                  onClick={() => queue('xlsx')}
                >
                  <FileSpreadsheet size={16} aria-hidden="true" /> Download
                  Excel
                </Button>
              </span>
            </div>
          </div>
          {preview && (
            <section className="lv-rep-card" aria-labelledby="lv-rep-preview">
              <header className="lv-rep-card-head">
                <div>
                  <h2 id="lv-rep-preview">Preview</h2>
                  <p>
                    {preview.rows.length === 0
                      ? 'Nothing matches these filters.'
                      : `The first ${preview.rows.length.toLocaleString('en-NG')} rows${preview.more ? ' · the file has more' : ''} · times in Lagos (WAT)`}
                  </p>
                </div>
              </header>
              {preview.rows.length > 0 && (
                <div className="lv-rep-scroll">
                  <table className="lv-rep-table">
                    <caption className="sr-only">Preview</caption>
                    <thead>
                      <tr>
                        {preview.columns.map((c) => (
                          <th
                            key={c.key}
                            scope="col"
                            className={
                              ['money', 'count', 'minutes'].includes(c.type)
                                ? 'lv-rep-num'
                                : undefined
                            }
                          >
                            {c.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((row, i) => (
                        <tr key={i}>
                          {row.map((value, j) => {
                            const c = preview.columns[j];
                            return (
                              <td
                                key={c?.key ?? j}
                                className={
                                  c &&
                                  ['money', 'count', 'minutes'].includes(c.type)
                                    ? 'lv-rep-num'
                                    : undefined
                                }
                              >
                                {c ? previewCell(c.type, value) : value}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
          <ExportsList online={online} />
        </>
      )}
    </section>
  );
}
