import {
  FINANCE_APPROVALS_SHOWN,
  financeApprovalsSchema,
  fromLedgerKobo,
  refundReasonLabels,
  type FinanceApproval,
  type RefundReason,
  type StaffPermission,
} from '@auction-ng/shared';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import { refundRule } from '../invoices/invoice-service';
import type { Tx } from '../lot-setup/lot-setup-base';

// "Waiting for approval" on the Finance overview (owner, 2026-12-03). Reads
// the three existing queues only; deciding goes through each queue's own
// endpoint, which checks every rule again. A queue the viewer can't read is
// left out entirely.

const take = FINANCE_APPROVALS_SHOWN;

export async function readFinanceApprovals(tx: Tx, who: AuthIdentity) {
  const { permissions, user } = await staffAccess(tx, who.user.id);
  const can = (p: StaffPermission) => permissions.includes(p);
  const me = who.user.id;
  const items: FinanceApproval[] = [];
  let total = 0;

  if (can('invoices.read')) {
    const where = { status: 'requested' };
    const [rows, count] = await Promise.all([
      tx.refundRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        include: {
          invoice: {
            select: { number: true, user: { select: { name: true } } },
          },
          requestedBy: { select: { name: true } },
        },
      }),
      tx.refundRequest.count({ where }),
    ]);
    total += count;
    for (const r of rows) {
      const rule = refundRule(r, {
        userId: me,
        admin: user.role === 'admin',
        first: can('refunds.manage'),
      });
      items.push({
        kind: 'refund',
        id: r.id,
        title: `${r.invoice.user.name} · ${r.invoice.number}`,
        detail: refundReasonLabels[r.reason as RefundReason] ?? 'Refund',
        amountKobo: fromLedgerKobo(r.amountKobo),
        requestedBy: r.requestedBy.name,
        requestedAt: r.createdAt.toISOString(),
        mine: r.requestedById === me,
        canDecide: rule.canApprove,
        waiting: rule.waiting,
      });
    }
  }

  // The review endpoint is open to finance and admin accounts only.
  if (can('withdrawals.manage')) {
    const where = { status: 'review' };
    const [rows, count] = await Promise.all([
      tx.withdrawal.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        include: { user: { select: { name: true } } },
      }),
      tx.withdrawal.count({ where }),
    ]);
    total += count;
    // Anyone whose role can review withdrawals, whatever the role is called.
    const reviewer = can('withdrawals.manage');
    for (const r of rows)
      items.push({
        kind: 'payout',
        id: r.id,
        title: `Withdrawal · ${r.user.name}`,
        detail: r.reviewRequired ? 'Held for manual review' : 'Held for review',
        amountKobo: fromLedgerKobo(r.amountKobo),
        requestedBy: r.user.name,
        requestedAt: r.createdAt.toISOString(),
        mine: false,
        canDecide: reviewer,
        waiting: reviewer ? '' : 'Waiting for finance to review.',
      });
  }

  if (can('expenses.read')) {
    const where = { status: 'pending' };
    const [rows, count] = await Promise.all([
      tx.expense.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        include: {
          category: { select: { name: true } },
          recordedBy: { select: { name: true } },
        },
      }),
      tx.expense.count({ where }),
    ]);
    total += count;
    for (const r of rows) {
      const mine = r.recordedById === me;
      const canDecide = !mine && can('expenses.approve');
      items.push({
        kind: 'expense',
        id: r.id,
        title: `${r.vendor} · ${r.description}`,
        detail: r.category.name,
        amountKobo: fromLedgerKobo(r.amountKobo),
        requestedBy: r.recordedBy.name,
        requestedAt: r.createdAt.toISOString(),
        mine,
        canDecide,
        waiting: mine
          ? 'You recorded this expense, so someone else must approve it.'
          : canDecide
            ? ''
            : 'Waiting for someone who can approve expenses.',
      });
    }
  }

  items.sort(
    (a, b) =>
      a.requestedAt.localeCompare(b.requestedAt) || a.id.localeCompare(b.id),
  );
  return financeApprovalsSchema.parse({
    items: items.slice(0, take),
    total,
  });
}
