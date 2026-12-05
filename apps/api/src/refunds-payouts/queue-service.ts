import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  formatNaira,
  formatPayoutRef,
  formatRefundRef,
  fromLedgerKobo,
  ledgerNumber,
  namesMatch,
  parseQueueRef,
  payoutDetailSchema,
  payoutLevyLabels,
  payoutLevyStatuses,
  type PayoutLevyStatus,
  payoutStatusLabel,
  queueActionResultSchema,
  queueActionSchema,
  queueItemSchema,
  queuePageSchema,
  queueQuerySchema,
  queueTabOldestFirst,
  queueTabs,
  queueTabStatuses,
  refundDetailSchema,
  refundDifferenceKobo,
  refundReasonLabels,
  refundReasons,
  refundStatusLabel,
  splitRefund,
  withdrawalReviewReasonLabels,
  withdrawalReviewReasons,
  type PayoutCheck,
  type QueueTab,
  type StaffPermission,
  type WithdrawalReviewReason,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import type { StaffAdminService } from '../staff-admin/staff-admin-service';
import type { InvoiceService } from '../invoices/invoice-service';
import {
  retryable,
  type WithdrawalService,
} from '../withdrawals/withdrawal-service';
import { details } from '../withdrawals/withdrawal-bank-details';
import { decryptPii } from '../security/pii';
import { refundRule } from '../invoices/invoice-service';

const sql = Prisma.sql;
const kobo = fromLedgerKobo;
/** Anyone who works the queue may read it. */
const READERS: StaffPermission[] = [
  'finance.read',
  'refunds.manage',
  'withdrawals.manage',
];
/** People who only ask for refunds (support) see their own requests. */
const REQUESTER: StaffPermission = 'refunds.request';
type Row = {
  kind: 'refund' | 'payout';
  id: string;
  number: bigint;
  status: string;
  amount_kobo: bigint;
  created_at: Date;
  buyer_name: string;
  invoice_number: string | null;
  reason: string | null;
  requester_name: string | null;
  review_required: boolean | null;
  review_reasons: string[] | null;
  processing_issue: string | null;
  levy_status: string | null;
  id_received_at: Date | null;
  bank_id: string | null;
};
const decrypt = (value: Uint8Array | null, purpose: string) => {
  if (!value) return null;
  try {
    return decryptPii(Buffer.from(value), purpose);
  } catch {
    return null;
  }
};
const reasonOf = (value: string) =>
  (refundReasons as readonly string[]).includes(value)
    ? (value as (typeof refundReasons)[number])
    : 'other';
const reviewReasons = (values: readonly string[] | null) =>
  (values ?? []).filter((v): v is WithdrawalReviewReason =>
    (withdrawalReviewReasons as readonly string[]).includes(v),
  );
const ago = (at: Date) => {
  const days = Math.floor((Date.now() - at.getTime()) / 86_400_000);
  return days < 1 ? 'today' : days === 1 ? '1 day ago' : days + ' days ago';
};
const shortDate = (at: Date) =>
  at.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Africa/Lagos',
  });

/**
 * Finance › Refunds and payouts (owner mockups, 2026-12-04): one queue over
 * refund requests and buyer withdrawals. Reads only; every action goes
 * through the existing refund and withdrawal services, which keep the money
 * rules (one approver, never the requester; holds and ledger entries).
 */
export class RefundsPayoutsService {
  constructor(
    private readonly staff: StaffAdminService,
    private readonly invoices: InvoiceService,
    private readonly withdrawals: WithdrawalService,
  ) {}
  private get db() {
    return this.staff.ledger.db;
  }
  private async reader(who: AuthIdentity) {
    const access = await staffAccess(this.db, who.user.id);
    const full = READERS.some((p) => access.permissions.includes(p));
    if (!full && !access.permissions.includes(REQUESTER))
      throw new ForbiddenException(
        'Your account does not have permission for this page.',
      );
    const can = (p: StaffPermission) => access.permissions.includes(p);
    return {
      ...access,
      can,
      admin: access.user.role === 'admin',
      /** Only their own refund requests. */
      ownOnly: !full,
    };
  }

  // ------------------------------------------------------------ list ----
  async list(who: AuthIdentity, input: unknown) {
    const parsed = queueQuerySchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Check the filters.');
    const me = await this.reader(who);
    const q = me.ownOnly
      ? { ...parsed.data, type: 'refund' as const, requestedBy: me.user.id }
      : parsed.data;
    const ref = q.q ? parseQueueRef(q.q) : undefined;
    const term = q.q && !ref ? '%' + q.q.replace(/[\\%_]/g, '\\$&') + '%' : '';
    // Filters shared by both halves (not the tab), so counts match the list.
    const refundWhere = [sql`TRUE`];
    const payoutWhere = [sql`w.confirmed_at IS NOT NULL`];
    if (q.type === 'payout') refundWhere.push(sql`FALSE`);
    if (q.type === 'refund') payoutWhere.push(sql`FALSE`);
    if (q.minKobo !== undefined) {
      refundWhere.push(sql`r.amount_kobo >= ${BigInt(q.minKobo)}`);
      payoutWhere.push(sql`w.amount_kobo >= ${BigInt(q.minKobo)}`);
    }
    if (q.maxKobo !== undefined) {
      refundWhere.push(sql`r.amount_kobo <= ${BigInt(q.maxKobo)}`);
      payoutWhere.push(sql`w.amount_kobo <= ${BigInt(q.maxKobo)}`);
    }
    if (q.requestedBy) {
      // Withdrawals are asked for by the buyer, never by staff.
      refundWhere.push(sql`r.requested_by_id = ${q.requestedBy}::uuid`);
      payoutWhere.push(sql`FALSE`);
    }
    if (q.buyer) {
      refundWhere.push(sql`i.user_id = ${q.buyer}::uuid`);
      payoutWhere.push(sql`w.user_id = ${q.buyer}::uuid`);
    }
    // Days are Lagos days.
    if (q.from) {
      const from = new Date(q.from + 'T00:00:00+01:00');
      refundWhere.push(sql`r.created_at >= ${from}`);
      payoutWhere.push(sql`w.confirmed_at >= ${from}`);
    }
    if (q.to) {
      const to = new Date(
        new Date(q.to + 'T00:00:00+01:00').getTime() + 86_400_000,
      );
      refundWhere.push(sql`r.created_at < ${to}`);
      payoutWhere.push(sql`w.confirmed_at < ${to}`);
    }
    if (ref) {
      if (ref.kind === 'refund') {
        refundWhere.push(sql`r.number = ${BigInt(ref.number)}`);
        payoutWhere.push(sql`FALSE`);
      } else {
        payoutWhere.push(sql`w.number = ${BigInt(ref.number)}`);
        refundWhere.push(sql`FALSE`);
      }
    } else if (term) {
      refundWhere.push(
        sql`(b.name ILIKE ${term} OR i.number ILIKE ${term} OR rq.name ILIKE ${term})`,
      );
      payoutWhere.push(
        sql`(u.name ILIKE ${term} OR w.reference ILIKE ${term})`,
      );
    }
    const refundFrom = sql`FROM refund_requests r
      JOIN invoices i ON i.id = r.invoice_id
      JOIN users b ON b.id = i.user_id
      JOIN users rq ON rq.id = r.requested_by_id
      WHERE ${Prisma.join(refundWhere, ' AND ')}`;
    const payoutFrom = sql`FROM withdrawals w
      JOIN users u ON u.id = w.user_id
      WHERE ${Prisma.join(payoutWhere, ' AND ')}`;
    const statuses = queueTabStatuses[q.tab];
    const oldest = queueTabOldestFirst(q.tab);
    let after = sql`TRUE`;
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url')
        .toString('utf8')
        .split('|');
      const when = at ? new Date(at) : undefined;
      if (
        !when ||
        Number.isNaN(when.getTime()) ||
        !id ||
        !/^[0-9a-f-]{36}$/i.test(id)
      )
        throw new BadRequestException('Reload the list.');
      after = oldest
        ? sql`(created_at, id) > (${when}, ${id}::uuid)`
        : sql`(created_at, id) < (${when}, ${id}::uuid)`;
    }
    const empty = ['__none__'];
    const refundStatuses = statuses.refund.length ? statuses.refund : empty;
    const payoutStatuses = statuses.payout.length ? statuses.payout : empty;
    const [rows, counts, requesters, rules] = await Promise.all([
      this.db.$queryRaw<Row[]>`
        SELECT * FROM (
          SELECT 'refund'::text AS kind, r.id, r.number, r.status, r.amount_kobo,
                 r.created_at, b.name AS buyer_name, i.number AS invoice_number,
                 r.reason, rq.name AS requester_name, NULL::boolean AS review_required,
                 NULL::text[] AS review_reasons, NULL::text AS processing_issue,
                 NULL::uuid AS bank_id, NULL::text AS levy_status,
                 NULL::timestamptz AS id_received_at
            ${refundFrom} AND r.status = ANY(${refundStatuses}::text[])
          UNION ALL
          SELECT 'payout', w.id, w.number, w.status, w.amount_kobo,
                 w.confirmed_at, u.name, NULL, NULL, NULL, w.review_required,
                 w.review_reasons, w.processing_issue, w.bank_id, w.levy_status,
                 w.id_received_at
            ${payoutFrom} AND w.status = ANY(${payoutStatuses}::text[])
        ) q
        WHERE ${after}
        ORDER BY created_at ${oldest ? sql`ASC` : sql`DESC`}, id ${oldest ? sql`ASC` : sql`DESC`}
        LIMIT ${q.limit + 1}`,
      this.db.$queryRaw<{ tab: string; n: bigint }[]>`
        SELECT tab, count(*) AS n FROM (
          SELECT CASE ${Prisma.join(
            queueTabs.map(
              (t) =>
                sql`WHEN r.status = ANY(${queueTabStatuses[t].refund.length ? queueTabStatuses[t].refund : empty}::text[]) THEN ${t}`,
            ),
            ' ',
          )} END AS tab ${refundFrom}
          UNION ALL
          SELECT CASE ${Prisma.join(
            queueTabs.map(
              (t) =>
                sql`WHEN w.status = ANY(${queueTabStatuses[t].payout.length ? queueTabStatuses[t].payout : empty}::text[]) THEN ${t}`,
            ),
            ' ',
          )} END ${payoutFrom}
        ) c WHERE tab IS NOT NULL GROUP BY tab`,
      this.db.$queryRaw<{ id: string; name: string }[]>`
        SELECT u.id, u.name FROM users u
         WHERE u.id IN (SELECT DISTINCT requested_by_id FROM refund_requests)
         ORDER BY u.name, u.id LIMIT 200`,
      this.db.payoutRules.findUniqueOrThrow({ where: { id: 1 } }),
    ]);
    const page = rows.slice(0, q.limit);
    const bankIds = [
      ...new Set(page.flatMap((r) => (r.bank_id ? [r.bank_id] : []))),
    ];
    const banks = new Map(
      (bankIds.length
        ? await this.db.withdrawalBank.findMany({
            where: { id: { in: bankIds } },
          })
        : []
      ).map((b) => {
        try {
          return [b.id, details(b)] as const;
        } catch {
          return [b.id, undefined] as const;
        }
      }),
    );
    const items = page.map((r) => {
      if (r.kind === 'refund')
        return queueItemSchema.parse({
          ref: formatRefundRef(r.number),
          kind: 'refund',
          id: r.id,
          status: r.status,
          statusLabel: refundStatusLabel(r.status),
          title: r.buyer_name + ' · ' + (r.invoice_number ?? ''),
          summary:
            refundReasonLabels[reasonOf(r.reason ?? '')] +
            ' · by ' +
            (r.requester_name ?? 'staff'),
          amountKobo: kobo(r.amount_kobo),
          createdAt: r.created_at.toISOString(),
          levyWaiting: false,
          idStatus: null,
        });
      const bank = r.bank_id ? banks.get(r.bank_id) : undefined;
      const reasons = reviewReasons(r.review_reasons);
      const first = reasons[0];
      return queueItemSchema.parse({
        ref: formatPayoutRef(r.number),
        kind: 'payout',
        id: r.id,
        status: r.status,
        statusLabel: payoutStatusLabel(r.status, {
          reviewRequired: !!r.review_required,
          processingIssue: r.processing_issue,
          idReceived: !!r.id_received_at,
        }),
        title:
          r.buyer_name + ' · withdrawal' + (bank ? ' to ' + bank.bankName : ''),
        summary:
          (first
            ? withdrawalReviewReasonLabels[first]
            : bank &&
                namesMatch(
                  bank.accountName,
                  bank.firstName + ' ' + bank.lastName,
                )
              ? 'Account name matched'
              : 'Checks passed') + ' · by buyer',
        amountKobo: kobo(r.amount_kobo),
        createdAt: r.created_at.toISOString(),
        levyWaiting: r.levy_status === 'waiting',
        idStatus:
          r.status !== 'id_requested'
            ? null
            : r.id_received_at
              ? 'received'
              : 'waiting',
      });
    });
    const last = page.at(-1);
    const tabCounts = Object.fromEntries(
      queueTabs.map((t) => [
        t,
        Number(counts.find((c) => c.tab === t)?.n ?? 0n),
      ]),
    ) as Record<QueueTab, number>;
    return queuePageSchema.parse({
      items,
      nextCursor:
        rows.length > q.limit && last
          ? Buffer.from(last.created_at.toISOString() + '|' + last.id).toString(
              'base64url',
            )
          : null,
      counts: tabCounts,
      approvalAboveKobo: kobo(rules.approvalAboveKobo),
      requesters: me.ownOnly ? [] : requesters,
    });
  }

  // ---------------------------------------------------------- detail ----
  private async find(ref: string) {
    const parsed = parseQueueRef(ref);
    if (!parsed)
      throw new NotFoundException('No refund or payout has that reference.');
    if (parsed.kind === 'refund') {
      const row = await this.db.refundRequest.findUnique({
        where: { number: BigInt(parsed.number) },
        select: { id: true },
      });
      if (!row) throw new NotFoundException('No refund has that reference.');
      return { kind: 'refund' as const, id: row.id };
    }
    const row = await this.db.withdrawal.findUnique({
      where: { number: BigInt(parsed.number) },
      select: { id: true, confirmedAt: true },
    });
    if (!row?.confirmedAt)
      throw new NotFoundException('No payout has that reference.');
    return { kind: 'payout' as const, id: row.id };
  }

  async detail(who: AuthIdentity, ref: string) {
    const me = await this.reader(who);
    const found = await this.find(ref);
    if (me.ownOnly) {
      const own =
        found.kind === 'refund' &&
        (await this.db.refundRequest.count({
          where: { id: found.id, requestedById: me.user.id },
        }));
      if (!own)
        throw new NotFoundException('No refund of yours has that reference.');
    }
    return found.kind === 'refund'
      ? this.refundDetail(me, found.id)
      : this.payoutDetail(me, found.id);
  }

  private async ledgerEntries(
    references: string[],
    labels: (ref: string) => string,
  ) {
    if (!references.length) return [];
    const rows = await this.db.$queryRaw<{ reference: string; seq: bigint }[]>`
      SELECT lt.reference, j.seq FROM ledger_transactions lt
        JOIN ledger_journals j ON j.transaction_id = lt.id
       WHERE lt.reference = ANY(${references}::text[])
       ORDER BY j.seq`;
    return rows.map((r) => ({
      entryNumber: ledgerNumber(r.seq),
      label: labels(r.reference),
    }));
  }

  private async refundDetail(
    me: Awaited<ReturnType<RefundsPayoutsService['reader']>>,
    id: string,
  ) {
    const r = await this.db.refundRequest.findUniqueOrThrow({
      where: { id },
      include: {
        invoice: {
          select: {
            id: true,
            number: true,
            userId: true,
            user: { select: { id: true, name: true } },
          },
        },
        requestedBy: { select: { id: true, name: true, role: true } },
        decidedBy: { select: { name: true } },
        firstApprovedBy: { select: { name: true } },
        lines: { include: { line: { include: { lot: true } } } },
        ticket: {
          select: {
            id: true,
            number: true,
            messages: {
              select: { attachments: { select: { id: true } } },
              orderBy: { createdAt: 'asc' },
              take: 50,
            },
          },
        },
        resubmits: { select: { number: true } },
        resubmittedAs: { select: { number: true } },
        refund: { select: { id: true } },
      },
    });
    const wallet = await this.db.wallet.findUnique({
      where: { userId: r.invoice.userId },
      select: { id: true },
    });
    const prefix = 'staff-refund:' + r.id + ':';
    const refs = r.refund
      ? (
          await this.db.ledgerTransaction.findMany({
            where: { reference: { startsWith: prefix } },
            select: { reference: true },
            take: 100,
          })
        ).map((t) => t.reference)
      : [];
    const lines = r.lines.map((l) => {
      const line = l.line;
      const amount = kobo(l.amountKobo);
      const before =
        kobo(line.refundedKobo) - (r.status === 'approved' ? amount : 0);
      let feesPart = 0;
      try {
        const split = splitRefund(
          {
            hammerKobo: kobo(line.hammerKobo),
            premiumKobo: kobo(line.premiumKobo),
            lotFeeKobo: kobo(line.lotFeeKobo),
            vatKobo: kobo(line.vatKobo),
            totalKobo: kobo(line.totalKobo),
          },
          Math.max(0, before),
          amount,
        );
        feesPart = split.lotFeeKobo + split.vatKobo;
      } catch {
        feesPart = 0;
      }
      return {
        lotNumber: line.lot.lotNumber,
        title: line.lot.title,
        hammerKobo: kobo(line.hammerKobo),
        premiumKobo: kobo(line.premiumKobo),
        feesKobo: kobo(line.lotFeeKobo) + kobo(line.vatKobo),
        requestedKobo: amount,
        refundFeesKobo: feesPart,
      };
    });
    const amount = kobo(r.amountKobo);
    const difference = refundDifferenceKobo(amount, lines);
    const rule = refundRule(r, {
      userId: me.user.id,
      admin: me.admin,
      first: me.can('refunds.manage'),
    });
    const decidable = me.can('invoices.read');
    const note = decrypt(r.noteCiphertext, 'invoice-note');
    const decision = decrypt(r.decisionCiphertext, 'invoice-note');
    const history = [
      {
        label: 'Requested',
        by: r.requestedBy.name,
        at: r.createdAt.toISOString(),
        note,
      },
      ...(r.firstApprovedAt
        ? [
            {
              label: 'First approval (old two-step rule)',
              by: r.firstApprovedBy?.name ?? null,
              at: r.firstApprovedAt.toISOString(),
              note: decrypt(r.firstNoteCiphertext, 'invoice-note'),
            },
          ]
        : []),
      ...(r.decidedAt
        ? [
            {
              label:
                r.status === 'approved'
                  ? 'Approved and paid to wallet'
                  : r.status === 'sent_back'
                    ? 'Sent back'
                    : 'Rejected',
              by: r.decidedBy?.name ?? null,
              at: r.decidedAt.toISOString(),
              note: decision,
            },
          ]
        : []),
    ];
    return refundDetailSchema.parse({
      kind: 'refund',
      ref: formatRefundRef(r.number),
      id: r.id,
      status: r.status,
      statusLabel: refundStatusLabel(r.status),
      amountKobo: amount,
      buyer: { id: r.invoice.user.id, name: r.invoice.user.name },
      walletId: wallet?.id ?? null,
      invoice: { id: r.invoice.id, number: r.invoice.number },
      requestedBy: {
        id: r.requestedBy.id,
        name: r.requestedBy.name,
        role: r.requestedBy.role,
      },
      createdAt: r.createdAt.toISOString(),
      reason: reasonOf(r.reason),
      reasonLabel: refundReasonLabels[reasonOf(r.reason)],
      note,
      ticket: r.ticket
        ? {
            id: r.ticket.id,
            number: r.ticket.number,
            photos: r.ticket.messages
              .flatMap((m) => m.attachments.map((a) => a.id))
              .slice(0, 12),
          }
        : null,
      lines,
      hammerPremiumKobo: difference.hammerPremiumKobo,
      differenceKobo: difference.differenceKobo,
      resubmits: r.resubmits ? formatRefundRef(r.resubmits.number) : null,
      resubmittedAs: r.resubmittedAs
        ? formatRefundRef(r.resubmittedAs.number)
        : null,
      ledgerEntries: await this.ledgerEntries(refs, () => 'Refund to wallet'),
      history,
      can: {
        approve: decidable && rule.canApprove,
        reject: decidable && rule.canReject,
        sendBack: decidable && rule.canReject,
        resubmit:
          r.status === 'sent_back' &&
          !r.resubmittedAs &&
          r.requestedById === me.user.id &&
          me.can('refunds.request'),
      },
      blockedReason: rule.waiting || null,
    });
  }

  private async payoutDetail(
    me: Awaited<ReturnType<RefundsPayoutsService['reader']>>,
    id: string,
  ) {
    const w = await this.db.withdrawal.findUniqueOrThrow({
      where: { id },
      include: {
        user: { select: { id: true, name: true } },
        bank: true,
        decidedBy: { select: { name: true } },
        idRequestedBy: { select: { name: true } },
        idReceivedBy: { select: { name: true } },
        retryOf: { select: { number: true } },
        retriedAs: { select: { number: true } },
        levyDecidedBy: { select: { name: true } },
      },
    });
    let bank: ReturnType<typeof details> | undefined;
    try {
      bank = details(w.bank);
    } catch {
      bank = undefined;
    }
    const reasons = reviewReasons(w.reviewReasons);
    const total = kobo(w.totalKobo);
    const [
      usedBefore,
      openFlags,
      frozen,
      strikes,
      lastTopup,
      journal,
      balance,
    ] = await Promise.all([
      this.db.withdrawal.findFirst({
        where: {
          bankId: w.bankId,
          status: 'success',
          id: { not: w.id },
          confirmedAt: { lt: w.confirmedAt ?? new Date() },
        },
        orderBy: { confirmedAt: 'desc' },
        select: { number: true, checkedAt: true, confirmedAt: true },
      }),
      this.db.riskFlag.count({ where: { userId: w.userId, status: 'open' } }),
      this.db.walletFreeze.findFirst({
        where: { walletId: w.walletId, unfrozenAt: null },
        select: { id: true },
      }),
      this.db.strike.findMany({
        where: { userId: w.userId, revokedAt: null },
        orderBy: { createdAt: 'desc' },
        select: { reason: true, createdAt: true },
        take: 3,
      }),
      this.db.payment.findFirst({
        where: {
          userId: w.userId,
          status: 'credited',
          verifiedAt: { not: null },
        },
        orderBy: { verifiedAt: 'desc' },
        select: { creditKobo: true, verifiedAt: true },
      }),
      // The balance the buyer had before this payout set money aside.
      this.db.$queryRaw<
        { available_after_kobo: bigint | null; amount_kobo: bigint }[]
      >`
        SELECT j.available_after_kobo, j.amount_kobo FROM ledger_transactions lt
          JOIN ledger_journals j ON j.transaction_id = lt.id
         WHERE lt.reference = ${'withdraw:hold:' + w.id} LIMIT 1`,
      ['review', 'id_requested', 'queued'].includes(w.status)
        ? this.withdrawals.paystackBalance()
        : Promise.resolve(null),
    ]);
    const bidsSince = lastTopup?.verifiedAt
      ? await this.db.bid.count({
          where: { userId: w.userId, createdAt: { gte: lastTopup.verifiedAt } },
        })
      : 0;
    const hold = journal[0];
    const availableBefore =
      hold?.available_after_kobo !== null &&
      hold?.available_after_kobo !== undefined
        ? kobo(hold.available_after_kobo) + total
        : null;
    const bvnName = bank ? bank.firstName + ' ' + bank.lastName : '';
    const checks: PayoutCheck[] = [
      {
        key: 'name',
        ok: !!bank && namesMatch(bank.accountName, bvnName),
        title:
          bank && namesMatch(bank.accountName, bvnName)
            ? 'Account name matches the buyer'
            : 'Account name doesn’t match the buyer',
        detail: bank
          ? bank.bankName +
            ' says ' +
            bank.accountName +
            ' · BVN name ' +
            bvnName
          : 'Bank details could not be read.',
      },
      // Information only (owner 2026-12-04): never blocks a payout.
      {
        key: 'bank_used',
        ok: !!usedBefore,
        title: usedBefore
          ? 'Bank account used before'
          : 'First payout to this account',
        detail: usedBefore
          ? formatPayoutRef(usedBefore.number) +
            ' paid to this account on ' +
            shortDate(
              usedBefore.checkedAt ?? usedBefore.confirmedAt ?? new Date(),
            )
          : 'For information only. It doesn’t stop the payout.',
      },
      {
        key: 'fraud',
        ok: !openFlags && !frozen && !reasons.includes('account_held'),
        title: frozen
          ? 'Wallet is frozen'
          : openFlags
            ? openFlags +
              (openFlags === 1 ? ' open fraud flag' : ' open fraud flags')
            : 'No fraud flags, wallet not frozen',
        detail: strikes.length
          ? strikes.length +
            (strikes.length === 1 ? ' strike' : ' strikes') +
            ' (' +
            strikes
              .map((s) => s.reason.slice(0, 40) + ', ' + shortDate(s.createdAt))
              .join('; ') +
            ')'
          : 'No strikes',
      },
      {
        key: 'topup',
        ok: !reasons.includes('unspent_topup'),
        title: reasons.includes('unspent_topup')
          ? 'Topped up, then asked to withdraw'
          : 'Not a top-up straight back out',
        detail:
          lastTopup?.verifiedAt && lastTopup.creditKobo !== null
            ? formatNaira(kobo(lastTopup.creditKobo)) +
              ' topped up ' +
              ago(lastTopup.verifiedAt) +
              ', ' +
              (bidsSince
                ? bidsSince + (bidsSince === 1 ? ' bid since' : ' bids since')
                : 'no bids since')
            : 'No bank top-ups on record',
      },
      ...(balance === null &&
      !['review', 'id_requested', 'queued'].includes(w.status)
        ? []
        : [
            {
              key: 'balance' as const,
              ok: balance !== null && balance >= total,
              title:
                balance === null
                  ? 'Couldn’t check our Paystack balance'
                  : balance >= total
                    ? 'Enough money in our Paystack balance'
                    : 'Not enough in our Paystack balance',
              detail:
                balance === null
                  ? 'Paystack didn’t answer. Transfers wait if the balance is short.'
                  : formatNaira(balance) + ' available for transfers',
            },
          ]),
    ];
    const ledgerRefs = [
      ...[
        'hold',
        'cancel',
        'freeze',
        'release',
        'pay',
        'reverse',
        'fee',
        'reject',
        'levy-hold',
        'levy-release',
        'levy-kept',
      ].map((k) => 'withdraw:' + k + ':' + w.id),
      'withdraw:levy-release:' + w.id + ':release',
      'withdraw:levy-kept:' + w.id + ':release',
    ];
    const ledgerLabel = (reference: string) => {
      const [, k = '', , tail] = reference.split(':');
      if (k === 'levy-release')
        return tail
          ? 'Stamp duty released to the buyer'
          : 'Stamp duty returned by the bank';
      if (k === 'levy-kept')
        return tail
          ? 'Stamp duty released to pay Paystack'
          : 'Stamp duty kept by Paystack';
      return (
        (
          {
            hold: 'Set aside for this payout',
            cancel: 'Released: cancelled by the buyer',
            freeze: 'Released: wallet frozen',
            release: 'Released: transfer failed',
            pay: 'Paid out',
            reverse: 'Returned: reversed by the bank',
            fee: 'Transfer fee',
            reject: 'Released: rejected',
            'levy-hold': '₦50 stamp duty set aside',
          } as Record<string, string>
        )[k] ?? reference
      );
    };
    const decision = decrypt(w.decisionNoteCiphertext, 'withdrawal-decision');
    // The note finance wrote when recording the ID lives in the audit log.
    const idAudit = w.idReceivedAt
      ? await this.db.auditLog.findFirst({
          where: {
            entityType: 'withdrawal',
            entityId: w.id,
            action: 'withdrawal.id_received',
          },
          select: { afterCiphertext: true },
        })
      : null;
    const idNote = idNoteOf(decrypt(idAudit?.afterCiphertext ?? null, 'audit'));
    const history = [
      ...(w.confirmedAt
        ? [
            {
              label: w.retryOfId ? 'Retry started' : 'Requested',
              by: w.retryOfId ? (w.decidedBy?.name ?? null) : 'Buyer',
              at: w.confirmedAt.toISOString(),
              note: null,
            },
          ]
        : []),
      ...(w.idRequestedAt
        ? [
            {
              label: 'Asked the buyer for ID',
              by: w.idRequestedBy?.name ?? null,
              at: w.idRequestedAt.toISOString(),
              note: null,
            },
          ]
        : []),
      ...(w.idReceivedAt
        ? [
            {
              label: 'ID received from the buyer',
              by: w.idReceivedBy?.name ?? null,
              at: w.idReceivedAt.toISOString(),
              note: idNote,
            },
          ]
        : []),
      ...(w.decidedAt && !w.retryOfId
        ? [
            {
              label: w.status === 'rejected' ? 'Rejected' : 'Approved',
              by: w.decidedBy?.name ?? null,
              at: w.decidedAt.toISOString(),
              note: decision,
            },
          ]
        : []),
      ...(w.attemptedAt
        ? [
            {
              label: 'Sent to Paystack',
              by: null,
              at: w.attemptedAt.toISOString(),
              note: null,
            },
          ]
        : []),
      ...(['success', 'failed', 'reversed', 'cancelled'].includes(w.status)
        ? [
            {
              label: payoutStatusLabel(w.status, {
                reviewRequired: w.reviewRequired,
              }),
              by: w.status === 'cancelled' ? 'Buyer' : null,
              at: (w.checkedAt ?? w.attemptedAt ?? w.createdAt).toISOString(),
              note: w.failureReason,
            },
          ]
        : []),
      ...(w.levyDecidedAt && w.levyStatus
        ? [
            {
              label: payoutLevyLabels[levyStatusOf(w.levyStatus)],
              by: w.levyDecidedBy?.name ?? null,
              at: w.levyDecidedAt.toISOString(),
              note: decrypt(w.levyNoteCiphertext, 'withdrawal-decision'),
            },
          ]
        : []),
    ];
    const manage = me.can('withdrawals.manage') && me.can('finance.read');
    const notOwn = w.userId !== me.user.id;
    return payoutDetailSchema.parse({
      kind: 'payout',
      ref: formatPayoutRef(w.number),
      id: w.id,
      status: w.status,
      statusLabel: payoutStatusLabel(w.status, {
        reviewRequired: w.reviewRequired,
        processingIssue: w.processingIssue,
        idReceived: !!w.idReceivedAt,
      }),
      amountKobo: kobo(w.amountKobo),
      feeKobo: kobo(w.feeKobo),
      levyKobo: kobo(w.levyKobo),
      totalKobo: total,
      buyer: w.user,
      walletId: w.walletId,
      bank: {
        bankName: bank?.bankName ?? 'Bank',
        last4: bank?.accountNumber.slice(-4) ?? '····',
        accountName: bank?.accountName ?? '',
      },
      createdAt: (w.confirmedAt ?? w.createdAt).toISOString(),
      reviewRequired: w.reviewRequired,
      reasons,
      availableBeforeKobo: availableBefore,
      checks,
      failureReason: w.failureReason,
      paystackReference: w.reference,
      waitingForBalance:
        w.status === 'queued' && w.processingIssue === 'low_balance',
      retryOf: w.retryOf ? formatPayoutRef(w.retryOf.number) : null,
      retriedAs: w.retriedAs ? formatPayoutRef(w.retriedAs.number) : null,
      returnedKobo: w.returnedKobo === null ? null : kobo(w.returnedKobo),
      levy: w.levyStatus
        ? {
            status: levyStatusOf(w.levyStatus),
            held: !!w.levyHoldId,
            decidedBy: w.levyDecidedBy?.name ?? null,
            decidedAt: w.levyDecidedAt?.toISOString() ?? null,
            note: decrypt(w.levyNoteCiphertext, 'withdrawal-decision'),
          }
        : null,
      idCheck: w.idRequestedAt
        ? {
            status: w.idReceivedAt ? 'received' : 'waiting',
            requestedBy: w.idRequestedBy?.name ?? null,
            requestedAt: w.idRequestedAt.toISOString(),
            receivedBy: w.idReceivedBy?.name ?? null,
            receivedAt: w.idReceivedAt?.toISOString() ?? null,
            note: idNote,
          }
        : null,
      ledgerEntries: await this.ledgerEntries(ledgerRefs, ledgerLabel),
      history,
      can: {
        approve:
          manage && notOwn && ['review', 'id_requested'].includes(w.status),
        reject:
          manage && notOwn && ['review', 'id_requested'].includes(w.status),
        askForId: manage && notOwn && w.status === 'review',
        idReceived:
          manage && notOwn && w.status === 'id_requested' && !w.idReceivedAt,
        retry:
          manage &&
          notOwn &&
          ['failed', 'reversed'].includes(w.status) &&
          !w.payoutId &&
          !w.retryOfId &&
          retryable(w) &&
          !w.retriedAs,
        sendNow: manage && w.status === 'queued',
        levyReturned: manage && notOwn && w.levyStatus === 'waiting',
        levyKept: manage && notOwn && w.levyStatus === 'waiting',
      },
    });
  }

  // --------------------------------------------------------- actions ----
  async act(
    who: AuthIdentity,
    ref: string,
    action:
      | 'approve'
      | 'reject'
      | 'send-back'
      | 'resubmit'
      | 'ask-for-id'
      | 'retry'
      | 'send-now'
      | 'levy-returned'
      | 'levy-kept'
      | 'id-received',
    input: unknown,
  ) {
    const parsed = queueActionSchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'Add a short note.',
      );
    const v = parsed.data;
    const found = await this.find(ref);
    const result = (status: string, message: string) =>
      queueActionResultSchema.parse({ ref, status, message });
    if (found.kind === 'refund') {
      if (action === 'approve' || action === 'reject') {
        const out = await this.invoices.decideRefund(who, {
          idempotencyKey: v.idempotencyKey,
          requestId: found.id,
          approve: action === 'approve',
          step: 'admin',
          note: v.note,
        });
        return result(
          action === 'approve' ? 'approved' : 'rejected',
          out.message,
        );
      }
      if (action === 'send-back') {
        const out = await this.invoices.sendBackRefund(who, {
          idempotencyKey: v.idempotencyKey,
          requestId: found.id,
          note: v.note,
        });
        return result('sent_back', out.message);
      }
      if (action === 'resubmit') {
        // Same items and amounts, with the requester's new note; to change
        // amounts they ask again from the invoice.
        const old = await this.db.refundRequest.findUniqueOrThrow({
          where: { id: found.id },
          include: { lines: true, ticket: { select: { number: true } } },
        });
        const out = await this.invoices.requestRefund(who, {
          idempotencyKey: v.idempotencyKey,
          invoiceId: old.invoiceId,
          reason: old.reason,
          note: v.note,
          lines: old.lines.map((l) => ({
            lineId: l.lineId,
            amountKobo: kobo(l.amountKobo),
          })),
          ...(old.ticket ? { ticketNumber: old.ticket.number } : {}),
          resubmitsId: old.id,
        });
        return result('requested', out.message);
      }
      throw new BadRequestException('That action isn’t available for refunds.');
    }
    // Payouts: confirm the staff session (and MFA where enrolled) first;
    // the withdrawal service checks the permission and the money rules.
    await this.db.$transaction((tx) =>
      this.staff.actor(tx, who, 'withdrawals.manage'),
    );
    const id = found.id;
    const actor = who.user.id;
    switch (action) {
      case 'approve':
      case 'reject': {
        const row = await this.withdrawals.review(
          actor,
          id,
          action === 'approve',
          v.note,
        );
        return result(
          row.status,
          action === 'approve'
            ? 'Approved. The transfer goes to Paystack in a few seconds.'
            : 'Rejected. The money is back in the buyer’s wallet and they’ve been emailed the reason.',
        );
      }
      case 'ask-for-id': {
        const row = await this.withdrawals.askForId(actor, id, v.note);
        return result(
          row.status,
          'The buyer has been emailed to send their ID. The money stays set aside.',
        );
      }
      case 'id-received': {
        const row = await this.withdrawals.markIdReceived(actor, id, v.note);
        return result(
          row.status,
          'Recorded: the buyer sent their ID. Check it, then approve or reject.',
        );
      }
      case 'retry': {
        const row = await this.withdrawals.retry(actor, id, v.note);
        return result(
          row.status,
          'Retry started as ' + formatPayoutRef(row.number) + '.',
        );
      }
      case 'send-now': {
        const row = await this.withdrawals.sendNow(actor, id);
        return result(
          row.status,
          row.processingIssue === 'low_balance'
            ? 'Still waiting: our Paystack balance doesn’t cover it yet.'
            : 'Sent to Paystack.',
        );
      }
      case 'levy-returned':
      case 'levy-kept': {
        const row = await this.withdrawals.settleLevy(
          actor,
          id,
          action === 'levy-returned' ? 'returned' : 'kept',
          v.note,
        );
        return result(
          row.status,
          action === 'levy-returned'
            ? 'The ₦50 is back in the buyer’s wallet and they’ve been emailed.'
            : 'Recorded: Paystack kept the ₦50. The buyer has been emailed.',
        );
      }
      default:
        throw new BadRequestException(
          'That action isn’t available for payouts.',
        );
    }
  }
}

function idNoteOf(json: string | null) {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    return value &&
      typeof value === 'object' &&
      'note' in value &&
      typeof value.note === 'string'
      ? value.note
      : null;
  } catch {
    return null;
  }
}
function levyStatusOf(value: string): PayoutLevyStatus {
  return payoutLevyStatuses.find((s) => s === value) ?? 'waiting';
}
