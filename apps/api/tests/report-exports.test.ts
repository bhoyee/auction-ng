import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {
  datasetCatalogueSchema,
  datasetPreviewSchema,
  exportJobListSchema,
  exportJobSchema,
  exportLinkSchema,
  reportResponseSchema,
  type ReportResponse,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { LocalImageStore } from '../src/catalogue/local-image-store';
import { LedgerService } from '../src/ledger/ledger-service';
import { ReportExportService } from '../src/reports/exports/export-service';
import { csvLine } from '../src/reports/exports/custom-export';
import {
  reportCsv,
  reportPdf,
  reportXlsx,
} from '../src/reports/exports/render-report';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Insights › Reports part 3 (2026-12-11): report files and custom exports run
// in the background, keep to the requester's permissions, and download only
// through short signed links.

const meta = {
  company: 'GiddyDeal',
  generatedBy: 'Ada Okafor',
  generatedAt: new Date('2026-12-11T13:05:00Z'),
};
function sample(rows = 3): ReportResponse {
  return reportResponseSchema.parse({
    report: 'sales',
    status: 'ready',
    updatedAt: '2026-12-11T12:00:00.000Z',
    range: {
      from: '2025-12-01',
      to: '2026-11-30',
      previousFrom: '2024-12-01',
      previousTo: '2025-11-30',
      group: 'month',
      groups: ['month'],
    },
    description: 'Dec 2025 – Nov 2026 · by month · all locations',
    filters: { locations: [], categories: [] },
    kpis: [
      {
        metric: 'gmv',
        label: 'GMV (hammer total)',
        definition: 'Hammer prices of lots that sold.',
        format: 'money',
        good: 'up',
        value: 78_350_000_000,
        previous: 41_460_000_000,
        note: null,
      },
      {
        metric: 'recoveryRate',
        label: 'Recovery rate',
        definition: 'Hammer ÷ retail.',
        format: 'percent',
        good: 'up',
        value: 41.8,
        previous: 39.5,
        note: null,
      },
    ],
    chart: {
      title: 'GMV by month',
      subtitle: '₦ · solid = this year',
      kind: 'bars',
      format: 'money',
      series: [{ key: 'gmv', label: 'GMV' }],
      points: [
        {
          bucket: '2025-12-01',
          label: 'Dec',
          values: { gmv: 3_600_000_000 },
          previous: { gmv: 1_800_000_000 },
        },
        {
          bucket: '2026-01-01',
          label: 'Jan',
          values: { gmv: 4_000_000_000 },
          previous: { gmv: 2_000_000_000 },
        },
      ],
    },
    tables: [
      {
        id: 'categories',
        title: 'By category',
        subtitle: 'Click a row',
        columns: [
          { key: 'name', label: 'Category', format: 'text' },
          { key: 'gmv', label: 'GMV', format: 'money' },
          { key: 'sold', label: 'Lots sold', format: 'count' },
          { key: 'share', label: 'Share of GMV', format: 'percent' },
        ],
        rows: Array.from({ length: rows }, (_, i) => ({
          id: 'c' + i,
          cells: {
            name: i === 0 ? '=HYPERLINK("x")' : 'Category ' + i,
            gmv: 1_000_050 * (i + 1),
            sold: 10 + i,
            share: 12.5,
          },
        })),
        totals: {
          name: 'All categories',
          gmv: Array.from(
            { length: rows },
            (_, i) => 1_000_050 * (i + 1),
          ).reduce((a, b) => a + b, 0),
          sold: Array.from({ length: rows }, (_, i) => 10 + i).reduce(
            (a, b) => a + b,
            0,
          ),
          share: 100,
        },
        drill: 'category',
        note: null,
      },
      {
        id: 'locations',
        title: 'By location',
        subtitle: '',
        columns: [
          { key: 'name', label: 'Location', format: 'text' },
          { key: 'gmv', label: 'GMV', format: 'money' },
        ],
        rows: [{ id: 'l1', cells: { name: 'Ikeja hub', gmv: 48_580_000_000 } }],
        totals: null,
        drill: 'location',
        note: null,
      },
    ],
    heatmap: {
      title: 'When lots get the most bids',
      subtitle: 'Average bids per lot',
      cells: Array.from({ length: 7 }, () =>
        Array.from({ length: 8 }, (_, i) => (i === 0 ? null : 3.5)),
      ),
      takeaway: 'Weekend evenings get the most bids.',
    },
  });
}

describe('report files', () => {
  it('Excel has a summary, the chart data and one sheet per table with the right totals', async () => {
    const r = sample();
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      (await reportXlsx(r, meta)) as unknown as Parameters<
        typeof book.xlsx.load
      >[0],
    );
    expect(book.worksheets.map((s) => s.name)).toEqual([
      'Summary',
      'GMV by month',
      'By category',
      'By location',
      'When lots get the most bids',
    ]);
    const summary = book.getWorksheet('Summary');
    expect(summary?.getCell('A1').value).toBe('GiddyDeal');
    expect(summary?.getCell('A4').value).toBe(
      'Generated 11 Dec 2026 14:05 WAT by Ada Okafor',
    );
    const values = (summary?.getSheetValues() ?? []).flat();
    expect(values).toContain(783_500_000);
    expect(values).toContain('+89%');
    expect(values).toContain('+2.3 pts');
    const sheet = book.getWorksheet('By category');
    const last = sheet?.getRow(sheet.rowCount);
    const totals = r.tables[0]?.totals;
    expect(last?.getCell(1).value).toBe('All categories');
    // Money in naira with kobo kept: 6,000,300 kobo = ₦60,003.
    expect(last?.getCell(2).value).toBe(Number(totals?.gmv) / 100);
    expect(last?.getCell(3).value).toBe(totals?.sold);
    expect(last?.getCell(4).value).toBe(1);
    expect(last?.getCell(2).numFmt).toBe('"₦"#,##0.00');
    expect(last?.font?.bold).toBe(true);
  });

  it('CSV is one table per file, safe from formulas, with naira amounts', () => {
    const r = sample();
    const csv = reportCsv(r, 'categories');
    expect(csv?.title).toBe('By category');
    const lines = csv?.csv.trimStart().trim().split('\n') ?? [];
    expect(lines[0]).toBe('Category,GMV (₦),Lots sold,Share of GMV');
    expect(lines[1]).toBe(`"'=HYPERLINK(""x"")",10000.50,10,12.5`);
    expect(lines.at(-1)).toBe('All categories,60003.00,33,100');
    expect(reportCsv(r, 'chart')?.csv).toContain('Dec,36000000.00,18000000.00');
    expect(reportCsv(r, 'nothing')).toBeNull();
  });

  it('keeps negative amounts as numbers in CSV, so sums still work', () => {
    const r = sample();
    const table = r.tables.find((t) => t.id === 'categories');
    if (!table?.totals) throw Error('sample changed');
    table.totals.gmv = -250_050;
    expect(reportCsv(r, 'categories')?.csv.trim().split('\n').at(-1)).toBe(
      'All categories,-2500.50,33,100',
    );
    const columns = [
      {
        key: 'reference',
        label: 'Reference',
        type: 'text',
        standard: true,
        masked: false,
      },
      {
        key: 'available',
        label: 'Available (₦)',
        type: 'money',
        standard: true,
        masked: false,
      },
    ] as const;
    expect(csvLine(columns, ['-1+2', -500_00])).toBe(`'-1+2,-500.00`);
  });

  it('PDF renders on several A4 landscape pages with page numbers', async () => {
    const pdf = await reportPdf(sample(120), meta);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    const pages = text.match(/\/Type \/Page\b/g)?.length ?? 0;
    expect(pages).toBeGreaterThan(1);
    expect(text).toContain('/MediaBox [0 0 841.89 595.28]');
  });
});

// ---------------------------------------------------------------- API ----

let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
let exportsService: ReportExportService;
let dir = '';
let failWrites = false;
type Who = { token: string; device: string; userId: string };
let admin: Who,
  manager: Who,
  opsBuilder: Who,
  supportReader: Who,
  maskedBuilder: Who;
let category = '';

beforeAll(async () => {
  const url = process.env.REPORT_EXPORTS_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated report exports database required.');
  dir = await mkdtemp(path.join(tmpdir(), 'giddydeal-exports-'));
  const local = new LocalImageStore(dir, 'http://localhost');
  // Lets a test make storage fail, to see the retries.
  const store = Object.assign(Object.create(local) as LocalImageStore, {
    writePrivate: async (key: string, body: Buffer) => {
      if (failWrites) throw Error('storage down');
      return local.writePrivate(key, body);
    },
  });
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
    imageStore: store,
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  exportsService = app.get(ReportExportService);
  admin = await person('admin');
  manager = await person('manager');
  opsBuilder = await person('manager', [
    'reports.view',
    'reports.manage',
    'inventory.read',
    'invoices.read',
    'support.manage',
    'support.lead',
  ]);
  maskedBuilder = await person('support', [
    'reports.manage',
    'invoices.read',
    'buyers.read',
  ]);
  supportReader = await person('support');
  await seed();
}, 300_000);
afterAll(async () => {
  await ledger?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function person(role: string, permissions?: string[]): Promise<Who> {
  const email = `${randomUUID()}@example.test`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name: `Test ${role}`,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
      staffCredential: { create: { passwordHash: 'synthetic-not-a-login' } },
      ...(permissions
        ? {
            staffMembership: {
              create: {
                role: {
                  create: {
                    name: 'Custom ' + randomUUID().slice(0, 8),
                    key: 'custom-' + randomUUID(),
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
  await confirmStaffFixture(ledger.db, user.id);
  return { token, device, userId: user.id };
}

async function seed() {
  const db = ledger.db;
  const location = await db.location.create({
    data: {
      code: 'IKJ',
      name: 'Ikeja hub',
      address: '12 Allen Avenue, Ikeja',
      hours: {},
      capacityPerSlot: 10,
    },
  });
  category = (
    await db.category.create({ data: { name: 'Phones', slug: 'phones-x' } })
  ).id;
  const child = await db.category.create({
    data: { name: 'Android', slug: 'android-x', parentId: category },
  });
  const buyers = [];
  for (const [i, phone] of ['+2348034417000', '+2348051234567'].entries()) {
    const email = `buyer${i}@example.test`;
    buyers.push(
      await db.user.create({
        data: {
          name: i ? 'Ngozi Eze' : 'Chinedu Okafor',
          role: 'buyer',
          emailHash: hashPii(email, 'email'),
          emailCiphertext: encryptPii(email, 'email'),
          phoneHash: hashPii(phone, 'phone'),
          phoneCiphertext: encryptPii(phone, 'phone'),
          emailVerifiedAt: new Date(),
        },
      }),
    );
  }
  for (let i = 0; i < 3; i++) {
    const lot = await db.lot.create({
      data: {
        title: `Tecno Spark ${i + 10}`,
        description: 'Open box phone',
        condition: 'open_box',
        retailPriceKobo: 15_000_000n,
        startPriceKobo: 50_000n,
        categoryId: i === 2 ? category : child.id,
        locationId: location.id,
        startAt: new Date(Date.now() - 3 * 86_400_000),
        endAt: new Date(Date.now() - 2 * 86_400_000),
        status: 'draft',
      },
    });
    const buyer = buyers[i % 2];
    if (!buyer) continue;
    await db.invoice.create({
      data: {
        number: `INV-T${i}`,
        userId: buyer.id,
        hammerTotalKobo: 1_000_000n,
        premiumKobo: 150_000n,
        lotFeeKobo: 30_000n,
        vatKobo: 88_500n,
        totalKobo: 1_268_500n,
        status: 'pending',
        lines: {
          create: {
            lotId: lot.id,
            hammerKobo: 1_000_000n,
            premiumKobo: 150_000n,
            lotFeeKobo: 30_000n,
            vatKobo: 88_500n,
            totalKobo: 1_268_500n,
          },
        },
      },
    });
  }
}

const call = (who: Who, route: string, body?: unknown) =>
  fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
// Tomorrow, so a run near Lagos midnight still includes rows made today.
const today = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const custom = (spec: Record<string, unknown>, format = 'csv') => ({
  kind: 'custom',
  format,
  idempotencyKey: randomUUID(),
  spec: { from: '2026-01-01', to: today, ...spec },
});
async function link(who: Who, id: string) {
  const res = await call(who, `/admin/report-exports/${id}/link`, {});
  return {
    res,
    body: res.ok ? exportLinkSchema.parse(await res.json()) : null,
  };
}

describe('report exports', () => {
  it('makes a Sales Excel file in the background, tells the bell, and downloads through a signed link', async () => {
    const key = randomUUID();
    const body = {
      kind: 'report',
      format: 'xlsx',
      idempotencyKey: key,
      report: 'sales',
      query: { period: 'last12m', compare: 'prev_year' },
    };
    const res = await call(admin, '/admin/report-exports', body);
    expect(res.status).toBe(200);
    const job = exportJobSchema.parse(await res.json());
    expect(job).toMatchObject({
      status: 'queued',
      title: 'Sales report · Excel',
    });
    // The same key is the same job.
    const again = exportJobSchema.parse(
      await (await call(admin, '/admin/report-exports', body)).json(),
    );
    expect(again.id).toBe(job.id);

    expect(await exportsService.run()).toMatchObject({ made: 1, failed: 0 });
    const ready = exportJobSchema.parse(
      await (await call(admin, `/admin/report-exports/${job.id}`)).json(),
    );
    expect(ready.status).toBe('ready');
    expect(ready.fileName).toMatch(
      /^sales-report-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.xlsx$/,
    );
    expect(Date.parse(ready.expiresAt ?? '') - Date.now()).toBeGreaterThan(
      6.9 * 86_400_000,
    );

    // One bell notice, in the portal only: nothing for the email sender.
    const notices = await ledger.db.notification.findMany({
      where: {
        userId: admin.userId,
        reference: { startsWith: 'report-export:' },
      },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      channel: 'in_app',
      status: 'sent',
      template: 'staff-activity-v1',
      staffPermission: 'reports.view',
    });
    const inbox = await (await call(admin, '/staff/notifications')).json();
    const item = (
      inbox as { items: { title: string; inApp: boolean }[] }
    ).items.find((i) => i.title.startsWith('Your export is ready'));
    expect(item?.inApp).toBe(true);

    const signed = await link(admin, job.id);
    expect(signed.res.status).toBe(200);
    const file = await fetch(
      signed.body?.url.startsWith('/') ? base + signed.body.url : '',
    );
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toContain('spreadsheetml');
    expect(file.headers.get('content-disposition')).toContain(
      ready.fileName ?? '?',
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      (await file.arrayBuffer()) as unknown as Parameters<
        typeof book.xlsx.load
      >[0],
    );
    const live = reportResponseSchema.parse(
      await (
        await call(
          admin,
          '/admin/reports/sales?period=last12m&compare=prev_year',
        )
      ).json(),
    );
    expect(book.worksheets.map((s) => s.name).slice(0, 2)).toEqual([
      'Summary',
      live.chart.title,
    ]);
    expect(book.worksheets.length).toBe(
      2 + live.tables.length + (live.heatmap ? 1 : 0),
    );

    // Requested and downloaded are both in the audit log.
    const audit = await ledger.db.auditLog.findMany({
      where: { entityType: 'report_export', entityId: job.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'report.export_requested',
      'report.export_downloaded',
    ]);
    const requested = JSON.parse(
      decryptPii(Buffer.from(audit[0]?.afterCiphertext ?? []), 'audit'),
    ) as { spec: { report: string; query: { period: string } } };
    expect(requested.spec).toMatchObject({
      report: 'sales',
      query: { period: 'last12m' },
    });
  });

  it('refuses tampered, expired and other people’s links', async () => {
    const job = exportJobSchema.parse(
      await (
        await call(admin, '/admin/report-exports', {
          kind: 'report',
          format: 'pdf',
          idempotencyKey: randomUUID(),
          report: 'auctions',
          query: { period: '30d' },
        })
      ).json(),
    );
    await exportsService.run();
    const { body } = await link(admin, job.id);
    const url = new URL(body?.url ?? '', base);
    const pdf = await fetch(url);
    expect(pdf.status).toBe(200);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    // Always change the first character: a fixed 'A' left the link valid
    // whenever the signature already started with 'A' (1 run in 64).
    const sig = url.searchParams.get('sig') ?? '';
    const tampered = new URL(url);
    tampered.searchParams.set(
      'sig',
      (sig.startsWith('A') ? 'B' : 'A') + sig.slice(1),
    );
    expect((await fetch(tampered)).status).toBe(401);
    const late = new URL(url);
    late.searchParams.set('exp', String(Math.floor(Date.now() / 1000) + 99999));
    expect((await fetch(late)).status).toBe(401);
    const past = new URL(url);
    past.searchParams.set('exp', '1000');
    expect((await fetch(past)).status).toBe(401);
    // Someone else can't even see the job.
    expect((await link(manager, job.id)).res.status).toBe(404);
    expect(
      (await call(manager, `/admin/report-exports/${job.id}`)).status,
    ).toBe(404);
  });

  it('keeps to report permissions when asking and when making the file', async () => {
    const finance = (who: Who) =>
      call(who, '/admin/report-exports', {
        kind: 'report',
        format: 'xlsx',
        idempotencyKey: randomUUID(),
        report: 'finance',
        query: {},
      });
    expect((await finance(manager)).status).toBe(403);
    expect(
      (
        await call(supportReader, '/admin/report-exports', {
          kind: 'report',
          format: 'pdf',
          idempotencyKey: randomUUID(),
          report: 'sales',
          query: {},
        })
      ).status,
    ).toBe(403);
    // CSV needs a table.
    expect(
      (
        await call(admin, '/admin/report-exports', {
          kind: 'report',
          format: 'csv',
          idempotencyKey: randomUUID(),
          report: 'sales',
          query: {},
        })
      ).status,
    ).toBe(400);

    // Access taken away after asking: the file is never made.
    const temp = await person('manager', ['reports.view']);
    const job = exportJobSchema.parse(
      await (
        await call(temp, '/admin/report-exports', {
          kind: 'report',
          format: 'csv',
          table: 'categories',
          idempotencyKey: randomUUID(),
          report: 'sales',
          query: {},
        })
      ).json(),
    );
    await ledger.db.staffRole.updateMany({
      where: { members: { some: { userId: temp.userId } } },
      data: { permissions: ['dashboard.view'] },
    });
    await exportsService.run();
    const row = await ledger.db.reportExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(1);
    expect(row.fileKey).toBeNull();
    expect(
      await ledger.db.notification.count({
        where: { reference: `report-export:${job.id}:failed` },
      }),
    ).toBe(1);
  });

  it('retries a storage failure three times, then fails with one notice', async () => {
    const job = exportJobSchema.parse(
      await (
        await call(admin, '/admin/report-exports', {
          kind: 'report',
          format: 'csv',
          table: 'chart',
          idempotencyKey: randomUUID(),
          report: 'sales',
          query: {},
        })
      ).json(),
    );
    failWrites = true;
    try {
      for (let i = 0; i < 3; i++) await exportsService.run();
    } finally {
      failWrites = false;
    }
    const row = await ledger.db.reportExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row).toMatchObject({ status: 'failed', attempts: 3 });
    expect(row.error).toBe('Something went wrong making this file.');
    await exportsService.run();
    expect(
      await ledger.db.notification.count({
        where: { reference: { startsWith: `report-export:${job.id}:` } },
      }),
    ).toBe(1);
  });

  it('deletes files after seven days', async () => {
    const job = exportJobSchema.parse(
      await (
        await call(admin, '/admin/report-exports', {
          kind: 'report',
          format: 'csv',
          table: 'categories',
          idempotencyKey: randomUUID(),
          report: 'sales',
          query: {},
        })
      ).json(),
    );
    await exportsService.run();
    const { body } = await link(admin, job.id);
    await ledger.db.reportExportJob.update({
      where: { id: job.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    // A link handed out before expiry stops working too.
    expect((await fetch(new URL(body?.url ?? '', base))).status).toBe(410);
    await exportsService.run();
    const row = await ledger.db.reportExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row).toMatchObject({ status: 'expired', fileKey: null });
    expect((await link(admin, job.id)).res.status).toBe(410);
    const list = exportJobListSchema.parse(
      await (await call(admin, '/admin/report-exports')).json(),
    );
    expect(list.items.find((j) => j.id === job.id)?.status).toBe('expired');
  });
});

describe('custom export builder', () => {
  it('needs reports.manage', async () => {
    expect((await call(manager, '/admin/report-exports/datasets')).status).toBe(
      403,
    );
    expect(
      (
        await call(
          manager,
          '/admin/report-exports',
          custom({ dataset: 'lots', columns: ['lot_number'] }),
        )
      ).status,
    ).toBe(403);
  });

  it('hides personal and money-only columns from an ops manager and refuses crafted requests', async () => {
    const catalogue = datasetCatalogueSchema.parse(
      await (await call(opsBuilder, '/admin/report-exports/datasets')).json(),
    );
    const ids = catalogue.datasets.map((d) => d.id);
    expect(ids).toEqual([
      'lots',
      'invoices',
      'invoice_lines',
      'refunds',
      'tickets',
    ]);
    const invoices = catalogue.datasets.find((d) => d.id === 'invoices');
    const keys = invoices?.columns.map((c) => c.key) ?? [];
    expect(keys).toContain('total');
    expect(keys).not.toContain('buyer_name');
    expect(keys).not.toContain('buyer_phone');
    expect(keys).not.toContain('buyer_email');
    const crafted = await call(opsBuilder, '/admin/report-exports/preview', {
      dataset: 'invoices',
      columns: ['number', 'buyer_phone'],
      from: '2026-01-01',
      to: today,
    });
    expect(crafted.status).toBe(400);
    expect(
      (
        await call(
          opsBuilder,
          '/admin/report-exports',
          custom({ dataset: 'buyers', columns: ['buyer_number'] }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(opsBuilder, '/admin/report-exports/preview', {
          dataset: 'invoices',
          columns: ['number'],
          from: '2026-01-01',
          to: today,
          location: randomUUID(),
        })
      ).status,
    ).toBe(400);
  });

  it('masks phones without buyers.contact and shows them in full with it', async () => {
    const spec = {
      dataset: 'invoices',
      columns: ['number', 'buyer_name', 'buyer_phone', 'total'],
      from: '2026-01-01',
      to: today,
    };
    const masked = datasetPreviewSchema.parse(
      await (
        await call(maskedBuilder, '/admin/report-exports/preview', spec)
      ).json(),
    );
    expect(masked.columns.find((c) => c.key === 'buyer_phone')?.masked).toBe(
      true,
    );
    expect(masked.rows).toHaveLength(3);
    expect(masked.rows.map((r) => r[2])).toContain('0803 ••• 7000');
    expect(masked.rows[0]?.[3]).toBe(1_268_500);
    expect(
      datasetCatalogueSchema
        .parse(
          await (
            await call(maskedBuilder, '/admin/report-exports/datasets')
          ).json(),
        )
        .datasets.find((d) => d.id === 'invoices')
        ?.columns.some((c) => c.key === 'buyer_email'),
    ).toBe(false);
    const full = datasetPreviewSchema.parse(
      await (await call(admin, '/admin/report-exports/preview', spec)).json(),
    );
    expect(full.rows.map((r) => r[2])).toContain('+2348034417000');
  });

  it('stops the download of a file with full phones once buyers.contact is removed', async () => {
    const contact = await person('support', [
      'reports.manage',
      'invoices.read',
      'buyers.read',
      'buyers.contact',
    ]);
    const job = exportJobSchema.parse(
      await (
        await call(
          contact,
          '/admin/report-exports',
          custom({ dataset: 'invoices', columns: ['number', 'buyer_phone'] }),
        )
      ).json(),
    );
    await exportsService.run();
    const row = await ledger.db.reportExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(row.status).toBe('ready');
    expect(row.madeWith).toContain('buyers.contact');
    expect(row.fileKey).toBe(`report-exports/${job.id}-1.csv`);
    const before = await link(contact, job.id);
    expect(before.res.status).toBe(200);
    // The column is still visible without buyers.contact (masked), but this
    // file holds full numbers, so it has to go.
    await ledger.db.staffRole.updateMany({
      where: { members: { some: { userId: contact.userId } } },
      data: {
        permissions: ['reports.manage', 'invoices.read', 'buyers.read'],
      },
    });
    expect((await link(contact, job.id)).res.status).toBe(403);
    expect((await fetch(new URL(before.body?.url ?? '', base))).status).toBe(
      403,
    );
  });

  it('two identical requests at once make one job', async () => {
    const body = custom({ dataset: 'invoices', columns: ['number'] });
    const [a, b] = await Promise.all([
      call(admin, '/admin/report-exports', body),
      call(admin, '/admin/report-exports', body),
    ]);
    expect([a.status, b.status].every((s) => s === 200 || s === 201)).toBe(
      true,
    );
    const [ja, jb] = [
      exportJobSchema.parse(await a.json()),
      exportJobSchema.parse(await b.json()),
    ];
    expect(ja.id).toBe(jb.id);
    expect(
      await ledger.db.auditLog.count({
        where: { action: 'report.export_requested', entityId: ja.id },
      }),
    ).toBe(1);
    // Leave the queue empty for the tests after this one.
    await exportsService.run();
  });

  it('never offers bidders’ private maximums in the bids dataset', async () => {
    const bids = datasetCatalogueSchema
      .parse(await (await call(admin, '/admin/report-exports/datasets')).json())
      .datasets.find((d) => d.id === 'bids');
    expect(bids?.columns.map((c) => c.key)).toContain('price_after');
    expect(bids?.columns.some((c) => /max|limit/i.test(c.key + c.label))).toBe(
      false,
    );
    const preview = await call(admin, '/admin/report-exports/preview', {
      dataset: 'bids',
      columns: ['placed_at', 'lot_number', 'price_after', 'mode'],
      from: '2026-01-01',
      to: today,
    });
    expect(preview.status).toBe(200);
    // A crafted request for the old column is refused.
    expect(
      (
        await call(admin, '/admin/report-exports/preview', {
          dataset: 'bids',
          columns: ['amount'],
          from: '2026-01-01',
          to: today,
        })
      ).status,
    ).toBe(400);
  });

  it('filters by category including the categories under it', async () => {
    const preview = datasetPreviewSchema.parse(
      await (
        await call(admin, '/admin/report-exports/preview', {
          dataset: 'invoice_lines',
          columns: ['lot_number', 'title', 'category', 'total'],
          from: '2026-01-01',
          to: today,
          category,
        })
      ).json(),
    );
    expect(preview.rows).toHaveLength(3);
    expect(new Set(preview.rows.map((r) => r[2]))).toEqual(
      new Set(['Phones', 'Android']),
    );
  });

  it('streams CSV and Excel files, and stops at the row cap with a note', async () => {
    exportsService.maxCustomRows = 2;
    try {
      const csvJob = exportJobSchema.parse(
        await (
          await call(
            maskedBuilder,
            '/admin/report-exports',
            custom({
              dataset: 'invoices',
              columns: ['number', 'buyer_phone', 'total'],
            }),
          )
        ).json(),
      );
      const xlsxJob = exportJobSchema.parse(
        await (
          await call(
            admin,
            '/admin/report-exports',
            custom(
              { dataset: 'invoices', columns: ['number', 'total'] },
              'xlsx',
            ),
          )
        ).json(),
      );
      await exportsService.run();
      const csvRow = await ledger.db.reportExportJob.findUniqueOrThrow({
        where: { id: csvJob.id },
      });
      expect(csvRow).toMatchObject({
        status: 'ready',
        rowCount: 2,
        truncated: true,
      });
      const csv = await (
        await fetch(
          new URL((await link(maskedBuilder, csvJob.id)).body?.url ?? '', base),
        )
      ).text();
      const lines = csv.trimStart().trim().split('\n');
      expect(lines[0]).toBe('Invoice,Phone (masked),Total (₦)');
      expect(lines).toHaveLength(4);
      expect(lines[1]).toMatch(/^INV-T\d,0[0-9]{3} ••• \d{4},12685\.00$/);
      expect(lines[3]).toBe(
        'Stopped at 2 rows. Narrow the dates or filters to export the rest.',
      );

      const book = new ExcelJS.Workbook();
      await book.xlsx.load(
        (await (
          await fetch(
            new URL((await link(admin, xlsxJob.id)).body?.url ?? '', base),
          )
        ).arrayBuffer()) as unknown as Parameters<typeof book.xlsx.load>[0],
      );
      expect(book.worksheets.map((s) => s.name)).toEqual(['Invoices', 'Notes']);
      expect(book.getWorksheet('Invoices')?.getRow(2).getCell(2).value).toBe(
        12685,
      );
    } finally {
      exportsService.maxCustomRows = undefined;
    }
  });
});
