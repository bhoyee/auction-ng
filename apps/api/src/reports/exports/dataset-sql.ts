import type { DatasetId } from '@auction-ng/shared';

// SQL for the custom export builder (2026-12-11). Every expression is fixed
// here; a request only chooses which of these keys to include, so no user
// text ever reaches the query. Rows are read in (date, id) order in pages.

export type DatasetSql = {
  from: string;
  /** Always-on conditions, e.g. leaving out deleted rows. */
  where?: string;
  /** The date the range filters on; `date` columns compare as plain days. */
  at: string;
  atKind: 'timestamp' | 'date';
  id: string;
  status?: string;
  location?: string;
  category?: string;
  columns: Record<string, string>;
  /** Encrypted columns, decrypted after reading. */
  decrypt?: Record<string, 'phone' | 'email'>;
};

const yesNo = (expr: string) => `CASE WHEN ${expr} THEN 'Yes' ELSE 'No' END`;
const buyerNumber = (u: string) =>
  `CASE WHEN ${u}.buyer_number IS NULL THEN NULL ELSE 'B-' || ${u}.buyer_number END`;

export const datasetSql: Record<DatasetId, DatasetSql> = {
  lots: {
    from: `lots l
      LEFT JOIN categories c ON c.id = l.category_id
      LEFT JOIN locations lo ON lo.id = l.location_id
      LEFT JOIN lot_settlements s ON s.lot_id = l.id
      LEFT JOIN users w ON w.id = s.winner_id
      LEFT JOIN batches b ON b.id = l.batch_id
      LEFT JOIN suppliers su ON su.id = l.supplier_id`,
    where: 'l.deleted_at IS NULL',
    at: 'l.created_at',
    atKind: 'timestamp',
    id: 'l.id',
    status: 'l.status',
    location: 'l.location_id',
    category: 'l.category_id',
    columns: {
      lot_number: 'l.lot_number',
      title: 'l.title',
      category: 'c.name',
      location: 'lo.name',
      condition: 'l.condition',
      status: 'l.status',
      retail: 'l.retail_price_kobo',
      start_price: 'l.start_price_kobo',
      hammer: 'CASE WHEN s.winner_id IS NOT NULL THEN s.hammer_kobo END',
      result: 's.status',
      winner_number: buyerNumber('w'),
      batch: 'b.code',
      supplier: 'COALESCE(su.name, l.supplier_label)',
      start_at: 'l.start_at',
      end_at: 'l.end_at',
      created_at: 'l.created_at',
    },
  },
  bids: {
    from: `bid_acceptances a
      JOIN bid_funding_intents bi ON bi.id = a.id
      JOIN lots l ON l.id = bi.lot_id
      JOIN users u ON u.id = bi.user_id`,
    at: 'a.created_at',
    atKind: 'timestamp',
    id: 'a.id',
    location: 'l.location_id',
    category: 'l.category_id',
    columns: {
      placed_at: 'a.created_at',
      lot_number: 'l.lot_number',
      title: 'l.title',
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
      // The public price once the bid was accepted. Bidders' private
      // maximums are never exported (owner decision 2026-12-11).
      price_after: "(a.result->'state'->>'currentPriceKobo')::bigint",
      mode: `CASE bi.bid_mode WHEN 'automatic' THEN 'Automatic' ELSE 'Direct' END`,
      pre_bid: yesNo('bi.is_pre_bid'),
      state: 'bi.status',
    },
  },
  invoices: {
    from: 'invoices i JOIN users u ON u.id = i.user_id',
    at: 'i.created_at',
    atKind: 'timestamp',
    id: 'i.id',
    status: 'i.status',
    columns: {
      number: 'i.number',
      created_at: 'i.created_at',
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
      buyer_phone: 'u.phone_ciphertext',
      buyer_email: 'u.email_ciphertext',
      status: 'i.status',
      hammer: 'i.hammer_total_kobo',
      premium: 'i.premium_kobo',
      lot_fee: 'i.lot_fee_kobo',
      vat: 'i.vat_kobo',
      total: 'i.total_kobo',
      refunded: 'i.refunded_kobo',
      paid_at: 'i.paid_at',
    },
    decrypt: { buyer_phone: 'phone', buyer_email: 'email' },
  },
  invoice_lines: {
    from: `invoice_lines il
      JOIN invoices i ON i.id = il.invoice_id
      JOIN lots l ON l.id = il.lot_id
      LEFT JOIN categories c ON c.id = l.category_id
      LEFT JOIN locations lo ON lo.id = l.location_id`,
    at: 'i.created_at',
    atKind: 'timestamp',
    id: 'il.id',
    location: 'l.location_id',
    category: 'l.category_id',
    columns: {
      invoice: 'i.number',
      created_at: 'i.created_at',
      lot_number: 'l.lot_number',
      title: 'l.title',
      category: 'c.name',
      location: 'lo.name',
      hammer: 'il.hammer_kobo',
      premium: 'il.premium_kobo',
      lot_fee: 'il.lot_fee_kobo',
      vat: 'il.vat_kobo',
      total: 'il.total_kobo',
      refunded: 'il.refunded_kobo',
    },
  },
  buyers: {
    from: 'users u',
    where: `u.role = 'buyer'`,
    at: 'u.created_at',
    atKind: 'timestamp',
    id: 'u.id',
    status: 'u.status',
    columns: {
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
      buyer_phone: 'u.phone_ciphertext',
      buyer_email: 'u.email_ciphertext',
      status: 'u.status',
      email_verified: yesNo('u.email_verified_at IS NOT NULL'),
      joined: 'u.created_at',
    },
    decrypt: { buyer_phone: 'phone', buyer_email: 'email' },
  },
  wallet_entries: {
    from: `ledger_transactions t
      JOIN wallets wa ON wa.id = t.wallet_id
      JOIN users u ON u.id = wa.user_id`,
    at: 't.created_at',
    atKind: 'timestamp',
    id: 't.id',
    columns: {
      created_at: 't.created_at',
      reference: 't.reference',
      operation: 'COALESCE(t.operation, t.type)',
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
      available: 't.available_delta_kobo',
      held: 't.held_delta_kobo',
    },
  },
  refunds: {
    from: `refund_requests r
      JOIN invoices i ON i.id = r.invoice_id
      JOIN users u ON u.id = i.user_id
      LEFT JOIN users rb ON rb.id = r.requested_by_id
      LEFT JOIN users db ON db.id = r.decided_by_id`,
    at: 'r.created_at',
    atKind: 'timestamp',
    id: 'r.id',
    status: 'r.status',
    columns: {
      number: `'#' || r.number`,
      created_at: 'r.created_at',
      invoice: 'i.number',
      buyer_number: buyerNumber('u'),
      reason: 'r.reason',
      amount: 'r.amount_kobo',
      status: 'r.status',
      requested_by: 'rb.name',
      decided_by: 'db.name',
      decided_at: 'r.decided_at',
    },
  },
  payouts: {
    from: 'withdrawals w JOIN users u ON u.id = w.user_id',
    where: `w.status <> 'draft'`,
    at: 'w.created_at',
    atKind: 'timestamp',
    id: 'w.id',
    status: 'w.status',
    columns: {
      number: `'#' || w.number`,
      created_at: 'w.created_at',
      reference: 'w.reference',
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
      amount: 'w.amount_kobo',
      fee: 'w.fee_kobo',
      levy: 'w.levy_kobo',
      total: 'w.total_kobo',
      status: 'w.status',
      failure: 'w.failure_reason',
    },
  },
  expenses: {
    from: `expenses e
      JOIN expense_categories ec ON ec.id = e.category_id
      LEFT JOIN locations lo ON lo.id = e.location_id
      LEFT JOIN users rb ON rb.id = e.recorded_by_id`,
    at: 'e.expense_date',
    atKind: 'date',
    id: 'e.id',
    status: 'e.status',
    location: 'e.location_id',
    columns: {
      expense_date: 'e.expense_date',
      category: 'ec.name',
      location: 'lo.name',
      vendor: 'e.vendor',
      description: 'e.description',
      paid_from: 'e.paid_from',
      amount: 'e.amount_kobo',
      status: 'e.status',
      recorded_by: 'rb.name',
    },
  },
  batches: {
    from: `batches b
      LEFT JOIN suppliers su ON su.id = b.supplier_id
      LEFT JOIN locations lo ON lo.id = b.location_id`,
    where: 'b.deleted_at IS NULL',
    at: 'b.bought_on',
    atKind: 'date',
    id: 'b.id',
    status: 'b.status',
    location: 'b.location_id',
    columns: {
      code: 'b.code',
      name: 'b.name',
      supplier: 'su.name',
      location: 'lo.name',
      status: 'b.status',
      bought_on: 'b.bought_on',
      received_on: 'b.received_on',
      items_expected: 'b.items_expected',
      items_received: 'b.items_received',
      cost_supplier: 'b.cost_supplier_kobo',
      cost_transport: 'b.cost_transport_kobo',
      cost_customs: 'b.cost_customs_kobo',
      cost_other: 'b.cost_other_kobo',
      cost_total:
        'b.cost_supplier_kobo + b.cost_transport_kobo + b.cost_customs_kobo + b.cost_other_kobo',
    },
  },
  tickets: {
    from: `support_conversations t
      LEFT JOIN users ag ON ag.id = t.assignee_id
      LEFT JOIN users u ON u.id = t.buyer_id`,
    at: 't.created_at',
    atKind: 'timestamp',
    id: 't.id',
    status: 't.state',
    columns: {
      number: 't.number',
      created_at: 't.created_at',
      channel: 't.channel',
      category: 't.category_key',
      topic: 't.topic',
      state: 't.state',
      priority: 't.priority',
      assignee: 'ag.name',
      first_reply: `CASE WHEN t.first_replied_at IS NOT NULL AND t.handed_over_at IS NOT NULL
        THEN round(extract(epoch FROM t.first_replied_at - t.handed_over_at) / 60)::int END`,
      solved_at: 't.solved_at',
      rating: 't.rating',
      past_sla: yesNo('t.sla_breached_at IS NOT NULL'),
      buyer_number: buyerNumber('u'),
      buyer_name: 'u.name',
    },
  },
};
