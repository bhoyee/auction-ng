import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import {
  compactNaira,
  formatMetricMoney,
  heatBlocks,
  heatWeekdays,
  reportChange,
  reportDescriptions,
  type ReportChart,
  type ReportColumn,
  type ReportKpi,
  type ReportResponse,
  type ReportTable,
} from '@auction-ng/shared';
import { csvCell } from '../../security/csv';
import { font } from '../../invoices/invoice-pdf';

// Report files (Reports part 3, 2026-12-11): the same numbers the report
// screen shows, as Excel (a summary sheet plus one sheet per table), one CSV
// per table, or an A4 landscape PDF. Nothing is worked out again here.

export type ExportMeta = {
  company: string;
  generatedBy: string;
  generatedAt: Date;
};

const counts = new Intl.NumberFormat('en-NG');
const oneDecimal = new Intl.NumberFormat('en-NG', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const lagos = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
export const generatedLine = (meta: ExportMeta) =>
  `Generated ${lagos.format(meta.generatedAt).replace(',', '')} WAT by ${meta.generatedBy}`;

type Format = ReportColumn['format'] | ReportKpi['format'];
function valueText(format: Format, value: unknown, compact = true) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string') return value;
  if (typeof value !== 'number') return String(value);
  switch (format) {
    case 'money':
      return compact && Math.abs(value) >= 100_000_000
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
function changeText(kpi: ReportKpi) {
  const change = reportChange(kpi.format, kpi.value, kpi.previous);
  if (!change) return '';
  const sign = change.value > 0 ? '+' : change.value < 0 ? '−' : '';
  // As on the report screen: one decimal, without a trailing ".0".
  const size = oneDecimal.format(Math.abs(change.value)).replace(/\.0$/, '');
  return `${sign}${size}${change.unit === '%' ? '%' : ' pts'}`;
}
const reportName = (r: ReportResponse) =>
  reportDescriptions[r.report].name + ' report';
/** The headline numbers as text, for the body of a report email. */
export const kpiSummary = (r: ReportResponse) =>
  r.kpis.map((k) => ({
    label: k.label,
    value: valueText(k.format, k.value, false),
    change: changeText(k),
    note: k.note,
  }));

// ---------------------------------------------------------------- Excel --

const NUMBER_FORMAT: Record<Format, string> = {
  money: '"₦"#,##0.00',
  count: '#,##0',
  percent: '0.0%',
  days: '0.0',
  minutes: '#,##0',
  text: '@',
};
/** A value as an Excel cell: money in naira, percentages as fractions. */
function excelValue(format: Format, value: unknown) {
  if (typeof value !== 'number') return value ?? null;
  if (format === 'money') return value / 100;
  if (format === 'percent') return value / 100;
  return value;
}
function sheetName(title: string, used: Set<string>) {
  const base =
    title
      .replace(/[[\]:*?/\\]/g, ' ')
      .slice(0, 28)
      .trim() || 'Sheet';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  used.add(name.toLowerCase());
  return name;
}
function header(sheet: ExcelJS.Worksheet, labels: string[]) {
  const row = sheet.addRow(labels);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1C2A6B' },
    };
  });
  sheet.views = [{ state: 'frozen', ySplit: row.number }];
}
function tableSheet(
  book: ExcelJS.Workbook,
  table: ReportTable,
  used: Set<string>,
) {
  const sheet = book.addWorksheet(sheetName(table.title, used));
  sheet.addRow([table.title]).font = { bold: true, size: 13 };
  if (table.subtitle) sheet.addRow([table.subtitle]);
  if (table.note) sheet.addRow([table.note]);
  sheet.addRow([]);
  header(
    sheet,
    table.columns.map((c) => c.label + (c.format === 'money' ? ' (₦)' : '')),
  );
  const put = (cells: Record<string, unknown>, bold = false) => {
    const row = sheet.addRow(
      table.columns.map((c) => excelValue(c.format, cells[c.key])),
    );
    table.columns.forEach((c, i) => {
      row.getCell(i + 1).numFmt = NUMBER_FORMAT[c.format];
    });
    if (bold) row.font = { bold: true };
  };
  for (const r of table.rows) put(r.cells);
  if (table.totals) put(table.totals, true);
  table.columns.forEach((c, i) => {
    sheet.getColumn(i + 1).width = c.format === 'text' ? 28 : 16;
  });
}
function chartRows(chart: ReportChart) {
  const hasPrevious = chart.points.some((p) => p.previous);
  const labels = [
    'Period',
    ...chart.series.map((s) => s.label),
    ...(hasPrevious ? chart.series.map((s) => s.label + ' (before)') : []),
  ];
  const rows = chart.points.map((p) => [
    p.label,
    ...chart.series.map((s) => p.values[s.key] ?? null),
    ...(hasPrevious
      ? chart.series.map((s) => p.previous?.[s.key] ?? null)
      : []),
  ]);
  return { labels, rows };
}

export async function reportXlsx(r: ReportResponse, meta: ExportMeta) {
  const book = new ExcelJS.Workbook();
  book.creator = meta.company;
  book.created = meta.generatedAt;
  const used = new Set<string>();
  const summary = book.addWorksheet(sheetName('Summary', used));
  summary.addRow([meta.company]).font = { bold: true, size: 14 };
  summary.addRow([reportName(r)]).font = { bold: true, size: 13 };
  summary.addRow([r.description]);
  summary.addRow([generatedLine(meta)]);
  if (r.updatedAt)
    summary.addRow([
      `Figures last updated ${lagos.format(new Date(r.updatedAt)).replace(',', '')} WAT`,
    ]);
  summary.addRow([
    `Period ${r.range.from} to ${r.range.to}` +
      (r.range.previousFrom
        ? ` · compared with ${r.range.previousFrom} to ${r.range.previousTo}`
        : ''),
  ]);
  summary.addRow([]);
  header(summary, ['Measure', 'Value', 'Before', 'Change', 'What it means']);
  for (const k of r.kpis) {
    const row = summary.addRow([
      k.label,
      excelValue(k.format, k.value),
      excelValue(k.format, k.previous),
      changeText(k),
      k.definition,
    ]);
    row.getCell(2).numFmt = NUMBER_FORMAT[k.format];
    row.getCell(3).numFmt = NUMBER_FORMAT[k.format];
  }
  summary.getColumn(1).width = 26;
  summary.getColumn(2).width = 18;
  summary.getColumn(3).width = 18;
  summary.getColumn(4).width = 12;
  summary.getColumn(5).width = 70;

  const chart = book.addWorksheet(sheetName(r.chart.title, used));
  chart.addRow([r.chart.title]).font = { bold: true, size: 13 };
  chart.addRow([r.chart.subtitle]);
  chart.addRow([]);
  const data = chartRows(r.chart);
  header(chart, data.labels);
  for (const values of data.rows) {
    const row = chart.addRow(
      values.map((v, i) => (i === 0 ? v : excelValue(r.chart.format, v))),
    );
    for (let i = 2; i <= values.length; i++)
      row.getCell(i).numFmt = NUMBER_FORMAT[r.chart.format];
  }
  chart.columns.forEach((c) => (c.width = 18));

  for (const table of r.tables) tableSheet(book, table, used);

  if (r.heatmap) {
    const heat = book.addWorksheet(sheetName(r.heatmap.title, used));
    heat.addRow([r.heatmap.title]).font = { bold: true, size: 13 };
    heat.addRow([r.heatmap.subtitle]);
    heat.addRow([]);
    header(heat, ['Day', ...[...heatBlocks]]);
    r.heatmap.cells.forEach((cells, i) => {
      const row = heat.addRow([heatWeekdays[i] ?? '', ...cells]);
      for (let c = 2; c <= 9; c++) row.getCell(c).numFmt = '0.0';
    });
    if (r.heatmap.takeaway) {
      heat.addRow([]);
      heat.addRow([r.heatmap.takeaway]);
    }
    heat.columns.forEach((c) => (c.width = 12));
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

// ------------------------------------------------------------------ CSV --

/** A number cell is kept raw (a minus is not a formula); text is guarded. */
type CsvCell = string | { raw: string };
const csvNumber = (format: Format, value: unknown): CsvCell =>
  typeof value === 'number'
    ? { raw: format === 'money' ? (value / 100).toFixed(2) : String(value) }
    : value === null || value === undefined
      ? ''
      : String(value);
const csvDoc = (rows: readonly (readonly CsvCell[])[]) =>
  `${String.fromCharCode(0xfeff)}${rows
    .map((row) =>
      row.map((c) => (typeof c === 'string' ? csvCell(c) : c.raw)).join(','),
    )
    .join('\n')}\n`;

/** One table (or "chart") as CSV. Returns null for an unknown table. */
export function reportCsv(r: ReportResponse, tableId: string) {
  if (tableId === 'chart') {
    const data = chartRows(r.chart);
    return {
      title: r.chart.title,
      csv: csvDoc([
        data.labels.map((l, i) =>
          i > 0 && r.chart.format === 'money' ? l + ' (₦)' : l,
        ),
        ...data.rows.map((row) =>
          row.map((v, i) =>
            i === 0 ? String(v) : csvNumber(r.chart.format, v),
          ),
        ),
      ]),
    };
  }
  const table = r.tables.find((t) => t.id === tableId);
  if (!table) return null;
  return {
    title: table.title,
    csv: csvDoc([
      table.columns.map((c) => c.label + (c.format === 'money' ? ' (₦)' : '')),
      ...table.rows.map((row) =>
        table.columns.map((c) => csvNumber(c.format, row.cells[c.key])),
      ),
      ...(table.totals
        ? [table.columns.map((c) => csvNumber(c.format, table.totals?.[c.key]))]
        : []),
    ]),
  };
}

// ------------------------------------------------------------------ PDF --

const C = {
  indigo: '#1C2A6B',
  bar: '#3B4FB8',
  ink: '#14182B',
  slate: '#5B6478',
  line: '#E2E5EC',
  canvas: '#F4F5F9',
  previous: '#A3AAB8',
  green: '#127A55',
  red: '#B42318',
};
const SERIES = ['#3B4FB8', '#FFC629', '#127A55', '#8A93A8', '#B42318'];
const W = 841.89;
const H = 595.28;
const M = 36;
const INNER = W - 2 * M;
const BOTTOM = H - 46;
type Doc = InstanceType<typeof PDFDocument>;

function text(
  doc: Doc,
  value: string,
  x: number,
  y: number,
  o: {
    size?: number;
    bold?: boolean;
    colour?: string;
    width?: number;
    align?: 'left' | 'right' | 'center';
  } = {},
) {
  doc
    .font(o.bold ? 'bold' : 'regular')
    .fontSize(o.size ?? 9)
    .fillColor(o.colour ?? C.ink)
    .text(value, x, y, {
      width: o.width,
      align: o.align ?? 'left',
      lineBreak: false,
      ellipsis: o.width ? true : undefined,
    });
}
function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10])
    if (step * power >= value) return step * power;
  return 10 * power;
}
function axisText(format: ReportChart['format'], value: number) {
  return format === 'money'
    ? compactNaira(value)
    : format === 'percent'
      ? Math.round(value) + '%'
      : counts.format(Math.round(value));
}

function drawChart(doc: Doc, chart: ReportChart, top: number) {
  const height = 190;
  text(doc, chart.title, M, top, { size: 12, bold: true });
  text(doc, chart.subtitle, M, top + 15, { size: 8, colour: C.slate });
  const plotTop = top + 34;
  const plotLeft = M + 54;
  const plotWidth = INNER - 54;
  const plotHeight = height - 50;
  const points = chart.points;
  const totals = points.map((p) =>
    chart.kind === 'stacked'
      ? chart.series.reduce((s, x) => s + Math.max(0, p.values[x.key] ?? 0), 0)
      : Math.max(...chart.series.map((x) => p.values[x.key] ?? 0), 0),
  );
  const previousMax = Math.max(
    0,
    ...points.flatMap((p) => chart.series.map((x) => p.previous?.[x.key] ?? 0)),
  );
  const max = niceMax(Math.max(0, ...totals, previousMax));
  for (let i = 0; i <= 4; i++) {
    const y = plotTop + plotHeight - (plotHeight * i) / 4;
    doc
      .moveTo(plotLeft, y)
      .lineTo(plotLeft + plotWidth, y)
      .lineWidth(0.5)
      .strokeColor(C.line)
      .stroke();
    text(doc, axisText(chart.format, (max * i) / 4), M, y - 4, {
      size: 7,
      colour: C.slate,
      width: 48,
      align: 'right',
    });
  }
  const slot = points.length ? plotWidth / points.length : plotWidth;
  const scale = (v: number) => (Math.max(0, v) / max) * plotHeight;
  const every = Math.max(1, Math.ceil(points.length / 16));
  points.forEach((p, i) => {
    const x0 = plotLeft + i * slot;
    if (chart.kind === 'bars') {
      const key = chart.series[0]?.key ?? '';
      const barW = Math.max(2, Math.min(28, slot * 0.36));
      const before = p.previous?.[key];
      if (before !== undefined) {
        const h = scale(before);
        doc
          .rect(x0 + slot / 2 - barW - 1, plotTop + plotHeight - h, barW, h)
          .lineWidth(0.8)
          .dash(2, { space: 2 })
          .strokeColor(C.previous)
          .stroke()
          .undash();
      }
      const h = scale(p.values[key] ?? 0);
      doc
        .rect(
          x0 + slot / 2 + (before !== undefined ? 1 : -barW / 2),
          plotTop + plotHeight - h,
          barW,
          h,
        )
        .fill(C.bar);
    } else if (chart.kind === 'stacked') {
      const barW = Math.max(2, Math.min(32, slot * 0.6));
      let base = plotTop + plotHeight;
      chart.series.forEach((s, j) => {
        const h = scale(p.values[s.key] ?? 0);
        if (h <= 0) return;
        base -= h;
        doc
          .rect(x0 + (slot - barW) / 2, base, barW, h)
          .fill(SERIES[j % SERIES.length] ?? C.bar);
      });
    }
    if (i % every === 0)
      text(doc, p.label, x0, plotTop + plotHeight + 5, {
        size: 7,
        colour: C.slate,
        width: slot * every,
        align: 'center',
      });
  });
  if (chart.kind === 'lines')
    chart.series.forEach((s, j) => {
      points.forEach((p, i) => {
        const x = plotLeft + i * slot + slot / 2;
        const y = plotTop + plotHeight - scale(p.values[s.key] ?? 0);
        if (i === 0) doc.moveTo(x, y);
        else doc.lineTo(x, y);
      });
      if (points.length)
        doc
          .lineWidth(1.6)
          .strokeColor(SERIES[j % SERIES.length] ?? C.bar)
          .stroke();
    });
  // Legend.
  let lx = plotLeft;
  const ly = top + height - 6;
  const legend =
    chart.kind === 'bars'
      ? [
          { label: 'This period', colour: C.bar },
          ...(points.some((p) => p.previous)
            ? [{ label: 'Before', colour: C.previous }]
            : []),
        ]
      : chart.series.map((s, j) => ({
          label: s.label,
          colour: SERIES[j % SERIES.length] ?? C.bar,
        }));
  for (const l of legend) {
    doc.rect(lx, ly + 1, 7, 7).fill(l.colour);
    text(doc, l.label, lx + 10, ly, { size: 7.5, colour: C.slate });
    lx += 16 + doc.font('regular').fontSize(7.5).widthOfString(l.label) + 12;
  }
  return top + height + 8;
}

function drawKpis(doc: Doc, kpis: ReportKpi[], top: number) {
  if (!kpis.length) return top;
  const gap = 10;
  const width = (INNER - gap * (kpis.length - 1)) / kpis.length;
  kpis.forEach((k, i) => {
    const x = M + i * (width + gap);
    doc
      .roundedRect(x, top, width, 62, 6)
      .lineWidth(0.8)
      .strokeColor(C.line)
      .stroke();
    text(doc, k.label, x + 10, top + 9, {
      size: 8,
      colour: C.slate,
      width: width - 20,
    });
    text(
      doc,
      k.value === null
        ? '—'
        : k.format === 'money'
          ? compactNaira(k.value)
          : valueText(k.format, k.value) +
            (k.format === 'days'
              ? ' days'
              : k.format === 'minutes'
                ? ' min'
                : ''),
      x + 10,
      top + 22,
      { size: 17, bold: true, width: width - 20 },
    );
    const change = reportChange(k.format, k.value, k.previous);
    const good =
      change && k.good !== 'info'
        ? k.good === 'up'
          ? change.value >= 0
          : change.value <= 0
        : null;
    const line = [changeText(k), k.note].filter(Boolean).join(' · ');
    if (line)
      text(doc, line, x + 10, top + 46, {
        size: 7.5,
        colour: good === null ? C.slate : good ? C.green : C.red,
        width: width - 20,
      });
  });
  return top + 74;
}

function columnWidths(table: ReportTable) {
  const textCols = table.columns.filter((c) => c.format === 'text').length;
  const numbers = table.columns.length - textCols;
  const textW = Math.min(
    200,
    Math.max(110, (INNER - numbers * 62) / Math.max(1, textCols)),
  );
  const numW = numbers ? (INNER - textCols * textW) / numbers : 0;
  return table.columns.map((c) => (c.format === 'text' ? textW : numW));
}

function drawTable(
  doc: Doc,
  table: ReportTable,
  top: number,
  newPage: () => number,
) {
  let y = top;
  if (y + 70 > BOTTOM) y = newPage();
  text(doc, table.title, M, y, { size: 11, bold: true });
  if (table.subtitle)
    text(doc, table.subtitle, M, y + 14, { size: 8, colour: C.slate });
  y += table.subtitle ? 30 : 18;
  const widths = columnWidths(table);
  const head = () => {
    doc.rect(M, y, INNER, 16).fill(C.canvas);
    let x = M;
    table.columns.forEach((c, i) => {
      const w = widths[i] ?? 60;
      text(doc, c.label, x + 4, y + 4.5, {
        size: 7.5,
        bold: true,
        colour: C.slate,
        width: w - 8,
        align: c.format === 'text' ? 'left' : 'right',
      });
      x += w;
    });
    y += 16;
  };
  head();
  const row = (cells: Record<string, unknown>, bold: boolean) => {
    if (y + 15 > BOTTOM) {
      y = newPage();
      head();
    }
    let x = M;
    table.columns.forEach((c, i) => {
      const w = widths[i] ?? 60;
      text(doc, valueText(c.format, cells[c.key]), x + 4, y + 4, {
        size: 7.8,
        bold,
        width: w - 8,
        align: c.format === 'text' ? 'left' : 'right',
      });
      x += w;
    });
    y += 15;
    doc
      .moveTo(M, y)
      .lineTo(M + INNER, y)
      .lineWidth(0.4)
      .strokeColor(C.line)
      .stroke();
  };
  if (!table.rows.length) {
    text(doc, 'Nothing to show in this period.', M + 4, y + 5, {
      size: 8,
      colour: C.slate,
    });
    y += 18;
  }
  for (const r of table.rows) row(r.cells, false);
  if (table.totals) row(table.totals, true);
  if (table.note) {
    text(doc, table.note, M, y + 5, {
      size: 7.5,
      colour: C.slate,
      width: INNER,
    });
    y += 14;
  }
  return y + 16;
}

function drawHeatmap(
  doc: Doc,
  heat: NonNullable<ReportResponse['heatmap']>,
  top: number,
  newPage: () => number,
) {
  let y = top;
  if (y + 190 > BOTTOM) y = newPage();
  text(doc, heat.title, M, y, { size: 11, bold: true });
  text(doc, heat.subtitle, M, y + 14, { size: 8, colour: C.slate });
  y += 32;
  const cellW = 60;
  const cellH = 18;
  const values = heat.cells.flat().filter((v): v is number => v !== null);
  const max = Math.max(1, ...values);
  heatBlocks.forEach((b, i) =>
    text(doc, b, M + 40 + i * cellW, y, {
      size: 7,
      colour: C.slate,
      width: cellW,
      align: 'center',
    }),
  );
  y += 12;
  heat.cells.forEach((cells, d) => {
    text(doc, heatWeekdays[d] ?? '', M, y + 5, { size: 7.5, colour: C.slate });
    cells.forEach((v, i) => {
      const x = M + 40 + i * cellW;
      const strength = v === null ? 0 : v / max;
      // Mix from the pale canvas to indigo, so darker means more bids.
      const mix = (a: number, b: number) => Math.round(a + (b - a) * strength);
      const colour = `rgb(${mix(238, 28)},${mix(240, 42)},${mix(250, 107)})`;
      doc.rect(x + 1, y + 1, cellW - 2, cellH - 2).fill(colour);
      text(doc, v === null ? '' : oneDecimal.format(v), x, y + 5, {
        size: 7.5,
        bold: true,
        colour: strength > 0.55 ? '#FFFFFF' : C.ink,
        width: cellW,
        align: 'center',
      });
    });
    y += cellH;
  });
  if (heat.takeaway) {
    text(doc, heat.takeaway, M, y + 6, {
      size: 8,
      colour: C.slate,
      width: INNER,
    });
    y += 16;
  }
  return y + 12;
}

export function reportPdf(r: ReportResponse, meta: ExportMeta) {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margins: { top: 0, bottom: 0, left: M, right: M },
    bufferPages: true,
    info: { Title: reportName(r), Author: meta.company },
  });
  doc.registerFont('regular', font('regular'));
  doc.registerFont('bold', font('bold'));
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const band = () => {
    doc.rect(0, 0, W, 6).fill(C.indigo);
    text(doc, meta.company, M, 18, { size: 9, bold: true, colour: C.indigo });
    text(doc, reportName(r), M + 200, 18, {
      size: 9,
      colour: C.slate,
      width: INNER - 200,
      align: 'right',
    });
    return 40;
  };
  const newPage = () => {
    doc.addPage();
    return band();
  };
  let y = band();
  text(doc, reportName(r), M, y, { size: 20, bold: true });
  text(doc, r.description, M, y + 26, {
    size: 8.5,
    colour: C.slate,
    width: INNER,
  });
  y = drawKpis(doc, r.kpis, y + 46);
  y = drawChart(doc, r.chart, y);
  for (const table of r.tables) y = drawTable(doc, table, y, newPage);
  if (r.heatmap) drawHeatmap(doc, r.heatmap, y, newPage);
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc
      .moveTo(M, H - 34)
      .lineTo(W - M, H - 34)
      .lineWidth(0.5)
      .strokeColor(C.line)
      .stroke();
    text(doc, generatedLine(meta), M, H - 26, {
      size: 7.5,
      colour: C.slate,
      width: INNER - 90,
    });
    text(doc, `Page ${i + 1} of ${range.count}`, W - M - 90, H - 26, {
      size: 7.5,
      colour: C.slate,
      width: 90,
      align: 'right',
    });
  }
  doc.end();
  return done;
}
