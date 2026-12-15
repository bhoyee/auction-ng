import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  expenseBudgetSummarySchema,
  expenseDetailSchema,
  expenseOptionsSchema,
  expensePageSchema,
  expenseResultSchema,
  expenseSettingsSchema,
  lagosToday,
  previousExpenseMonth,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { StaffActivityService } from '../src/staff-admin/staff-activity-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Expenses (Finance part 2): who can do what, approval by someone else only,
// exact retries, budgets, rules, receipts, and no wallet ledger effects.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
let admin: Who, admin2: Who, finance: Who, manager: Who, support: Who;
let utilities = '';
let rent = '';
const month = lagosToday().slice(0, 7);
const today = lagosToday();
// A tiny valid PDF header is enough for the type check.
const pdf = Buffer.from('%PDF-1.4\n% receipt\n').toString('base64');

beforeAll(async () => {
  const url = process.env.EXPENSES_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated expenses database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  admin = await person('admin');
  admin2 = await person('admin');
  finance = await person('finance');
  manager = await person('manager');
  support = await person('support');
  const categories = await ledger.db.expenseCategory.findMany();
  utilities =
    categories.find((c) => c.name === 'Utilities and diesel')?.id ?? '';
  rent = categories.find((c) => c.name === 'Rent')?.id ?? '';
});
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

async function person(role: string): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const phone = `+234803${randomInt(1000000, 9999999)}`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: `Test ${role} ${randomUUID().slice(0, 4)}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      phoneHash: hashPii(phone, 'phone'),
      phoneCiphertext: encryptPii(phone, 'phone'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
    },
  });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
      staffAuthenticated: true,
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + 3600000),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  await confirmStaffFixture(ledger.db, user.id);
  return { token, device, userId: user.id };
}
async function call(who: Who, path: string, body?: unknown) {
  const response = await fetch(`${base}/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Receipts aren't JSON.
  }
  return { status: response.status, json, text };
}
async function ok<T>(
  shape: { parse(value: unknown): T },
  who: Who,
  path: string,
  body?: unknown,
) {
  const r = await call(who, path, body);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return shape.parse(r.json);
}
const expense = (over: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  amountKobo: 800_000,
  expenseDate: today,
  categoryId: utilities,
  locationId: null,
  vendor: 'Ikeja Electric',
  description: 'Prepaid meter top-up for the Ikeja hub',
  paidFrom: 'bank_transfer',
  receipt: null,
  ...over,
});
const record = (who: Who, over: Record<string, unknown> = {}) =>
  ok(expenseResultSchema, who, 'admin/expenses', expense(over));
const detail = (who: Who, id: string) =>
  ok(expenseDetailSchema, who, `admin/expenses/${id}`);

describe('expenses', () => {
  it('lets only staff with expenses permissions in', async () => {
    expect((await call(support, 'admin/expenses')).status).toBe(403);
    await ok(expensePageSchema, manager, 'admin/expenses');
    // Read-only managers can't record.
    expect((await call(manager, 'admin/expenses', expense())).status).toBe(403);
    expect((await call(manager, 'admin/expenses/options')).status).toBe(403);
    const options = await ok(
      expenseOptionsSchema,
      finance,
      'admin/expenses/options',
    );
    expect(options.categories.map((c) => c.name)).toContain('Rent');
    expect(options.approvalOverKobo).toBe(5_000_000);
    expect(options.receiptOverKobo).toBe(1_000_000);
    expect(options.approverCount).toBeGreaterThanOrEqual(2);
  });

  it('records small expenses straight away and never touches the wallet ledger', async () => {
    const entries = await ledger.db.ledgerEntry.count();
    const r = await record(finance);
    const d = await detail(finance, r.id);
    expect(d.status).toBe('recorded');
    expect(d.neededApproval).toBe(false);
    expect(d.amountKobo).toBe(800_000);
    expect(await ledger.db.ledgerEntry.count()).toBe(entries);
    const audit = await ledger.db.auditLog.count({
      where: { action: 'expenses.recorded', entityId: r.id },
    });
    expect(audit).toBe(1);
    // An exact retry returns the same result and records nothing new.
    const body = expense();
    const first = await ok(
      expenseResultSchema,
      finance,
      'admin/expenses',
      body,
    );
    const again = await ok(
      expenseResultSchema,
      finance,
      'admin/expenses',
      body,
    );
    expect(again).toEqual(first);
    expect(await ledger.db.expense.count({ where: { id: first.id } })).toBe(1);
  });

  it('needs a receipt over ₦10,000 and refuses future dates', async () => {
    const r = await call(
      finance,
      'admin/expenses',
      expense({ amountKobo: 2_000_000 }),
    );
    expect(r.status).toBe(400);
    expect(r.json.field).toBe('receipt');
    const bad = await call(
      finance,
      'admin/expenses',
      expense({
        receipt: {
          name: 'a.txt',
          content: Buffer.from('hello').toString('base64'),
        },
      }),
    );
    expect(bad.status).toBe(400);
    const next = new Date(Date.parse(today) + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const future = await call(
      finance,
      'admin/expenses',
      expense({ expenseDate: next }),
    );
    expect(future.status).toBe(400);
    expect(future.json.field).toBe('expenseDate');
  });

  it('sends large expenses for approval by someone else, once', async () => {
    const r = await record(finance, {
      amountKobo: 6_000_000,
      receipt: { name: 'diesel.pdf', content: pdf },
    });
    let d = await detail(finance, r.id);
    expect(d.status).toBe('pending');
    expect(d.receipt?.contentType).toBe('application/pdf');
    expect(
      await ledger.db.staffActivityEvent.count({
        where: { kind: 'expense.review', entityId: r.id },
      }),
    ).toBe(1);
    // The receipt downloads as it was sent.
    const file = await call(finance, `admin/expenses/${r.id}/receipt`);
    expect(file.status).toBe(200);
    expect(file.text).toBe(Buffer.from(pdf, 'base64').toString());
    // Finance can record but not approve.
    const decision = { id: r.id, approve: true, note: '' };
    expect(
      (
        await call(finance, 'admin/expenses/decide', {
          ...decision,
          idempotencyKey: randomUUID(),
        })
      ).status,
    ).toBe(403);
    const key = randomUUID();
    const approved = await ok(
      expenseResultSchema,
      admin,
      'admin/expenses/decide',
      {
        ...decision,
        idempotencyKey: key,
      },
    );
    const replay = await ok(
      expenseResultSchema,
      admin,
      'admin/expenses/decide',
      {
        ...decision,
        idempotencyKey: key,
      },
    );
    expect(replay).toEqual(approved);
    const twice = await call(admin2, 'admin/expenses/decide', {
      ...decision,
      idempotencyKey: randomUUID(),
    });
    expect(twice.status).toBe(409);
    d = await detail(admin, r.id);
    expect(d.status).toBe('recorded');
    expect(d.decidedBy).toMatch(/^Test admin/);
  });

  it('never lets anyone approve their own expense', async () => {
    const r = await record(admin, {
      amountKobo: 7_000_000,
      receipt: { name: 'rent.pdf', content: pdf },
      categoryId: rent,
    });
    const d = await detail(admin, r.id);
    expect(d.canDecide).toBe(false);
    expect(d.waiting).toBe(
      'You recorded this expense, so someone else must approve it.',
    );
    const own = await call(admin, 'admin/expenses/decide', {
      idempotencyKey: randomUUID(),
      id: r.id,
      approve: true,
      note: '',
    });
    expect(own.status).toBe(403);
    // The database refuses it too.
    await expect(
      ledger.db.expense.update({
        where: { id: r.id },
        data: {
          status: 'recorded',
          decidedById: admin.userId,
          decidedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
    expect((await detail(admin2, r.id)).canDecide).toBe(true);
  });

  it('gives one decision when two approvers act at once', async () => {
    const r = await record(finance, {
      amountKobo: 5_500_000,
      receipt: { name: 'fuel.pdf', content: pdf },
    });
    const results = await Promise.all(
      [admin, admin2].map((who, i) =>
        call(who, 'admin/expenses/decide', {
          idempotencyKey: randomUUID(),
          id: r.id,
          approve: i === 0,
          note: i === 0 ? '' : 'Duplicate of an earlier payment',
        }),
      ),
    );
    expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
    const row = await ledger.db.expense.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(['recorded', 'rejected']).toContain(row.status);
    expect(row.decidedById).not.toBeNull();
  });

  it('needs a reason to reject or void, and voids once', async () => {
    const r = await record(finance, {
      amountKobo: 5_100_000,
      receipt: { name: 'x.pdf', content: pdf },
    });
    const noReason = await call(admin, 'admin/expenses/decide', {
      idempotencyKey: randomUUID(),
      id: r.id,
      approve: false,
      note: '',
    });
    expect(noReason.status).toBe(400);
    await ok(expenseResultSchema, admin, 'admin/expenses/decide', {
      idempotencyKey: randomUUID(),
      id: r.id,
      approve: false,
      note: 'Paid from the wrong account',
    });
    expect((await detail(admin, r.id)).status).toBe('rejected');
    const small = await record(finance);
    expect(
      (
        await call(finance, 'admin/expenses/void', {
          idempotencyKey: randomUUID(),
          id: small.id,
          reason: 'Entered twice',
        })
      ).status,
    ).toBe(403);
    await ok(expenseResultSchema, admin, 'admin/expenses/void', {
      idempotencyKey: randomUUID(),
      id: small.id,
      reason: 'Entered twice',
    });
    const again = await call(admin, 'admin/expenses/void', {
      idempotencyKey: randomUUID(),
      id: small.id,
      reason: 'Entered twice',
    });
    expect(again.status).toBe(409);
    await expect(
      ledger.db.expense.delete({ where: { id: small.id } }),
    ).rejects.toThrow();
  });

  it('sums spent against budget from recorded expenses only and copies budgets', async () => {
    expect(
      (
        await call(finance, 'admin/expenses/budgets', {
          idempotencyKey: randomUUID(),
          month,
          budgets: [{ categoryId: utilities, amountKobo: 50_000_000 }],
        })
      ).status,
    ).toBe(403);
    await ok(expenseResultSchema, admin, 'admin/expenses/budgets', {
      idempotencyKey: randomUUID(),
      month,
      budgets: [
        { categoryId: utilities, amountKobo: 50_000_000 },
        { categoryId: rent, amountKobo: 30_000_000 },
      ],
    });
    const summary = await ok(
      expenseBudgetSummarySchema,
      manager,
      `admin/expenses/budgets?month=${month}`,
    );
    const rows = await ledger.db.expense.groupBy({
      by: ['status'],
      where: {
        categoryId: utilities,
        expenseDate: { gte: new Date(`${month}-01T00:00:00Z`) },
      },
      _sum: { amountKobo: true },
    });
    const of = (s: string) =>
      Number(rows.find((r) => r.status === s)?._sum.amountKobo ?? 0n);
    const u = summary.categories.find((c) => c.id === utilities);
    expect(u?.budgetKobo).toBe(50_000_000);
    expect(u?.spentKobo).toBe(of('recorded'));
    expect(u?.pendingKobo).toBe(of('pending'));
    expect(summary.canBudget).toBe(false);
    // Copy into the next month.
    const [y, m] = month.split('-').map(Number) as [number, number];
    const next =
      m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    expect(previousExpenseMonth(next)).toBe(month);
    const copied = await ok(
      expenseResultSchema,
      admin,
      'admin/expenses/budgets/copy',
      {
        idempotencyKey: randomUUID(),
        month: next,
      },
    );
    expect(copied.message).toBe('Copied 2 budgets from last month.');
    const after = await ok(
      expenseBudgetSummarySchema,
      admin,
      `admin/expenses/budgets?month=${next}`,
    );
    expect(after.budgetKobo).toBe(80_000_000);
    // Clearing a budget removes it for that month only.
    await ok(expenseResultSchema, admin, 'admin/expenses/budgets', {
      idempotencyKey: randomUUID(),
      month: next,
      budgets: [{ categoryId: rent, amountKobo: null }],
    });
    const cleared = await ok(
      expenseBudgetSummarySchema,
      admin,
      `admin/expenses/budgets?month=${next}`,
    );
    expect(
      cleared.categories.find((c) => c.id === rent)?.budgetKobo,
    ).toBeNull();
  });

  it('adds and renames categories without duplicates', async () => {
    const created = await ok(
      expenseResultSchema,
      admin,
      'admin/expenses/categories',
      {
        idempotencyKey: randomUUID(),
        name: 'Security',
        active: true,
      },
    );
    const dup = await call(admin, 'admin/expenses/categories', {
      idempotencyKey: randomUUID(),
      name: 'security',
      active: true,
    });
    expect(dup.status).toBe(409);
    await ok(expenseResultSchema, admin, 'admin/expenses/categories', {
      idempotencyKey: randomUUID(),
      id: created.id,
      revision: 1,
      name: 'Security guards',
      active: false,
    });
    const stale = await call(admin, 'admin/expenses/categories', {
      idempotencyKey: randomUUID(),
      id: created.id,
      revision: 1,
      name: 'Security',
      active: true,
    });
    expect(stale.status).toBe(409);
    const options = await ok(
      expenseOptionsSchema,
      admin,
      'admin/expenses/options',
    );
    expect(options.categories.map((c) => c.id)).not.toContain(created.id);
  });

  it('lets only admins change the thresholds, and uses them at once', async () => {
    const s = await ok(
      expenseSettingsSchema,
      finance,
      'admin/expenses/settings',
    );
    expect(s.canEdit).toBe(false);
    const save = {
      approvalOverKobo: 10_000_000,
      receiptOverKobo: 1_000_000,
      revision: s.revision,
      reason: 'Owner raised the approval limit',
    };
    expect(
      (
        await call(finance, 'admin/expenses/settings', {
          ...save,
          idempotencyKey: randomUUID(),
        })
      ).status,
    ).toBe(403);
    await ok(expenseResultSchema, admin, 'admin/expenses/settings', {
      ...save,
      idempotencyKey: randomUUID(),
    });
    const stale = await call(admin, 'admin/expenses/settings', {
      ...save,
      idempotencyKey: randomUUID(),
    });
    expect(stale.status).toBe(409);
    const r = await record(finance, {
      amountKobo: 6_000_000,
      receipt: { name: 'gen.pdf', content: pdf },
    });
    expect((await detail(finance, r.id)).status).toBe('recorded');
  });

  it('pages newest first with filters and a pending count', async () => {
    const first = await ok(
      expensePageSchema,
      admin,
      `admin/expenses?limit=2&month=${month}`,
    );
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await ok(
      expensePageSchema,
      admin,
      `admin/expenses?limit=2&month=${month}&cursor=${first.nextCursor}`,
    );
    expect(second.items.map((i) => i.id)).not.toContain(first.items[0]?.id);
    const pending = await ok(
      expensePageSchema,
      admin,
      'admin/expenses?status=pending',
    );
    expect(pending.items.every((i) => i.status === 'pending')).toBe(true);
    expect(pending.pendingCount).toBe(pending.items.length);
    const search = await ok(
      expensePageSchema,
      admin,
      'admin/expenses?search=ikeja%20electric',
    );
    expect(search.items.length).toBeGreaterThan(0);
    expect((await call(admin, 'admin/expenses?cursor=nope')).status).toBe(400);
  });

  it('tells approvers, and only approvers, when an expense waits', async () => {
    const r = await record(finance, {
      amountKobo: 20_000_000,
      receipt: { name: 'van.pdf', content: pdf },
      vendor: 'Abule Egba Motors',
    });
    const event = await ledger.db.staffActivityEvent.findFirstOrThrow({
      where: { kind: 'expense.review', entityId: r.id },
    });
    const activity = new StaffActivityService(ledger);
    await activity.flush();
    await activity.flush();
    const notices = await ledger.db.notification.findMany({
      where: { reference: { startsWith: 'staff:' + event.id + ':' } },
    });
    const to = notices.map((n) => n.userId);
    expect(to).toContain(admin.userId);
    expect(to).toContain(admin2.userId);
    expect(to).not.toContain(finance.userId);
    expect(to).not.toContain(manager.userId);
  });

  it('keeps approval and history honest in the database too', async () => {
    const base = {
      amountKobo: 100_000n,
      expenseDate: new Date(today + 'T00:00:00Z'),
      categoryId: utilities,
      vendor: 'Direct SQL',
      description: 'Should never be allowed',
      paidFrom: 'cash',
      recordedById: finance.userId,
    };
    // Waiting without needing approval would skip the approver.
    await expect(
      ledger.db.expense.create({
        data: {
          ...base,
          id: randomUUID(),
          status: 'pending',
          neededApproval: false,
        },
      }),
    ).rejects.toThrow();
    // A new row can't arrive already approved.
    await expect(
      ledger.db.expense.create({
        data: {
          ...base,
          id: randomUUID(),
          status: 'recorded',
          neededApproval: true,
          decidedById: admin.userId,
          decidedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
    const r = await record(finance, {
      amountKobo: 1_500_000,
      receipt: { name: 'kept.pdf', content: pdf },
    });
    await expect(
      ledger.db.expenseReceipt.delete({ where: { expenseId: r.id } }),
    ).rejects.toThrow();
    await expect(
      ledger.db.expenseReceipt.update({
        where: { expenseId: r.id },
        data: { name: 'swapped.pdf' },
      }),
    ).rejects.toThrow();
    await expect(
      ledger.db.$executeRawUnsafe('TRUNCATE expense_receipts, expenses'),
    ).rejects.toThrow();
    expect(await ledger.db.expense.count({ where: { id: r.id } })).toBe(1);
  });
});
