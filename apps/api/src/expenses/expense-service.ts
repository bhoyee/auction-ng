import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  EXPENSE_MAX_CATEGORIES,
  EXPENSE_RECEIPT_MAX_BYTES,
  expenseBudgetCopySchema,
  expenseBudgetQuerySchema,
  expenseBudgetSetSchema,
  expenseCategorySaveSchema,
  expenseDecisionSchema,
  expenseListQuerySchema,
  expenseNeedsApproval,
  expenseNeedsReceipt,
  expenseRecordSchema,
  expenseSettingsSaveSchema,
  expenseVoidSchema,
  formatNaira,
  lagosToday,
  previousExpenseMonth,
  sniffExpenseReceipt,
  staffPermissionsFor,
  type ExpenseBudgetSummary,
  type ExpenseDetail,
  type ExpenseOptions,
  type ExpensePage,
  type ExpensePaidFrom,
  type ExpenseRow,
  type ExpenseSettings,
  type ExpenseStatus,
  type StaffPermission,
} from '@auction-ng/shared';
import type { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import { staffAccess } from '../auth/staff-access';
import {
  blocked,
  fieldError,
  LotSetupBase,
  parseInput,
  type Tx,
} from '../lot-setup/lot-setup-base';
import { decryptPii, encryptPii } from '../security/pii';

// Finance part 2 (owner, 2026-12-02): company expenses. Kept apart from the
// wallet ledger, so nothing here moves buyer money. Over the approval
// threshold an expense waits for one approval by someone with
// expenses.approve, never the person who recorded it (the database refuses
// it too).

const receiptPurpose = 'expense-receipt';
const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (v: string) => new Date(v + 'T00:00:00.000Z');
const monthRange = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return {
    gte: new Date(Date.UTC(y, m - 1, 1)),
    lt: new Date(Date.UTC(y, m, 1)),
  };
};
const kobo = (v: bigint) => Number(v);
const encodeCursor = (date: string, id: string) =>
  Buffer.from(JSON.stringify([date, id])).toString('base64url');
function decodeCursor(v: string | undefined) {
  if (!v) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(v, 'base64url').toString());
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed[0]) &&
      typeof parsed[1] === 'string' &&
      /^[0-9a-f-]{36}$/.test(parsed[1])
    )
      return { date: parsed[0], id: parsed[1] };
  } catch {
    /* fall through */
  }
  throw fieldError('cursor', 'Reload the list and try again.', 400);
}

const rowInclude = {
  category: { select: { name: true } },
  location: { select: { name: true } },
  recordedBy: { select: { name: true } },
  receipt: { select: { name: true, contentType: true, bytes: true } },
} as const;
type RowRecord = Prisma.ExpenseGetPayload<{ include: typeof rowInclude }>;

export class ExpenseService extends LotSetupBase {
  private async access(
    tx: Tx,
    who: AuthIdentity,
    permission: StaffPermission = 'expenses.read',
  ) {
    await this.staff.actor(tx, who, permission);
    const { permissions, user } = await staffAccess(tx, who.user.id);
    const can = (p: StaffPermission) => permissions.includes(p);
    return { can, admin: user.role === 'admin' };
  }

  private row(r: RowRecord, me: string): ExpenseRow {
    return {
      id: r.id,
      amountKobo: kobo(r.amountKobo),
      expenseDate: day(r.expenseDate),
      categoryId: r.categoryId,
      categoryName: r.category.name,
      locationName: r.location?.name ?? null,
      vendor: r.vendor,
      description: r.description,
      paidFrom: r.paidFrom as ExpensePaidFrom,
      status: r.status as ExpenseStatus,
      neededApproval: r.neededApproval,
      hasReceipt: !!r.receipt,
      recordedBy: r.recordedBy.name,
      recordedByMe: r.recordedById === me,
      recordedAt: r.createdAt.toISOString(),
    };
  }

  /** Tells open staff screens to refresh quietly. */
  private async signal(tx: Tx, id: string, key: string) {
    await tx.staffActivityEvent.createMany({
      data: [
        {
          sourceKey: `workspace.changed:expense:${key}`.slice(0, 240),
          kind: 'workspace.changed',
          entityId: id,
        },
      ],
      skipDuplicates: true,
    });
  }

  // ----------------------------------------------------------------- read ---

  async list(who: AuthIdentity, input: unknown): Promise<ExpensePage> {
    const f = parseInput(expenseListQuerySchema, input);
    const cursor = decodeCursor(f.cursor);
    return this.db.$transaction(async (tx) => {
      const { can } = await this.access(tx, who);
      const and: Prisma.ExpenseWhereInput[] = [];
      if (f.month) and.push({ expenseDate: monthRange(f.month) });
      if (f.categoryId) and.push({ categoryId: f.categoryId });
      if (f.status) and.push({ status: f.status });
      if (f.search)
        and.push({
          OR: [
            { vendor: { contains: f.search, mode: 'insensitive' } },
            { description: { contains: f.search, mode: 'insensitive' } },
          ],
        });
      if (cursor)
        and.push({
          OR: [
            { expenseDate: { lt: asDate(cursor.date) } },
            { expenseDate: asDate(cursor.date), id: { lt: cursor.id } },
          ],
        });
      const [rows, pendingCount] = await Promise.all([
        tx.expense.findMany({
          where: { AND: and },
          include: rowInclude,
          orderBy: [{ expenseDate: 'desc' }, { id: 'desc' }],
          take: f.limit + 1,
        }),
        tx.expense.count({ where: { status: 'pending' } }),
      ]);
      const page = rows.slice(0, f.limit);
      const last = page.at(-1);
      return {
        items: page.map((r) => this.row(r, who.user.id)),
        nextCursor:
          rows.length > f.limit && last
            ? encodeCursor(day(last.expenseDate), last.id)
            : null,
        pendingCount,
        canRecord: can('expenses.record'),
        canApprove: can('expenses.approve'),
        canBudget: can('expenses.budget'),
      };
    });
  }

  async get(who: AuthIdentity, id: string): Promise<ExpenseDetail> {
    return this.db.$transaction(async (tx) => {
      const { can } = await this.access(tx, who);
      const r = await tx.expense.findUnique({
        where: { id },
        include: {
          ...rowInclude,
          decidedBy: { select: { name: true } },
          voidedBy: { select: { name: true } },
        },
      });
      if (!r) throw new NotFoundException('Expense not found.');
      const mine = r.recordedById === who.user.id;
      const approver = can('expenses.approve');
      const pending = r.status === 'pending';
      return {
        ...this.row(r, who.user.id),
        receipt: r.receipt
          ? {
              name: r.receipt.name,
              contentType: r.receipt.contentType as
                'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp',
              bytes: r.receipt.bytes,
            }
          : null,
        decidedBy: r.decidedBy?.name ?? null,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        decisionNote: r.decisionNote,
        voidedBy: r.voidedBy?.name ?? null,
        voidedAt: r.voidedAt?.toISOString() ?? null,
        voidReason: r.voidReason,
        canDecide: pending && approver && !mine,
        canVoid:
          approver && (r.status === 'recorded' || r.status === 'pending'),
        waiting: !pending
          ? null
          : mine
            ? 'You recorded this expense, so someone else must approve it.'
            : approver
              ? null
              : 'Waiting for someone who can approve expenses.',
      };
    });
  }

  async receipt(who: AuthIdentity, id: string) {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who);
      const r = await tx.expenseReceipt.findUnique({
        where: { expenseId: id },
      });
      if (!r) throw new NotFoundException('This expense has no receipt.');
      return {
        name: r.name,
        type: r.contentType,
        content: Buffer.from(
          decryptPii(Buffer.from(r.contentCiphertext), receiptPurpose),
          'base64',
        ),
      };
    });
  }

  /** Who could approve: admins, and staff whose role grants expenses.approve. */
  private async approvers(tx: Tx, except: string) {
    const staff = await tx.user.findMany({
      where: {
        role: { not: 'buyer' },
        status: 'active',
        archivedAt: null,
        id: { not: except },
      },
      select: {
        name: true,
        role: true,
        staffMembership: {
          select: { role: { select: { permissions: true, archivedAt: true } } },
        },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 1000,
    });
    return staff
      .filter((u) => {
        const assigned = u.staffMembership?.role;
        return staffPermissionsFor(
          u.role,
          assigned
            ? assigned.archivedAt
              ? []
              : assigned.permissions
            : undefined,
        ).includes('expenses.approve');
      })
      .map((u) => u.name);
  }

  async options(who: AuthIdentity): Promise<ExpenseOptions> {
    return this.db.$transaction(async (tx) => {
      await this.access(tx, who, 'expenses.record');
      const [categories, locations, settings, approvers] = await Promise.all([
        tx.expenseCategory.findMany({
          where: { active: true },
          select: { id: true, name: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          take: EXPENSE_MAX_CATEGORIES,
        }),
        tx.location.findMany({
          where: { archivedAt: null },
          select: { id: true, name: true },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          take: 200,
        }),
        tx.expenseSettings.findUniqueOrThrow({ where: { id: 1 } }),
        this.approvers(tx, who.user.id),
      ]);
      return {
        categories,
        locations,
        approvalOverKobo: kobo(settings.approvalOverKobo),
        receiptOverKobo: kobo(settings.receiptOverKobo),
        approvers: approvers.slice(0, 5),
        approverCount: approvers.length,
        today: lagosToday(),
      };
    });
  }

  async budgets(
    who: AuthIdentity,
    input: unknown,
  ): Promise<ExpenseBudgetSummary> {
    const v = parseInput(expenseBudgetQuerySchema, input);
    const month = v.month ?? lagosToday().slice(0, 7);
    return this.db.$transaction(async (tx) => {
      const { can } = await this.access(tx, who);
      const range = monthRange(month);
      const [categories, budgets, spend] = await Promise.all([
        tx.expenseCategory.findMany({
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          take: EXPENSE_MAX_CATEGORIES,
        }),
        tx.expenseBudget.findMany({ where: { month: range.gte } }),
        tx.expense.groupBy({
          by: ['categoryId', 'status'],
          where: {
            expenseDate: range,
            status: { in: ['recorded', 'pending'] },
          },
          _sum: { amountKobo: true },
        }),
      ]);
      const budgetOf = new Map(
        budgets.map((b) => [b.categoryId, kobo(b.amountKobo)]),
      );
      const sum = (id: string, status: string) =>
        kobo(
          spend.find((s) => s.categoryId === id && s.status === status)?._sum
            .amountKobo ?? 0n,
        );
      const rows = categories
        .map((c) => ({
          id: c.id,
          name: c.name,
          active: c.active,
          revision: c.revision,
          budgetKobo: budgetOf.get(c.id) ?? null,
          spentKobo: sum(c.id, 'recorded'),
          pendingKobo: sum(c.id, 'pending'),
        }))
        // A switched-off category still shows while it has figures this month.
        .filter(
          (c) =>
            c.active || c.budgetKobo !== null || c.spentKobo || c.pendingKobo,
        );
      return {
        month,
        categories: rows,
        budgetKobo: rows.reduce((t, c) => t + (c.budgetKobo ?? 0), 0),
        spentKobo: rows.reduce((t, c) => t + c.spentKobo, 0),
        canBudget: can('expenses.budget'),
      };
    });
  }

  async settings(who: AuthIdentity): Promise<ExpenseSettings> {
    return this.db.$transaction(async (tx) => {
      const { admin } = await this.access(tx, who);
      const s = await tx.expenseSettings.findUniqueOrThrow({
        where: { id: 1 },
      });
      const by = s.updatedById
        ? await tx.user.findUnique({
            where: { id: s.updatedById },
            select: { name: true },
          })
        : null;
      return {
        approvalOverKobo: kobo(s.approvalOverKobo),
        receiptOverKobo: kobo(s.receiptOverKobo),
        revision: s.revision,
        updatedAt: s.updatedAt.toISOString(),
        updatedBy: by?.name ?? null,
        canEdit: admin,
      };
    });
  }

  // ---------------------------------------------------------------- write ---

  async record(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseRecordSchema, input);
    let file: { bytes: Buffer; type: string; sha: string } | null = null;
    if (v.receipt) {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v.receipt.content))
        throw fieldError(
          'receipt',
          'This file can’t be read. Choose it again.',
          400,
        );
      const bytes = Buffer.from(v.receipt.content, 'base64');
      if (!bytes.length || bytes.length > EXPENSE_RECEIPT_MAX_BYTES)
        throw fieldError('receipt', 'Keep the receipt under 5 MB.', 400);
      const type = sniffExpenseReceipt(bytes);
      if (!type) throw fieldError('receipt', 'Attach a photo or a PDF.', 400);
      file = {
        bytes,
        type,
        sha: createHash('sha256').update(bytes).digest('hex'),
      };
    }
    const today = lagosToday();
    if (v.expenseDate > today)
      throw fieldError('expenseDate', 'The date can’t be in the future.', 400);
    if (v.expenseDate < `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`)
      throw fieldError(
        'expenseDate',
        'Choose a date within the last two years.',
        400,
      );
    // The audit row and request key keep the receipt's fingerprint, never
    // the file itself.
    const keyed = {
      ...v,
      receipt:
        v.receipt && file ? { name: v.receipt.name, sha: file.sha } : null,
    };
    return this.change(
      who,
      keyed,
      'expense',
      'recorded',
      async (tx) => {
        const [settings, category, location] = await Promise.all([
          tx.expenseSettings.findUniqueOrThrow({ where: { id: 1 } }),
          tx.expenseCategory.findUnique({ where: { id: v.categoryId } }),
          v.locationId
            ? tx.location.findUnique({
                where: { id: v.locationId },
                select: { archivedAt: true },
              })
            : null,
        ]);
        if (!category?.active)
          throw fieldError('categoryId', 'Choose a category.', 400);
        if (v.locationId && (!location || location.archivedAt))
          throw fieldError('locationId', 'Choose a location.', 400);
        const receiptOver = kobo(settings.receiptOverKobo);
        if (!file && expenseNeedsReceipt(v.amountKobo, receiptOver))
          throw fieldError(
            'receipt',
            `Attach the receipt. It’s needed for expenses over ${formatNaira(receiptOver)}.`,
            400,
          );
        const needs = expenseNeedsApproval(
          v.amountKobo,
          kobo(settings.approvalOverKobo),
        );
        const id = v.idempotencyKey;
        if (
          await tx.expense.findUnique({ where: { id }, select: { id: true } })
        )
          throw new ConflictException('Reload and try again.');
        await tx.expense.create({
          data: {
            id,
            amountKobo: BigInt(v.amountKobo),
            expenseDate: asDate(v.expenseDate),
            categoryId: v.categoryId,
            locationId: v.locationId,
            vendor: v.vendor,
            description: v.description,
            paidFrom: v.paidFrom,
            status: needs ? 'pending' : 'recorded',
            neededApproval: needs,
            recordedById: who.user.id,
          },
        });
        if (file && v.receipt)
          await tx.expenseReceipt.create({
            data: {
              expenseId: id,
              name: v.receipt.name,
              contentType: file.type,
              bytes: file.bytes.length,
              contentCiphertext: encryptPii(v.receipt.content, receiptPurpose),
            },
          });
        if (needs)
          await tx.staffActivityEvent.create({
            data: {
              sourceKey: `expense.review:${id}`,
              kind: 'expense.review',
              entityId: id,
            },
          });
        await this.signal(tx, id, `${id}:recorded`);
        return {
          result: {
            id,
            message: needs
              ? 'Sent for approval.'
              : `Expense of ${formatNaira(v.amountKobo)} recorded.`,
          },
          before: null,
          after: {
            amountKobo: v.amountKobo,
            status: needs ? 'pending' : 'recorded',
          },
        };
      },
      { permission: 'expenses.record', auditAction: 'expenses.recorded' },
    );
  }

  private async locked(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM expenses WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.expense.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Expense not found.');
    return r;
  }

  async decide(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseDecisionSchema, input);
    const action = v.approve ? 'approved' : 'rejected';
    return this.change(
      who,
      v,
      'expense',
      action,
      async (tx) => {
        const r = await this.locked(tx, v.id);
        if (r.status !== 'pending')
          throw blocked('This expense was already decided.');
        if (r.recordedById === who.user.id)
          throw new ForbiddenException(
            'You recorded this expense, so someone else must approve it.',
          );
        await tx.expense.update({
          where: { id: r.id },
          data: {
            status: v.approve ? 'recorded' : 'rejected',
            decidedById: who.user.id,
            decidedAt: new Date(),
            decisionNote: v.note || null,
            updatedAt: new Date(),
          },
        });
        await this.signal(tx, r.id, `${r.id}:${action}`);
        return {
          result: {
            id: r.id,
            message: v.approve
              ? `Approved. ${formatNaira(kobo(r.amountKobo))} is recorded.`
              : 'Expense rejected.',
          },
          before: { status: r.status },
          after: { status: v.approve ? 'recorded' : 'rejected' },
        };
      },
      { permission: 'expenses.approve', auditAction: `expenses.${action}` },
    );
  }

  async void(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseVoidSchema, input);
    return this.change(
      who,
      v,
      'expense',
      'voided',
      async (tx) => {
        const r = await this.locked(tx, v.id);
        if (r.status !== 'recorded' && r.status !== 'pending')
          throw blocked(
            r.status === 'voided'
              ? 'This expense was already voided.'
              : 'A rejected expense can’t be voided.',
          );
        await tx.expense.update({
          where: { id: r.id },
          data: {
            status: 'voided',
            voidedById: who.user.id,
            voidedAt: new Date(),
            voidReason: v.reason,
            updatedAt: new Date(),
          },
        });
        await this.signal(tx, r.id, `${r.id}:voided`);
        return {
          result: { id: r.id, message: 'Expense voided.' },
          before: { status: r.status },
          after: { status: 'voided' },
        };
      },
      { permission: 'expenses.approve', auditAction: 'expenses.voided' },
    );
  }

  async setBudgets(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseBudgetSetSchema, input);
    if (new Set(v.budgets.map((b) => b.categoryId)).size !== v.budgets.length)
      throw fieldError('budgets', 'Each category appears once.', 400);
    const month = monthRange(v.month).gte;
    return this.change(
      who,
      v,
      'expense-budget',
      'saved',
      async (tx) => {
        const ids = v.budgets.map((b) => b.categoryId);
        const found = await tx.expenseCategory.count({
          where: { id: { in: ids } },
        });
        if (found !== ids.length)
          throw blocked('A category was removed. Reload and try again.');
        const before = await tx.expenseBudget.findMany({
          where: { month, categoryId: { in: ids } },
        });
        for (const b of v.budgets)
          if (b.amountKobo === null)
            await tx.expenseBudget.deleteMany({
              where: { categoryId: b.categoryId, month },
            });
          else
            await tx.expenseBudget.upsert({
              where: { categoryId_month: { categoryId: b.categoryId, month } },
              update: {
                amountKobo: BigInt(b.amountKobo),
                updatedById: who.user.id,
                updatedAt: new Date(),
              },
              create: {
                categoryId: b.categoryId,
                month,
                amountKobo: BigInt(b.amountKobo),
                updatedById: who.user.id,
              },
            });
        await this.signal(tx, v.idempotencyKey, `budget:${v.idempotencyKey}`);
        return {
          result: { id: v.idempotencyKey, message: 'Budgets saved.' },
          before: before.map((b) => ({
            categoryId: b.categoryId,
            amountKobo: b.amountKobo.toString(),
          })),
          after: { month: v.month, budgets: v.budgets },
        };
      },
      { permission: 'expenses.budget', auditAction: 'expenses.budgets_saved' },
    );
  }

  async copyBudgets(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseBudgetCopySchema, input);
    const month = monthRange(v.month).gte;
    const from = monthRange(previousExpenseMonth(v.month)).gte;
    return this.change(
      who,
      v,
      'expense-budget',
      'copied',
      async (tx) => {
        const [previous, current] = await Promise.all([
          tx.expenseBudget.findMany({ where: { month: from } }),
          tx.expenseBudget.findMany({
            where: { month },
            select: { categoryId: true },
          }),
        ]);
        const taken = new Set(current.map((c) => c.categoryId));
        const copy = previous.filter((p) => !taken.has(p.categoryId));
        if (!previous.length)
          throw blocked('Last month has no budgets to copy.');
        if (copy.length)
          await tx.expenseBudget.createMany({
            data: copy.map((p) => ({
              categoryId: p.categoryId,
              month,
              amountKobo: p.amountKobo,
              updatedById: who.user.id,
            })),
          });
        await this.signal(tx, v.idempotencyKey, `budget:${v.idempotencyKey}`);
        return {
          result: {
            id: v.idempotencyKey,
            message: copy.length
              ? `Copied ${copy.length} ${copy.length === 1 ? 'budget' : 'budgets'} from last month.`
              : 'Every category already has a budget this month.',
          },
          before: null,
          after: { month: v.month, copied: copy.length },
        };
      },
      { permission: 'expenses.budget', auditAction: 'expenses.budgets_copied' },
    );
  }

  async saveCategory(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseCategorySaveSchema, input);
    return this.change(
      who,
      v,
      'expense-category',
      v.id ? 'updated' : 'created',
      async (tx) => {
        try {
          if (!v.id) {
            const count = await tx.expenseCategory.count();
            if (count >= EXPENSE_MAX_CATEGORIES)
              throw blocked(`Keep it to ${EXPENSE_MAX_CATEGORIES} categories.`);
            const max = await tx.expenseCategory.aggregate({
              _max: { sortOrder: true },
            });
            const created = await tx.expenseCategory.create({
              data: {
                name: v.name,
                active: v.active,
                sortOrder: (max._max.sortOrder ?? 0) + 1,
              },
            });
            return {
              result: { id: created.id, message: 'Category added.' },
              before: null,
              after: { name: v.name, active: v.active },
            };
          }
          await tx.$queryRaw`SELECT id FROM expense_categories WHERE id = ${v.id}::uuid FOR UPDATE`;
          const old = await tx.expenseCategory.findUnique({
            where: { id: v.id },
          });
          if (!old) throw new NotFoundException('Category not found.');
          if (v.revision !== old.revision)
            throw blocked(
              'Someone else changed this category. Reload and try again.',
            );
          await tx.expenseCategory.update({
            where: { id: v.id },
            data: {
              name: v.name,
              active: v.active,
              revision: old.revision + 1,
              updatedAt: new Date(),
            },
          });
          await this.signal(tx, v.id, `category:${v.idempotencyKey}`);
          return {
            result: { id: v.id, message: 'Category saved.' },
            before: { name: old.name, active: old.active },
            after: { name: v.name, active: v.active },
          };
        } catch (error) {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'P2002'
          )
            throw fieldError(
              'name',
              'A category with this name already exists.',
            );
          throw error;
        }
      },
      {
        permission: 'expenses.budget',
        auditAction: v.id
          ? 'expenses.category_updated'
          : 'expenses.category_created',
      },
    );
  }

  async saveSettings(who: AuthIdentity, input: unknown) {
    const v = parseInput(expenseSettingsSaveSchema, input);
    return this.change(
      who,
      v,
      'expense-settings',
      'saved',
      async (tx) => {
        const { admin } = await this.access(tx, who, 'expenses.budget');
        if (!admin)
          throw new ForbiddenException(
            'Only an admin can change the expense rules.',
          );
        await tx.$queryRaw`SELECT id FROM expense_settings WHERE id = 1 FOR UPDATE`;
        const old = await tx.expenseSettings.findUniqueOrThrow({
          where: { id: 1 },
        });
        if (old.revision !== v.revision)
          throw blocked(
            'Someone else changed these rules. Reload and try again.',
          );
        await tx.expenseSettings.update({
          where: { id: 1 },
          data: {
            approvalOverKobo: BigInt(v.approvalOverKobo),
            receiptOverKobo: BigInt(v.receiptOverKobo),
            revision: old.revision + 1,
            updatedAt: new Date(),
            updatedById: who.user.id,
          },
        });
        const id = '00000000-0000-4000-8000-000000000001';
        await this.signal(tx, id, `settings:${old.revision + 1}`);
        return {
          result: { id, message: 'Expense rules saved.' },
          before: {
            approvalOverKobo: old.approvalOverKobo.toString(),
            receiptOverKobo: old.receiptOverKobo.toString(),
          },
          after: {
            approvalOverKobo: v.approvalOverKobo,
            receiptOverKobo: v.receiptOverKobo,
            reason: v.reason,
          },
        };
      },
      { permission: 'expenses.budget', auditAction: 'expenses.rules_saved' },
    );
  }
}
