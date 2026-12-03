import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  financeApprovalsSchema,
  financeOverviewSchema,
  financePnlExportSchema,
  financeRange,
  ledgerPageSchema,
  lagosMonth,
  previousFinanceRange,
  shiftMonth,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LedgerService } from '../src/ledger/ledger-service';
import { OverviewMaintenance } from '../src/staff-admin/overview-maintenance';
import { topupKey } from '../src/reconciliation/collect';
import { encryptPii, hashPii } from '../src/security/pii';
import { seedFinanceFixtures } from './finance-fixtures';

// Finance overview (Finance part 3): every P&L line ties back to invoices,
// refunds, batch costs, expenses and the wallet ledger, and reading it never
// moves money.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
type Who = { token: string; device: string; userId: string };
let admin: Who, finance: Who, ledgerOnly: Who, support: Who;
const month = lagosMonth();
const previous = shiftMonth(month, -1);
const at = (m: string, day: string, time = '12:00:00') =>
  new Date(`${m}-${day}T${time}Z`);

beforeAll(async () => {
  const url = process.env.FINANCE_OVERVIEW_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated finance overview database required.');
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
  finance = await person('finance');
  support = await person('support');
  ledgerOnly = await person('finance', ['finance.read', 'dashboard.view']);
  await seedFinanceFixtures(ledger, {
    month,
    previous,
    adminId: admin.userId,
    financeId: finance.userId,
  });
}, 60_000);
afterAll(async () => {
  await ledger?.close();
  await app?.close();
});

async function person(role: string, permissions?: string[]): Promise<Who> {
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
      ...(permissions
        ? {
            staffMembership: {
              create: {
                role: {
                  create: {
                    name: 'Ledger only',
                    key: 'ledger-only-' + randomUUID().slice(0, 8),
                    permissions,
                  },
                },
              },
            },
          }
        : {}),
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
  return { token, device, userId: user.id };
}
async function overview(who: Who, from = month, to = month) {
  const response = await fetch(
    `${base}/admin/finance/overview?from=${from}&to=${to}`,
    {
      headers: {
        Authorization: `Bearer ${who.token}`,
        'X-Device-Id': who.device,
      },
    },
  );
  const json = (await response.json()) as unknown;
  return { status: response.status, json };
}
const read = async (who: Who, from?: string, to?: string) => {
  const r = await overview(who, from, to);
  expect(r.status).toBe(200);
  return financeOverviewSchema.parse(r.json);
};

async function get(who: Who, path: string) {
  const response = await fetch(`${base}/admin/finance/${path}`, {
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
    },
  });
  return { status: response.status, json: (await response.json()) as unknown };
}
/** A small CSV reader for the export: quoted cells, no line breaks inside. */
function parseCsv(text: string) {
  return text
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\n')
    .map((line) => {
      const cells: string[] = [];
      let cell = '';
      let quoted = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
          if (c === '"' && line[i + 1] === '"') {
            cell += '"';
            i++;
          } else if (c === '"') quoted = false;
          else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
          cells.push(cell);
          cell = '';
        } else cell += c;
      }
      cells.push(cell);
      return cells;
    });
}

describe('finance overview', () => {
  it('says it is preparing before the first refresh, without figures', async () => {
    const r = await read(finance);
    expect(r.status).toBe('preparing');
    expect(r.updatedAt).toBeNull();
    expect(r.current.netSales).toBe(0);
    // No export until the figures exist.
    expect(
      (await get(finance, `overview/pnl-export?from=${month}&to=${month}`))
        .status,
    ).toBe(409);
  });

  it('ties every P&L line to invoices, refunds, costs and expenses', async () => {
    const entries = await ledger.db.ledgerEntry.count();
    await new OverviewMaintenance(ledger).refresh(true);
    const r = await read(finance);
    expect(r.status).toBe('ready');
    expect(r.previousFrom).toBe(previous);
    expect(r.toDate).toBe(true);
    expect(r.current).toEqual({
      auctionHammer: 120_000,
      fixedPriceSales: 50_000,
      premium: 18_000,
      lotFees: 60_000,
      storageFees: 0,
      cancellationFees: 5_000,
      refunds: 71_000,
      netSales: 182_000,
      netRevenue: 48_000,
      // The returned item's cost is left out.
      stockCost: 60_000,
      grossProfit: 122_000,
      // Pending, rejected and voided expenses are left out.
      expenses: 25_000,
      operatingProfit: 97_000,
      lotsSold: 2,
      lotsWithoutCost: 1,
    });
    // The older refund has no item split: amount less fees is used.
    expect(r.previous).toMatchObject({
      auctionHammer: 40_000,
      refunds: 10_000,
      netSales: 66_000,
      netRevenue: 35_000,
      stockCost: 30_000,
      grossProfit: 36_000,
      expenses: 15_000,
      operatingProfit: 21_000,
    });
    // Net revenue matches the invoice tables directly.
    const [direct] = await ledger.db.$queryRaw<{ v: bigint }[]>`
      SELECT (sum(premium_kobo + lot_fee_kobo))::bigint AS v FROM invoices
      WHERE status IN ('paid','refunded') AND created_at >= ${at(month, '01', '00:00:00')}`;
    // Plus fee refunds, less the cancellation charge (not on an invoice).
    expect(BigInt(r.current.netRevenue + 35_000 - 5_000)).toBe(direct?.v);
    expect(r.chart).toHaveLength(12);
    expect(r.chart.at(-1)).toEqual({
      month,
      premium: 18_000,
      lotFees: 60_000,
      storageFees: 0,
      cancellationFees: 5_000,
    });
    // Reading and refreshing never moves money.
    expect(await ledger.db.ledgerEntry.count()).toBe(entries);
  });

  it('shows wallet flows and a float equal to the wallet balances', async () => {
    const r = await read(admin);
    expect(r.wallets).toEqual({
      available: 286_625,
      held: 15_000,
      topups: 500_000,
      paidItems: 148_375,
      withdrawn: 70_000,
      walletRefunds: 20_000,
    });
    const wallet = await ledger.db.wallet.findFirstOrThrow();
    const balance = await ledger.balances(wallet.id);
    expect(BigInt(r.wallets.available)).toBe(balance.availableKobo);
    expect(BigInt(r.wallets.held)).toBe(balance.heldKobo);
  });

  it('adds up budgets for staff who may read expenses, only', async () => {
    const r = await read(finance);
    expect(r.canRecordExpense).toBe(true);
    expect(r.budget?.budgetKobo).toBe(100_000);
    expect(r.budget?.spentKobo).toBe(25_000);
    expect(r.budget?.categories[0]).toMatchObject({
      name: 'Rent',
      budgetKobo: 100_000,
      spentKobo: 25_000,
    });
    const limited = await read(ledgerOnly);
    expect(limited.budget).toBeNull();
    expect(limited.canRecordExpense).toBe(false);
    expect(limited.current.netSales).toBe(182_000);
  });

  it('covers longer ranges against the equal-length range before', async () => {
    const r = await read(finance, previous, month);
    expect(r.previousFrom).toBe(shiftMonth(month, -3));
    expect(r.current.netSales).toBe(182_000 + 66_000);
    expect(r.current.expenses).toBe(40_000);
    expect(r.previous.netSales).toBe(0);
  });

  it('refuses staff without finance access and bad ranges', async () => {
    expect((await overview(support)).status).toBe(403);
    expect((await overview(finance, month, previous)).status).toBe(400);
    expect((await overview(finance, '2020-01', '2026-12')).status).toBe(400);
    expect((await overview(finance, '2026-13', '2026-13')).status).toBe(400);
  });
});

describe('finance periods', () => {
  it('works out Lagos months, quarters and the period before', () => {
    // 31 Dec 23:30 UTC is already 1 January in Lagos.
    const newYear = new Date('2026-12-31T23:30:00Z');
    expect(financeRange('this-month', newYear)).toEqual({
      from: '2027-01',
      to: '2027-01',
    });
    expect(financeRange('last-month', newYear)).toEqual({
      from: '2026-12',
      to: '2026-12',
    });
    const may = new Date('2026-05-15T12:00:00Z');
    expect(financeRange('this-quarter', may)).toEqual({
      from: '2026-04',
      to: '2026-05',
    });
    expect(financeRange('this-year', may)).toEqual({
      from: '2026-01',
      to: '2026-05',
    });
    expect(previousFinanceRange('2026-01', '2026-03')).toEqual({
      from: '2025-10',
      to: '2025-12',
    });
  });
});

async function approvals(who: Who) {
  const response = await fetch(`${base}/admin/finance/approvals`, {
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
    },
  });
  return { status: response.status, json: (await response.json()) as unknown };
}
const queue = async (who: Who) => {
  const r = await approvals(who);
  expect(r.status).toBe(200);
  return financeApprovalsSchema.parse(r.json);
};

describe('waiting for approval', () => {
  it('lists the three queues oldest first, and never lets the requester decide', async () => {
    const forAdmin = await queue(admin);
    expect(forAdmin.items.map((i) => i.kind)).toEqual([
      'refund',
      'payout',
      'expense',
    ]);
    expect(forAdmin.total).toBe(3);
    expect(forAdmin.items.every((i) => i.canDecide && !i.mine)).toBe(true);
    const refund = forAdmin.items[0];
    expect(refund?.amountKobo).toBe(5_000);
    expect(refund?.detail).toBe('Not as described');

    // The finance user asked for the refund and recorded the expense.
    const forFinance = await queue(finance);
    const byKind = Object.fromEntries(forFinance.items.map((i) => [i.kind, i]));
    expect(byKind.refund).toMatchObject({ mine: true, canDecide: false });
    expect(byKind.refund?.waiting).toMatch(/someone else must approve/);
    expect(byKind.expense).toMatchObject({ mine: true, canDecide: false });
    expect(byKind.payout).toMatchObject({
      mine: false,
      canDecide: true,
      amountKobo: 15_000,
    });
  });

  it('leaves out queues the viewer cannot read', async () => {
    const r = await queue(ledgerOnly);
    expect(r).toEqual({ items: [], total: 0 });
    expect((await approvals(support)).status).toBe(403);
  });

  it('shows six and counts the rest', async () => {
    const category = await ledger.db.expenseCategory.findFirstOrThrow();
    for (let i = 0; i < 6; i++)
      await ledger.db.expense.create({
        data: {
          id: randomUUID(),
          amountKobo: 1_000n,
          expenseDate: new Date(),
          categoryId: category.id,
          vendor: 'Synthetic vendor',
          description: 'Waiting ' + i,
          paidFrom: 'cash',
          status: 'pending',
          neededApproval: true,
          recordedById: admin.userId,
        },
      });
    const r = await queue(finance);
    expect(r.total).toBe(9);
    expect(r.items).toHaveLength(6);
    // The oldest three still lead.
    expect(r.items.slice(0, 3).map((i) => i.kind)).toEqual([
      'refund',
      'payout',
      'expense',
    ]);
  });
});

describe('P&L export', () => {
  async function exportCsv(who: Who, from: string, to: string) {
    const r = await get(who, `overview/pnl-export?from=${from}&to=${to}`);
    expect(r.status).toBe(200);
    const file = financePnlExportSchema.parse(r.json);
    const rows = parseCsv(file.csv);
    const head = rows.findIndex((row) => row[0] === 'Line');
    const line = (label: string) => rows.find((row) => row[0] === label) ?? [];
    return { file, rows, header: rows[head] ?? [], line };
  }

  it('has the same lines as the overview card, a column per month and the period before', async () => {
    const card = await read(finance, previous, month);
    const { file, header, line } = await exportCsv(finance, previous, month);
    expect(file.filename).toBe(`pnl-${previous}-to-${month}.csv`);
    expect(file.csv.charCodeAt(0)).toBe(0xfeff);
    expect(header).toEqual([
      'Line',
      previous,
      month,
      `Total ${previous} to ${month} (NGN)`,
      `Previous ${shiftMonth(month, -3)} to ${shiftMonth(month, -2)} (NGN)`,
      'Change',
      '% of net sales',
    ]);
    const naira = (kobo: number) => (kobo / 100).toFixed(2);
    // Every total equals the overview card's figure for the same range.
    for (const [label, key] of [
      ['Net sales', 'netSales'],
      ['Refunds', 'refunds'],
      ['Cost of stock sold', 'stockCost'],
      ['Gross profit', 'grossProfit'],
      ['Operating expenses', 'expenses'],
      ['Operating profit', 'operatingProfit'],
    ] as const)
      expect(line(label)[3]).toBe(naira(card.current[key]));
    expect(line('Net sales').slice(1, 7)).toEqual([
      '660.00',
      '1820.00',
      '2480.00',
      '0.00',
      '',
      '100%',
    ]);
    expect(line('Operating profit')[6]).toBe('47.6%');
    // One month against the month before: the change is filled in.
    const single = await exportCsv(finance, month, month);
    expect(single.line('Net sales').slice(1)).toEqual([
      '1820.00',
      '1820.00',
      '660.00',
      '175.8%',
      '100%',
    ]);
    expect(
      single.rows.some((row) => row[0]?.includes('no recorded batch cost')),
    ).toBe(true);
  });

  it('logs every export, refuses staff without finance access and never runs a formula', async () => {
    const before = await ledger.db.auditLog.count({
      where: { action: 'finance.pnl_exported' },
    });
    await ledger.db.$executeRaw`
      INSERT INTO company_details (id, details) VALUES (1, ${JSON.stringify({ name: '=HYPERLINK("x")' })}::jsonb)
      ON CONFLICT (id) DO UPDATE SET details = EXCLUDED.details`;
    const { file } = await exportCsv(admin, month, month);
    expect(file.csv).toContain(`"'=HYPERLINK(""x""): profit and loss"`);
    expect(
      await ledger.db.auditLog.count({
        where: { action: 'finance.pnl_exported', actorId: admin.userId },
      }),
    ).toBe(1);
    expect(
      await ledger.db.auditLog.count({
        where: { action: 'finance.pnl_exported' },
      }),
    ).toBe(before + 1);
    expect(
      (await get(support, `overview/pnl-export?from=${month}&to=${month}`))
        .status,
    ).toBe(403);
    expect(
      (await get(finance, `overview/pnl-export?from=${month}&to=${previous}`))
        .status,
    ).toBe(400);
  });
});

describe('ledger explorer', () => {
  const list = async (who: Who, query = '') => {
    const r = await get(who, `ledger${query ? '?' + query : ''}`);
    expect(r.status).toBe(200);
    return ledgerPageSchema.parse(r.json);
  };
  let walletId = '';
  const paystackRef = 'T' + randomInt(100_000_000, 999_999_999);
  const withdrawalRef = 'wd_' + randomBytes(16).toString('hex');
  beforeAll(async () => {
    const email = `${randomUUID()}@example.test`;
    const user = await ledger.db.user.create({
      data: {
        name: 'Adaeze Okafor',
        buyerNumber: 987_654,
        emailHash: hashPii(email, 'email'),
        emailCiphertext: encryptPii(email, 'email'),
        emailVerifiedAt: new Date(),
      },
    });
    walletId = (await ledger.openWallet(user.id)).id;
    await ledger.topup({
      walletId,
      amountKobo: 250_000n,
      idempotencyKey: topupKey(paystackRef),
      reference: topupKey(paystackRef),
    });
    // A withdrawal's hold, found by its Paystack transfer reference. The
    // withdrawal contract can't change, so this one is its own (cancelled).
    const w = await ledger.db.withdrawal.findFirstOrThrow();
    const id = randomUUID();
    const holdId = randomUUID();
    await ledger.hold({
      walletId: w.walletId,
      holdId,
      amountKobo: 40_000n,
      idempotencyKey: `withdraw:hold:${id}`,
      reference: `withdraw:hold:${id}`,
    });
    await ledger.db.withdrawal.create({
      data: {
        ...w,
        id,
        holdId,
        requestKey: randomUUID(),
        reference: withdrawalRef,
        status: 'cancelled',
      },
    });
  });

  it('lists every transaction newest first with its double-entry lines and the float', async () => {
    const all = await list(finance);
    const total = await ledger.db.ledgerTransaction.count();
    expect(all.items.length).toBe(Math.min(total, 50));
    const times = all.items.map((i) => i.at);
    expect([...times].sort().reverse()).toEqual(times);
    const hold = all.items[0];
    expect(hold).toMatchObject({
      label: 'Withdrawal set aside',
      operation: 'hold',
      amountKobo: 40_000,
      availableDeltaKobo: -40_000,
      heldDeltaKobo: 40_000,
      buyer: { name: 'Synthetic finance buyer' },
    });
    expect(hold?.lines.map((l) => [l.account, l.side, l.amountKobo])).toEqual(
      expect.arrayContaining([
        ['Buyer’s available balance', 'debit', 40_000],
        ['Buyer’s held money', 'credit', 40_000],
      ]),
    );
    // Debits equal credits on every row.
    for (const row of all.items) {
      const sum = (side: string) =>
        row.lines
          .filter((l) => l.side === side)
          .reduce((a, l) => a + l.amountKobo, 0);
      expect(sum('debit')).toBe(sum('credit'));
    }
    expect(all.float.updatedAt).not.toBeNull();
    expect(all.canOpenBuyers).toBe(false);
    expect((await list(admin)).canOpenBuyers).toBe(true);
  });

  it('filters by type, buyer, reference and Lagos dates', async () => {
    const topups = await list(finance, 'operation=topup');
    expect(topups.items.length).toBeGreaterThan(0);
    expect(topups.items.every((i) => i.operation === 'topup')).toBe(true);
    const buyer = await list(finance, 'buyer=b987654');
    expect(buyer.matched.buyer).toBe('Adaeze Okafor (B-987654)');
    expect(buyer.items.map((i) => i.label)).toEqual(['Wallet top-up']);
    expect(buyer.items[0]?.buyer).toEqual({
      id: expect.any(String),
      name: 'Adaeze Okafor',
      number: 'B-987654',
    });
    expect((await list(finance, `buyer=${walletId}`)).items).toHaveLength(1);
    const unknown = await list(finance, 'buyer=B-111111');
    expect(unknown).toMatchObject({ items: [], matched: { buyer: null } });
    // The raw Paystack reference finds its hashed ledger key.
    const paid = await list(finance, `reference=${paystackRef}`);
    expect(paid.items.map((i) => i.reference)).toEqual([topupKey(paystackRef)]);
    expect(
      (await list(finance, `reference=${withdrawalRef}`)).items.map(
        (i) => i.label,
      ),
    ).toEqual(['Withdrawal set aside']);
    expect(
      (await list(finance, `reference=${topupKey(paystackRef)}`)).items,
    ).toHaveLength(1);
    const today = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
    expect(
      (await list(finance, `buyer=B-987654&from=${today}&to=${today}`)).items,
    ).toHaveLength(1);
    expect(
      (await list(finance, 'buyer=B-987654&from=2020-01-01&to=2020-01-31'))
        .items,
    ).toHaveLength(0);
  });

  it('pages without gaps or repeats, 50 at most', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(
        finance,
        `limit=3${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(await ledger.db.ledgerTransaction.count());
    expect((await get(finance, 'ledger?limit=51')).status).toBe(400);
  });

  it('refuses bad input and staff without finance access, and has no way to change anything', async () => {
    expect((await get(finance, 'ledger?colour=red')).status).toBe(400);
    expect((await get(finance, 'ledger?cursor=nonsense')).status).toBe(400);
    expect(
      (await get(finance, 'ledger?from=2026-02-01&to=2026-01-01')).status,
    ).toBe(400);
    expect(
      (await get(finance, 'ledger?from=2024-01-01&to=2026-01-01')).status,
    ).toBe(400);
    expect((await get(support, 'ledger')).status).toBe(403);
    const entries = await ledger.db.ledgerEntry.count();
    const write = await fetch(`${base}/admin/finance/ledger`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${admin.token}`,
        'X-Device-Id': admin.device,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(write.ok).toBe(false);
    expect(await ledger.db.ledgerEntry.count()).toBe(entries);
  });
});
