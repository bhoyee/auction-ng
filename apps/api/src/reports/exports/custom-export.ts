import { BadRequestException } from '@nestjs/common';
import { notAllowed } from '../../auth/not-allowed';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import ExcelJS from 'exceljs';
import {
  CUSTOM_EXPORT_MAX_ROWS,
  canUseDataset,
  datasetById,
  datasetColumnsFor,
  maskBuyerPhone,
  type CustomExportSpec,
  type DatasetColumnType,
} from '@auction-ng/shared';
import { Prisma } from '../../generated/prisma/client';
import { decryptPii } from '../../security/pii';
import { csvCell } from '../../security/csv';
import { lagosEnd, lagosStart } from '../report-kit';
import { datasetSql } from './dataset-sql';

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;
export type CustomCell = string | number | null;
type Column = ReturnType<typeof datasetColumnsFor>[number];
type Cursor = { at: Date | string; id: string };

const PAGE = 5000;
const lagosTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** "2026-12-11 14:05" in Lagos time. */
const stamp = (d: Date) => lagosTime.format(d).replace(',', '');

/**
 * Checks a custom export against what this person may see now. Unknown or
 * hidden columns, filters the dataset doesn't have and unknown statuses are
 * refused rather than dropped, so a crafted request never widens access.
 */
export function planCustomExport(
  spec: CustomExportSpec,
  permissions: readonly string[],
) {
  const dataset = datasetById(spec.dataset);
  if (
    !permissions.includes('reports.manage') ||
    !canUseDataset(dataset, permissions)
  )
    throw notAllowed(
      'Your account can’t export this data. Ask an admin for access.',
    );
  const allowed = datasetColumnsFor(dataset, permissions);
  const columns = spec.columns.map((key) => {
    const column = allowed.find((c) => c.key === key);
    if (!column)
      throw new BadRequestException(
        'One of the columns isn’t available to you. Reload the builder and pick again.',
      );
    return column;
  });
  if (spec.status !== undefined && !dataset.statuses?.includes(spec.status))
    throw new BadRequestException('Pick a status from the list.');
  if (spec.location && !dataset.filters.includes('location'))
    throw new BadRequestException('This data can’t be filtered by location.');
  if (spec.category && !dataset.filters.includes('category'))
    throw new BadRequestException('This data can’t be filtered by category.');
  return {
    dataset,
    columns,
    contact: permissions.includes('buyers.contact'),
  };
}
export type CustomPlan = ReturnType<typeof planCustomExport>;

/** The chosen category and everything under it. */
export async function categoryMembers(db: Db, id: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE tree AS (
      SELECT id FROM categories WHERE id = ${id}::uuid
      UNION ALL
      SELECT c.id FROM categories c JOIN tree t ON c.parent_id = t.id
    )
    SELECT id FROM tree`;
  if (!rows.length)
    throw new BadRequestException('That category no longer exists.');
  return rows.map((r) => r.id);
}

async function readPage(
  db: Db,
  spec: CustomExportSpec,
  plan: CustomPlan,
  members: string[] | null,
  cursor: Cursor | null,
  limit: number,
) {
  const def = datasetSql[spec.dataset];
  const at = Prisma.raw(def.at);
  const id = Prisma.raw(def.id);
  const select = Prisma.raw(
    plan.columns
      .map((c, i) => {
        const expr = def.columns[c.key];
        if (!expr) throw Error('Dataset column without SQL: ' + c.key);
        return `${expr} AS c${i}`;
      })
      .join(', '),
  );
  const where: Prisma.Sql[] = [];
  if (def.where) where.push(Prisma.raw(def.where));
  where.push(
    def.atKind === 'date'
      ? Prisma.sql`${at} BETWEEN ${spec.from}::date AND ${spec.to}::date`
      : Prisma.sql`${at} >= ${lagosStart(spec.from)} AND ${at} < ${lagosEnd(spec.to)}`,
  );
  if (spec.status !== undefined && def.status)
    where.push(Prisma.sql`${Prisma.raw(def.status)} = ${spec.status}`);
  if (spec.location && def.location)
    where.push(
      Prisma.sql`${Prisma.raw(def.location)} = ${spec.location}::uuid`,
    );
  if (members && def.category)
    where.push(
      Prisma.sql`${Prisma.raw(def.category)} = ANY(${members}::uuid[])`,
    );
  if (cursor)
    where.push(
      def.atKind === 'date'
        ? Prisma.sql`(${at}, ${id}) > (${cursor.at}::date, ${cursor.id}::uuid)`
        : Prisma.sql`(${at}, ${id}) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)`,
    );
  return db.$queryRaw<Record<string, unknown>[]>`
    SELECT ${select}, ${at} AS __at, ${id} AS __id
    FROM ${Prisma.raw(def.from)}
    WHERE ${Prisma.join(where, ' AND ')}
    ORDER BY ${at}, ${id}
    LIMIT ${limit}`;
}

function cellOf(
  type: DatasetColumnType,
  raw: unknown,
  decrypt: 'phone' | 'email' | undefined,
  masked: boolean,
): CustomCell {
  if (raw === null || raw === undefined) return null;
  if (decrypt) {
    let plain: string | null = null;
    try {
      plain = decryptPii(Buffer.from(raw as Uint8Array), decrypt);
    } catch {
      plain = null;
    }
    return decrypt === 'phone' && masked ? maskBuyerPhone(plain) : plain;
  }
  switch (type) {
    case 'money':
    case 'count':
    case 'minutes':
      return Number(raw);
    case 'datetime':
      return raw instanceof Date ? stamp(raw) : String(raw);
    case 'date':
      return raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw);
    default:
      return typeof raw === 'bigint' ? raw.toString() : String(raw);
  }
}

/** Reads every matching row, a page at a time, up to the cap. */
export async function* customRows(
  db: Db,
  spec: CustomExportSpec,
  plan: CustomPlan,
  maxRows = CUSTOM_EXPORT_MAX_ROWS,
) {
  const def = datasetSql[spec.dataset];
  const members = spec.category
    ? await categoryMembers(db, spec.category)
    : null;
  let cursor: Cursor | null = null;
  let read = 0;
  for (;;) {
    const want = Math.min(PAGE, maxRows + 1 - read);
    const page = await readPage(db, spec, plan, members, cursor, want);
    for (const row of page) {
      if (read >= maxRows) return { truncated: true };
      read++;
      yield plan.columns.map((c, i) =>
        cellOf(c.type, row['c' + i], def.decrypt?.[c.key], c.masked),
      );
    }
    const last = page.at(-1);
    if (page.length < want || !last) return { truncated: false };
    cursor = {
      at:
        def.atKind === 'date' && last.__at instanceof Date
          ? last.__at.toISOString().slice(0, 10)
          : (last.__at as Date),
      id: String(last.__id),
    };
  }
}

export async function customPreview(
  db: Db,
  spec: CustomExportSpec,
  plan: CustomPlan,
  limit: number,
) {
  const rows: CustomCell[][] = [];
  const iterator = customRows(db, spec, plan, limit);
  for (;;) {
    const next = await iterator.next();
    if (next.done) return { rows, more: next.value.truncated };
    rows.push(next.value);
  }
}

const heading = (c: Column) => c.label + (c.masked ? ' (masked)' : '');
const csvText = (c: Column, v: CustomCell) =>
  v === null
    ? ''
    : c.type === 'money' && typeof v === 'number'
      ? (v / 100).toFixed(2)
      : String(v);
/** One CSV row. Text is guarded against formulas; numbers aren't, because
 * quoting a minus would turn refunds and wallet debits into text. */
export const csvLine = (
  columns: readonly Column[],
  row: readonly CustomCell[],
) =>
  row
    .map((v, i) => {
      const text = csvText(columns[i] as Column, v);
      return typeof v === 'number' ? text : csvCell(text);
    })
    .join(',');
const NUMBER_FORMAT: Partial<Record<DatasetColumnType, string>> = {
  money: '"₦"#,##0.00',
  count: '#,##0',
  minutes: '#,##0',
};
export const truncatedNote = (max: number) =>
  `Stopped at ${max.toLocaleString('en-NG')} rows. Narrow the dates or filters to export the rest.`;

/** Streams the export to a file on disk; returns the row count. */
export async function writeCustomFile(
  db: Db,
  spec: CustomExportSpec,
  plan: CustomPlan,
  format: 'csv' | 'xlsx',
  path: string,
  maxRows = CUSTOM_EXPORT_MAX_ROWS,
) {
  const rows = customRows(db, spec, plan, maxRows);
  let count = 0;
  let truncated = false;
  if (format === 'csv') {
    const out = createWriteStream(path);
    const write = async (line: string) => {
      if (!out.write(line)) await once(out, 'drain');
    };
    try {
      await write(
        String.fromCharCode(0xfeff) +
          plan.columns.map((c) => csvCell(heading(c))).join(',') +
          '\n',
      );
      for (;;) {
        const next = await rows.next();
        if (next.done) {
          truncated = next.value.truncated;
          break;
        }
        count++;
        await write(csvLine(plan.columns, next.value) + '\n');
      }
      if (truncated) await write(csvCell(truncatedNote(maxRows)) + '\n');
    } finally {
      out.end();
      await once(out, 'close');
    }
    return { count, truncated };
  }
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: path,
    useStyles: true,
  });
  const sheet = book.addWorksheet(plan.dataset.label.slice(0, 28));
  sheet.columns = plan.columns.map((c) => ({
    header: heading(c),
    key: c.key,
    width: c.type === 'text' ? 26 : 16,
    style: NUMBER_FORMAT[c.type] ? { numFmt: NUMBER_FORMAT[c.type] } : {},
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).commit();
  for (;;) {
    const next = await rows.next();
    if (next.done) {
      truncated = next.value.truncated;
      break;
    }
    count++;
    sheet
      .addRow(
        next.value.map((v, i) =>
          plan.columns[i]?.type === 'money' && typeof v === 'number'
            ? v / 100
            : v,
        ),
      )
      .commit();
  }
  sheet.commit();
  if (truncated) {
    const notes = book.addWorksheet('Notes');
    notes.addRow([truncatedNote(maxRows)]).commit();
    notes.commit();
  }
  await book.commit();
  return { count, truncated };
}
