import { z } from 'zod';
import { databaseValues } from './database-values';
import { reportIds, reportQuerySchema } from './reports';
import type { StaffPermission } from './staff-permissions';

// Insights › Reports part 3 (2026-12-11): report files and custom exports run
// in the background; the file is kept for 7 days behind short signed links.

export const EXPORT_KEEP_DAYS = 7;
/** A custom export stops here; the file and the job say it was cut short. */
export const CUSTOM_EXPORT_MAX_ROWS = 1_000_000;
export const CUSTOM_PREVIEW_ROWS = 50;
/** Days one custom export may cover. */
export const CUSTOM_EXPORT_MAX_DAYS = 366 * 5;

export const exportFormats = ['xlsx', 'csv', 'pdf'] as const;
export type ExportFormat = (typeof exportFormats)[number];
export const exportFormatLabels: Record<ExportFormat, string> = {
  xlsx: 'Excel',
  csv: 'CSV',
  pdf: 'PDF',
};
export const exportStatuses = [
  'queued',
  'running',
  'ready',
  'failed',
  'expired',
] as const;
export type ExportStatus = (typeof exportStatuses)[number];

const day = z.iso.date();
const key = z.uuid();

export const datasetIds = [
  'lots',
  'bids',
  'invoices',
  'invoice_lines',
  'buyers',
  'wallet_entries',
  'refunds',
  'payouts',
  'expenses',
  'batches',
  'tickets',
] as const;
export type DatasetId = (typeof datasetIds)[number];

export type DatasetColumnType =
  'text' | 'money' | 'count' | 'date' | 'datetime' | 'minutes';
export type DatasetColumn = {
  key: string;
  label: string;
  type: DatasetColumnType;
  /** Shown only to someone with at least one of these. */
  needs?: readonly StaffPermission[];
  /** Phone numbers are masked unless the viewer has buyers.contact. */
  phone?: true;
  /** Ticked when the dataset is first picked. */
  standard?: true;
};
export type DatasetFilter = 'status' | 'location' | 'category';
export type Dataset = {
  id: DatasetId;
  label: string;
  blurb: string;
  /** Every one of these is needed to use the dataset. */
  permissions: readonly StaffPermission[];
  /** Which date the range filters on. */
  dateLabel: string;
  filters: readonly DatasetFilter[];
  statuses?: readonly string[];
  columns: readonly DatasetColumn[];
};

const buyerName = {
  key: 'buyer_name',
  label: 'Buyer name',
  type: 'text',
  needs: ['buyers.read'],
} as const;
const buyerNumber = {
  key: 'buyer_number',
  label: 'Buyer ID',
  type: 'text',
  standard: true,
} as const;
const buyerPhone = {
  key: 'buyer_phone',
  label: 'Phone',
  type: 'text',
  needs: ['buyers.read'],
  phone: true,
} as const;
const buyerEmail = {
  key: 'buyer_email',
  label: 'Email',
  type: 'text',
  needs: ['buyers.contact'],
} as const;
const costs = ['batches.costs', 'lots.cost'] as const;

/**
 * The builder's datasets (2026-12-11). Columns with personal data need
 * buyers.read (email needs buyers.contact); batch costs need cost access.
 * The API holds the matching SQL; a column not listed here can't be asked for.
 */
export const datasets: readonly Dataset[] = [
  {
    id: 'lots',
    label: 'Lots',
    blurb: 'Every lot with its prices, place and result',
    permissions: ['inventory.read'],
    dateLabel: 'Listed on',
    filters: ['status', 'location', 'category'],
    statuses: databaseValues.lotStatuses,
    columns: [
      { key: 'lot_number', label: 'Lot', type: 'text', standard: true },
      { key: 'title', label: 'Title', type: 'text', standard: true },
      { key: 'category', label: 'Category', type: 'text', standard: true },
      { key: 'location', label: 'Location', type: 'text', standard: true },
      { key: 'condition', label: 'Condition', type: 'text' },
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'retail', label: 'Retail estimate (₦)', type: 'money' },
      { key: 'start_price', label: 'Starting price (₦)', type: 'money' },
      { key: 'hammer', label: 'Hammer (₦)', type: 'money', standard: true },
      { key: 'result', label: 'Result', type: 'text' },
      { key: 'winner_number', label: 'Winner buyer ID', type: 'text' },
      { key: 'batch', label: 'Batch', type: 'text' },
      { key: 'supplier', label: 'Supplier', type: 'text' },
      { key: 'start_at', label: 'Starts', type: 'datetime' },
      { key: 'end_at', label: 'Ends', type: 'datetime', standard: true },
      { key: 'created_at', label: 'Listed', type: 'datetime' },
    ],
  },
  {
    id: 'bids',
    label: 'Bids',
    blurb: 'Accepted bids and the price after each, one row each',
    permissions: ['bids.read'],
    dateLabel: 'Bid placed',
    filters: ['location', 'category'],
    columns: [
      { key: 'placed_at', label: 'Placed', type: 'datetime', standard: true },
      { key: 'lot_number', label: 'Lot', type: 'text', standard: true },
      { key: 'title', label: 'Lot title', type: 'text' },
      buyerNumber,
      buyerName,
      {
        key: 'price_after',
        label: 'Price after bid (₦)',
        type: 'money',
        standard: true,
      },
      { key: 'mode', label: 'Type', type: 'text', standard: true },
      { key: 'pre_bid', label: 'Before launch', type: 'text' },
      { key: 'state', label: 'Hold', type: 'text' },
    ],
  },
  {
    id: 'invoices',
    label: 'Invoices',
    blurb: 'One row per invoice with fees, VAT and refunds',
    permissions: ['invoices.read'],
    dateLabel: 'Invoice date',
    filters: ['status'],
    statuses: databaseValues.invoiceStatuses,
    columns: [
      { key: 'number', label: 'Invoice', type: 'text', standard: true },
      { key: 'created_at', label: 'Date', type: 'datetime', standard: true },
      buyerNumber,
      buyerName,
      buyerPhone,
      buyerEmail,
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'hammer', label: 'Hammer (₦)', type: 'money', standard: true },
      { key: 'premium', label: 'Buyer premium (₦)', type: 'money' },
      { key: 'lot_fee', label: 'Lot fees (₦)', type: 'money' },
      { key: 'vat', label: 'VAT (₦)', type: 'money' },
      { key: 'total', label: 'Total (₦)', type: 'money', standard: true },
      { key: 'refunded', label: 'Refunded (₦)', type: 'money' },
      { key: 'paid_at', label: 'Paid', type: 'datetime' },
    ],
  },
  {
    id: 'invoice_lines',
    label: 'Invoice lines',
    blurb: 'One row per lot on an invoice',
    permissions: ['invoices.read'],
    dateLabel: 'Invoice date',
    filters: ['location', 'category'],
    columns: [
      { key: 'invoice', label: 'Invoice', type: 'text', standard: true },
      { key: 'created_at', label: 'Date', type: 'datetime' },
      { key: 'lot_number', label: 'Lot', type: 'text', standard: true },
      { key: 'title', label: 'Lot title', type: 'text', standard: true },
      { key: 'category', label: 'Category', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'hammer', label: 'Hammer (₦)', type: 'money', standard: true },
      { key: 'premium', label: 'Buyer premium (₦)', type: 'money' },
      { key: 'lot_fee', label: 'Lot fee (₦)', type: 'money' },
      { key: 'vat', label: 'VAT (₦)', type: 'money' },
      { key: 'total', label: 'Total (₦)', type: 'money', standard: true },
      { key: 'refunded', label: 'Refunded (₦)', type: 'money' },
    ],
  },
  {
    id: 'buyers',
    label: 'Buyers',
    blurb: 'Buyer accounts, by the day they joined',
    permissions: ['buyers.read', 'buyers.export'],
    dateLabel: 'Joined',
    filters: ['status'],
    statuses: databaseValues.userStatuses,
    columns: [
      buyerNumber,
      { ...buyerName, standard: true },
      { ...buyerPhone, standard: true },
      buyerEmail,
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'email_verified', label: 'Email verified', type: 'text' },
      { key: 'joined', label: 'Joined', type: 'datetime', standard: true },
    ],
  },
  {
    id: 'wallet_entries',
    label: 'Wallet entries',
    blurb: 'Every change to a buyer wallet',
    permissions: ['finance.read'],
    dateLabel: 'Entry date',
    filters: [],
    columns: [
      { key: 'created_at', label: 'Date', type: 'datetime', standard: true },
      { key: 'reference', label: 'Reference', type: 'text', standard: true },
      { key: 'operation', label: 'Type', type: 'text', standard: true },
      buyerNumber,
      buyerName,
      {
        key: 'available',
        label: 'Available change (₦)',
        type: 'money',
        standard: true,
      },
      { key: 'held', label: 'Held change (₦)', type: 'money' },
    ],
  },
  {
    id: 'refunds',
    label: 'Refunds',
    blurb: 'Refund requests and what was decided',
    permissions: ['invoices.read'],
    dateLabel: 'Requested',
    filters: ['status'],
    statuses: ['requested', 'approved', 'rejected', 'sent_back'],
    columns: [
      { key: 'number', label: 'Request', type: 'text', standard: true },
      { key: 'created_at', label: 'Requested', type: 'datetime' },
      { key: 'invoice', label: 'Invoice', type: 'text', standard: true },
      buyerNumber,
      { key: 'reason', label: 'Reason', type: 'text', standard: true },
      { key: 'amount', label: 'Amount (₦)', type: 'money', standard: true },
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'requested_by', label: 'Requested by', type: 'text' },
      { key: 'decided_by', label: 'Decided by', type: 'text' },
      { key: 'decided_at', label: 'Decided', type: 'datetime' },
    ],
  },
  {
    id: 'payouts',
    label: 'Payouts',
    blurb: 'Withdrawals to buyers’ banks',
    permissions: ['finance.read'],
    dateLabel: 'Requested',
    filters: ['status'],
    statuses: [
      'review',
      'id_requested',
      'queued',
      'processing',
      'pending',
      'success',
      'failed',
      'reversed',
      'rejected',
      'cancelled',
    ],
    columns: [
      { key: 'number', label: 'Payout', type: 'text', standard: true },
      { key: 'created_at', label: 'Requested', type: 'datetime' },
      { key: 'reference', label: 'Reference', type: 'text' },
      buyerNumber,
      buyerName,
      { key: 'amount', label: 'Amount (₦)', type: 'money', standard: true },
      { key: 'fee', label: 'Fee (₦)', type: 'money' },
      { key: 'levy', label: 'Levy (₦)', type: 'money' },
      { key: 'total', label: 'Total (₦)', type: 'money' },
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'failure', label: 'Problem', type: 'text' },
    ],
  },
  {
    id: 'expenses',
    label: 'Expenses',
    blurb: 'Business expenses by their expense date',
    permissions: ['expenses.read'],
    dateLabel: 'Expense date',
    filters: ['status', 'location'],
    statuses: ['recorded', 'pending', 'rejected', 'voided'],
    columns: [
      { key: 'expense_date', label: 'Date', type: 'date', standard: true },
      { key: 'category', label: 'Category', type: 'text', standard: true },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'vendor', label: 'Vendor', type: 'text', standard: true },
      { key: 'description', label: 'Description', type: 'text' },
      { key: 'paid_from', label: 'Paid from', type: 'text' },
      { key: 'amount', label: 'Amount (₦)', type: 'money', standard: true },
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'recorded_by', label: 'Recorded by', type: 'text' },
    ],
  },
  {
    id: 'batches',
    label: 'Batches',
    blurb: 'Stock bought in, with items and costs',
    permissions: ['batches.read'],
    dateLabel: 'Bought on',
    filters: ['status', 'location'],
    statuses: ['arriving', 'received', 'selling', 'closed'],
    columns: [
      { key: 'code', label: 'Batch', type: 'text', standard: true },
      { key: 'name', label: 'Name', type: 'text', standard: true },
      { key: 'supplier', label: 'Supplier', type: 'text', standard: true },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'status', label: 'Status', type: 'text', standard: true },
      { key: 'bought_on', label: 'Bought', type: 'date' },
      { key: 'received_on', label: 'Received', type: 'date' },
      { key: 'items_expected', label: 'Items expected', type: 'count' },
      {
        key: 'items_received',
        label: 'Items received',
        type: 'count',
        standard: true,
      },
      {
        key: 'cost_supplier',
        label: 'Supplier cost (₦)',
        type: 'money',
        needs: costs,
      },
      {
        key: 'cost_transport',
        label: 'Transport (₦)',
        type: 'money',
        needs: costs,
      },
      {
        key: 'cost_customs',
        label: 'Customs (₦)',
        type: 'money',
        needs: costs,
      },
      {
        key: 'cost_other',
        label: 'Other costs (₦)',
        type: 'money',
        needs: costs,
      },
      {
        key: 'cost_total',
        label: 'Total cost (₦)',
        type: 'money',
        needs: costs,
        standard: true,
      },
    ],
  },
  {
    id: 'tickets',
    label: 'Support tickets',
    blurb: 'Conversations with reply times and ratings',
    permissions: ['support.manage'],
    dateLabel: 'Opened',
    filters: ['status'],
    statuses: [
      'assistant',
      'waiting',
      'open',
      'waiting_buyer',
      'snoozed',
      'solved',
      'closed',
    ],
    columns: [
      { key: 'number', label: 'Ticket', type: 'text', standard: true },
      { key: 'created_at', label: 'Opened', type: 'datetime', standard: true },
      { key: 'channel', label: 'Channel', type: 'text', standard: true },
      { key: 'category', label: 'Category', type: 'text', standard: true },
      { key: 'topic', label: 'Topic', type: 'text' },
      { key: 'state', label: 'State', type: 'text', standard: true },
      { key: 'priority', label: 'Priority', type: 'text' },
      { key: 'assignee', label: 'Agent', type: 'text' },
      {
        key: 'first_reply',
        label: 'First reply (minutes)',
        type: 'minutes',
        standard: true,
      },
      { key: 'solved_at', label: 'Solved', type: 'datetime' },
      { key: 'rating', label: 'Rating', type: 'count' },
      { key: 'past_sla', label: 'Past SLA', type: 'text' },
      buyerNumber,
      buyerName,
    ],
  },
];

export function datasetById(id: DatasetId) {
  const found = datasets.find((d) => d.id === id);
  if (!found) throw Error('Unknown dataset.');
  return found;
}

/** Can this person use the dataset at all (before reports.manage)? */
export function canUseDataset(
  dataset: Dataset,
  permissions: readonly string[],
) {
  return dataset.permissions.every((p) => permissions.includes(p));
}
/** The columns this person may see; phones say whether they're masked. */
export function datasetColumnsFor(
  dataset: Dataset,
  permissions: readonly string[],
) {
  return dataset.columns
    .filter((c) => !c.needs || c.needs.some((p) => permissions.includes(p)))
    .map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type,
      standard: !!c.standard,
      masked: !!c.phone && !permissions.includes('buyers.contact'),
    }));
}

const columnSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    type: z.enum(['text', 'money', 'count', 'date', 'datetime', 'minutes']),
    standard: z.boolean(),
    masked: z.boolean(),
  })
  .strict();
export const datasetCatalogueSchema = z
  .object({
    datasets: z.array(
      z
        .object({
          id: z.enum(datasetIds),
          label: z.string(),
          blurb: z.string(),
          dateLabel: z.string(),
          filters: z.array(z.enum(['status', 'location', 'category'])),
          statuses: z.array(z.string()),
          columns: z.array(columnSchema),
        })
        .strict(),
    ),
    locations: z.array(z.object({ id: z.uuid(), name: z.string() }).strict()),
    categories: z.array(z.object({ id: z.uuid(), name: z.string() }).strict()),
    maxRows: z.number().int(),
  })
  .strict();
export type DatasetCatalogue = z.infer<typeof datasetCatalogueSchema>;

export const customExportSpecSchema = z
  .object({
    dataset: z.enum(datasetIds),
    columns: z.array(z.string().min(1).max(40)).min(1).max(40),
    from: day,
    to: day,
    status: z.string().min(1).max(24).optional(),
    location: z.uuid().optional(),
    category: z.uuid().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.from > v.to)
      ctx.addIssue({
        code: 'custom',
        message: 'The start date must be on or before the end date.',
      });
    else if (
      (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 >
      CUSTOM_EXPORT_MAX_DAYS
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Pick a period of five years or less.',
      });
    if (new Set(v.columns).size !== v.columns.length)
      ctx.addIssue({ code: 'custom', message: 'Each column only once.' });
  });
export type CustomExportSpec = z.infer<typeof customExportSpecSchema>;

export const datasetPreviewSchema = z
  .object({
    columns: z.array(columnSchema),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
    more: z.boolean(),
  })
  .strict();
export type DatasetPreview = z.infer<typeof datasetPreviewSchema>;

export const reportExportSpecSchema = z
  .object({
    report: z.enum(reportIds),
    query: reportQuerySchema,
    /** CSV is one table per file: a table id, or "chart". */
    table: z.string().min(1).max(40).optional(),
  })
  .strict();
export type ReportExportSpec = z.infer<typeof reportExportSpecSchema>;

export const exportRequestSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('report'),
      format: z.enum(exportFormats),
      idempotencyKey: key,
      report: z.enum(reportIds),
      query: reportQuerySchema,
      table: z.string().min(1).max(40).optional(),
    })
    .strict()
    .superRefine((v, ctx) => {
      if (v.format === 'csv' && !v.table)
        ctx.addIssue({
          code: 'custom',
          message: 'Pick which table to download as CSV.',
        });
    }),
  z
    .object({
      kind: z.literal('custom'),
      format: z.enum(['xlsx', 'csv']),
      idempotencyKey: key,
      spec: customExportSpecSchema,
    })
    .strict(),
]);
export type ExportRequest = z.input<typeof exportRequestSchema>;

export const exportJobSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(['report', 'custom']),
    format: z.enum(exportFormats),
    title: z.string(),
    status: z.enum(exportStatuses),
    rowCount: z.number().int().nullable(),
    byteSize: z.number().int().nullable(),
    truncated: z.boolean(),
    fileName: z.string().nullable(),
    error: z.string().nullable(),
    expiresAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type ExportJob = z.infer<typeof exportJobSchema>;
export const exportJobListSchema = z
  .object({ items: z.array(exportJobSchema) })
  .strict();
export const exportLinkSchema = z
  .object({ url: z.string(), expiresAt: z.iso.datetime() })
  .strict();
export type ExportLink = z.infer<typeof exportLinkSchema>;

/** "Sales report · Excel" style names for jobs and files. */
export function reportExportTitle(
  name: string,
  format: ExportFormat,
  table?: string,
) {
  return (
    name + (table ? ' · ' + table : '') + ' · ' + exportFormatLabels[format]
  );
}
export function exportFileStem(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'export'
  );
}
