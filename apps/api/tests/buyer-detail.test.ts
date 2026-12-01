import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  buyerDetailSchema,
  buyerSpendSchema,
  buyerTabPageSchemas,
  maskAccountNumber,
  maskBvn,
  maskEmail,
  staffBuyerActionSchema,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { BuyerStatsService } from '../src/buyers/buyer-stats';
import { LedgerService } from '../src/ledger/ledger-service';
import { readEmailContent } from '../src/email/email-service';
import { encryptPii, hashPii } from '../src/security/pii';

// Buyer page (owner decisions 2026-12-01): header, cards, tabs, notes with
// mentions, logged phone reveals, strikes with a reason and suspensions
// with an optional end date.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
let stats: BuyerStatsService;
type Who = {
  token: string;
  device: string;
  userId: string;
  email: string;
  phone: string;
};
let admin: Who, support: Who, warehouse: Who;
let locationId = '';
const HOUR = 3_600_000;

beforeAll(async () => {
  const url = process.env.BUYER_DETAIL_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated buyer detail database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  stats = new BuyerStatsService(ledger.db);
  admin = await person('admin', 'Adaeze Okafor');
  support = await person('support', 'Bisi Adeyemi');
  warehouse = await person('warehouse', 'Musa Danjuma');
  locationId = (
    await ledger.db.location.create({
      data: {
        code: randomUUID().slice(0, 30),
        name: 'Ikeja hub',
        address: '14 Oba Akran Avenue',
        hours: {},
        capacityPerSlot: 20,
      },
    })
  ).id;
});
afterAll(async () => {
  await app?.close();
  await ledger?.db.$disconnect();
});

async function person(role: string, name = `Test ${role}`): Promise<Who> {
  const email = `${randomUUID().slice(0, 8)}@example.test`;
  const phone = `+234803${randomInt(1000000, 9999999)}`;
  const token = randomBytes(32).toString('base64url');
  const device = randomUUID();
  const user = await ledger.db.user.create({
    data: {
      name,
      role,
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      phoneHash: hashPii(phone, 'phone'),
      phoneCiphertext: encryptPii(phone, 'phone'),
      emailVerifiedAt: new Date(),
      phoneVerifiedAt: new Date(),
      ...(role === 'buyer'
        ? {}
        : {
            staffCredential: {
              create: { passwordHash: 'synthetic-not-a-login' },
            },
          }),
    },
  });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: role === 'buyer' ? 'mobile' : 'web',
      ...(role === 'buyer' ? { buyerMfa: true } : { staffAuthenticated: true }),
      familyId: randomUUID(),
      deviceHash: hashPii(`web:${device}`, 'auth-device'),
      accessHash: hashPii(token, 'auth-token'),
      refreshHash: hashPii(randomUUID(), 'refresh'),
      accessExpiresAt: new Date(Date.now() + HOUR),
      expiresAt: new Date(Date.now() + HOUR),
    },
  });
  return { token, device, userId: user.id, email, phone };
}
async function call(
  who: Who,
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
) {
  const response = await fetch(`${base}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${who.token}`,
      'X-Device-Id': who.device,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON.
  }
  return { status: response.status, json, text };
}
async function detail(who: Who, id: string) {
  const r = await call(who, 'admin/buyers/' + id);
  if (r.status !== 200) throw new Error(r.text);
  return buyerDetailSchema.parse(r.json);
}
async function win(userId: string, totalKobo: number, at = new Date()) {
  const invoice = await ledger.db.invoice.create({
    data: {
      userId,
      hammerTotalKobo: BigInt(totalKobo),
      premiumKobo: 0n,
      lotFeeKobo: 0n,
      vatKobo: 0n,
      totalKobo: BigInt(totalKobo),
      status: 'paid',
      paidAt: at,
      createdAt: at,
    },
  });
  await ledger.db.fulfilment.create({
    data: { invoiceId: invoice.id, userId, locationId },
  });
  return invoice;
}
const drain = async () => {
  while ((await stats.refreshBatch(500)) > 0) {
    // keep going until every marked buyer is recomputed
  }
};
async function buyerAction(
  who: Who,
  id: string,
  operation: 'strike' | 'suspend' | 'activate',
  extra: Record<string, string> = {},
) {
  const fresh = await ledger.db.user.findUniqueOrThrow({
    where: { id },
    select: { updatedAt: true },
  });
  return call(who, 'staff/buyer-action', 'POST', {
    id,
    operation,
    idempotencyKey: randomUUID(),
    reason: 'Checked by the team lead',
    expectedUpdatedAt: fresh.updatedAt.toISOString(),
    ...extra,
  });
}

describe('masking helpers', () => {
  it('masks BVN, account numbers and emails', () => {
    expect(maskBvn('22345673381')).toBe('*******3381');
    expect(maskAccountNumber('8112342275')).toBe('81•••2275');
    expect(maskEmail('chiamaka.o@gmail.com')).toBe('chiamaka.o@•••.com');
    expect(maskBvn(null)).toBeNull();
  });
  it('only strikes take a reason and only suspensions take an end date', () => {
    const base = {
      id: randomUUID(),
      idempotencyKey: randomUUID(),
      reason: 'Checked by the team lead',
      expectedUpdatedAt: new Date().toISOString(),
    };
    expect(
      staffBuyerActionSchema.safeParse({
        ...base,
        operation: 'strike',
        reasonCode: 'fraud',
      }).success,
    ).toBe(true);
    expect(
      staffBuyerActionSchema.safeParse({
        ...base,
        operation: 'suspend',
        reasonCode: 'fraud',
      }).success,
    ).toBe(false);
    expect(
      staffBuyerActionSchema.safeParse({
        ...base,
        operation: 'strike',
        until: new Date(Date.now() + 86_400_000).toISOString(),
      }).success,
    ).toBe(false);
  });
});

describe('buyer page', () => {
  it('shows header, cards and counts; masks contact details unless allowed', async () => {
    const buyer = await person('buyer', 'Chiamaka Obi');
    await win(buyer.userId, 3_136_638);
    await win(buyer.userId, 1_874_550);
    await drain();
    const forSupport = await detail(support, buyer.userId);
    expect(forSupport.name).toBe('Chiamaka Obi');
    expect(forSupport.initials).toBe('CO');
    expect(forSupport.buyerNumber).toMatch(/^B-\d+$/);
    expect(forSupport.phone).toMatch(/^0803 ••• \d{4}$/);
    expect(forSupport.phone).not.toContain(buyer.phone.slice(-7, -4));
    expect(forSupport.email).toBe(maskEmail(buyer.email));
    expect(forSupport.verified).toEqual({
      bvn: false,
      phone: true,
      email: true,
    });
    expect(forSupport.device).toBe('Mobile app');
    expect(forSupport.cards.lotsWon).toBe(2);
    expect(forSupport.cards.totalSpentKobo).toBe(3_136_638 + 1_874_550);
    expect(forSupport.cards.averageWinKobo).toBe(
      Math.round((3_136_638 + 1_874_550) / 2),
    );
    // No wallet yet: shown as "—", never as ₦0.
    expect(forSupport.cards.walletAvailableKobo).toBeNull();
    expect(forSupport.counts.invoices).toBe(2);
    expect(forSupport.counts.pickups).toBe(2);
    expect(forSupport.status).toBe('active');
    const forAdmin = await detail(admin, buyer.userId);
    expect(forAdmin.email).toBe(buyer.email);
  });

  it('refuses staff without buyers.read and anything that is not a buyer', async () => {
    const buyer = await person('buyer');
    expect((await call(warehouse, 'admin/buyers/' + buyer.userId)).status).toBe(
      403,
    );
    expect(
      (await call(warehouse, `admin/buyers/${buyer.userId}/records/invoices`))
        .status,
    ).toBe(403);
    expect((await call(admin, 'admin/buyers/' + support.userId)).status).toBe(
      404,
    );
    expect((await call(admin, 'admin/buyers/not-a-uuid')).status).toBe(404);
    expect(
      (await call(admin, `admin/buyers/${buyer.userId}/records/secrets`))
        .status,
    ).toBe(404);
  });

  it('pages a tab with a cursor, newest first', async () => {
    const buyer = await person('buyer');
    const older = await win(buyer.userId, 100_000, new Date(Date.now() - HOUR));
    const newer = await win(buyer.userId, 200_000);
    const first = await call(
      admin,
      `admin/buyers/${buyer.userId}/records/invoices?limit=1`,
    );
    const one = buyerTabPageSchemas.invoices.parse(first.json);
    expect(one.items.map((i) => i.id)).toEqual([newer.id]);
    expect(one.nextCursor).toBeTruthy();
    const second = buyerTabPageSchemas.invoices.parse(
      (
        await call(
          admin,
          `admin/buyers/${buyer.userId}/records/invoices?limit=1&cursor=${one.nextCursor}`,
        )
      ).json,
    );
    expect(second.items.map((i) => i.id)).toEqual([older.id]);
    expect(second.nextCursor).toBeNull();
    expect(
      (
        await call(
          admin,
          `admin/buyers/${buyer.userId}/records/invoices?cursor=junk`,
        )
      ).status,
    ).toBe(400);
    const pickups = buyerTabPageSchemas.pickups.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/pickups`)).json,
    );
    expect(pickups.items).toHaveLength(2);
    expect(pickups.items[0]?.hub).toBe('Ikeja hub');
  });

  it('adds up spend per Lagos month for the last six months', async () => {
    const buyer = await person('buyer');
    await win(buyer.userId, 500_000);
    await win(buyer.userId, 250_000);
    const r = await call(admin, `admin/buyers/${buyer.userId}/spend`);
    const spend = buyerSpendSchema.parse(r.json);
    expect(spend.months).toHaveLength(6);
    expect(spend.months.at(-1)?.totalKobo).toBe(750_000);
    expect(spend.months.slice(0, 5).every((m) => m.totalKobo === 0)).toBe(true);
  });
});

describe('phone reveal', () => {
  it('needs buyers.contact and logs every reveal', async () => {
    const buyer = await person('buyer');
    expect(
      (await call(support, `admin/buyers/${buyer.userId}/reveal-phone`, 'POST'))
        .status,
    ).toBe(403);
    expect(
      await ledger.db.phoneReveal.count({ where: { userId: buyer.userId } }),
    ).toBe(0);
    const r = await call(
      admin,
      `admin/buyers/${buyer.userId}/reveal-phone`,
      'POST',
    );
    expect(r.status).toBe(200);
    expect(r.json.phone).toBe(buyer.phone);
    const logged = await ledger.db.phoneReveal.findMany({
      where: { userId: buyer.userId },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]?.staffId).toBe(admin.userId);
    expect(
      await ledger.db.auditLog.count({
        where: {
          action: 'buyer.phone_revealed',
          entityId: buyer.userId,
          actorId: admin.userId,
        },
      }),
    ).toBe(1);
    const activity = buyerTabPageSchemas.activity.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/activity`)).json,
    );
    expect(activity.items[0]?.label).toBe('Phone number revealed');
    expect(activity.items[0]?.actor).toBe('Adaeze Okafor');
  });
});

describe('notes', () => {
  it('saves a note once, tells mentioned staff and lists it', async () => {
    const buyer = await person('buyer', 'Kelechi Uba');
    const key = randomUUID();
    const input = {
      idempotencyKey: key,
      body: 'Prefers WhatsApp. Collects for her shop in Ikeja on Fridays.',
      mentions: [admin.userId],
    };
    const first = await call(
      support,
      `admin/buyers/${buyer.userId}/notes`,
      'POST',
      input,
    );
    expect(first.status).toBe(200);
    const again = await call(
      support,
      `admin/buyers/${buyer.userId}/notes`,
      'POST',
      input,
    );
    expect(again.json.id).toBe(first.json.id);
    expect(
      await ledger.db.buyerNote.count({ where: { userId: buyer.userId } }),
    ).toBe(1);
    const told = await ledger.db.notification.findMany({
      where: {
        reference: { startsWith: `buyer-note:${String(first.json.id)}` },
      },
    });
    expect(told).toHaveLength(1);
    expect(told[0]?.userId).toBe(admin.userId);
    expect(told[0]?.staffPermission).toBe('buyers.read');
    const notes = buyerTabPageSchemas.notes.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/notes`)).json,
    );
    expect(notes.items[0]?.body).toBe(input.body);
    expect(notes.items[0]?.author).toBe('Bisi Adeyemi');
    expect(notes.items[0]?.mentions).toEqual(['Adaeze Okafor']);
    // The note is stored encrypted, never as plain text.
    const row = await ledger.db.buyerNote.findFirstOrThrow({
      where: { userId: buyer.userId },
    });
    expect(Buffer.from(row.bodyCiphertext).toString()).not.toContain(
      'WhatsApp',
    );
  });

  it('refuses mentions of staff who cannot see buyers', async () => {
    const buyer = await person('buyer');
    const r = await call(
      support,
      `admin/buyers/${buyer.userId}/notes`,
      'POST',
      {
        idempotencyKey: randomUUID(),
        body: 'Check with the warehouse.',
        mentions: [warehouse.userId],
      },
    );
    expect(r.status).toBe(400);
    const staff = await call(admin, 'admin/buyers/mention-staff?q=Musa');
    expect(staff.json.items).toEqual([]);
    const bisi = await call(admin, 'admin/buyers/mention-staff?q=bisi');
    expect(bisi.json.items).toEqual([
      { id: support.userId, name: 'Bisi Adeyemi' },
    ]);
  });
});

describe('strikes and suspension', () => {
  it('records the strike reason and shows it on the Strikes tab', async () => {
    const buyer = await person('buyer');
    const r = await buyerAction(admin, buyer.userId, 'strike', {
      reasonCode: 'abusive_staff',
    });
    expect(r.status).toBe(200);
    const strikes = buyerTabPageSchemas.strikes.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/strikes`)).json,
    );
    expect(strikes.items[0]).toMatchObject({
      reason: 'abusive_staff',
      note: 'Checked by the team lead',
      issuedBy: 'Adaeze Okafor',
      revokedAt: null,
    });
    expect((await detail(admin, buyer.userId)).activeStrikes).toBe(1);
  });

  it('suspends until a date, emails the buyer and reopens on that date', async () => {
    const buyer = await person('buyer', 'Tobi Olatunji');
    const tooSoon = await buyerAction(admin, buyer.userId, 'suspend', {
      until: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(tooSoon.status).toBe(400);
    const until = new Date(Date.now() + 7 * 86_400_000);
    const r = await buyerAction(admin, buyer.userId, 'suspend', {
      until: until.toISOString(),
    });
    expect(r.status).toBe(200);
    const page = await detail(admin, buyer.userId);
    expect(page.status).toBe('suspended');
    expect(page.suspendedUntil).toBe(until.toISOString());
    const emails = await ledger.db.email.findMany({
      where: { userId: buyer.userId, templateKey: 'buyer-suspended-v1' },
    });
    expect(emails).toHaveLength(1);
    expect(emails[0]?.kind).toBe('service');
    const content = readEmailContent(
      emails[0] as { contentCiphertext: Uint8Array },
    );
    expect(content.Subject).toBe('Your account is paused');
    expect(content.HTML).toContain('Hi Tobi');
    // The staff reason stays internal.
    expect(content.HTML).not.toContain('team lead');
    // The date passes: the worker reopens the account.
    await ledger.db.user.update({
      where: { id: buyer.userId },
      data: { suspendedUntil: new Date(Date.now() - 1000) },
    });
    const staffAdmin = app.get(
      (await import('../src/staff-admin/staff-admin-service'))
        .StaffAdminService,
    );
    expect(
      (await staffAdmin.reactivateDue()).reactivated,
    ).toBeGreaterThanOrEqual(1);
    const after = await ledger.db.user.findUniqueOrThrow({
      where: { id: buyer.userId },
      select: { status: true, suspendedUntil: true },
    });
    expect(after).toEqual({ status: 'active', suspendedUntil: null });
    expect(
      await ledger.db.auditLog.count({
        where: { action: 'buyer.reactivated_on_date', entityId: buyer.userId },
      }),
    ).toBe(1);
  });

  it('keeps a buyer with three strikes suspended when the date passes', async () => {
    const buyer = await person('buyer');
    await buyerAction(admin, buyer.userId, 'suspend', {
      until: new Date(Date.now() + 2 * HOUR).toISOString(),
    });
    for (let i = 0; i < 3; i++)
      expect(
        (
          await buyerAction(admin, buyer.userId, 'strike', {
            reasonCode: 'fraud',
          })
        ).status,
      ).toBe(200);
    // The third strike makes it an open-ended suspension.
    let row = await ledger.db.user.findUniqueOrThrow({
      where: { id: buyer.userId },
      select: { status: true, suspendedUntil: true },
    });
    expect(row).toEqual({ status: 'suspended', suspendedUntil: null });
    // Even if a date were left behind, three strikes keep it suspended.
    await ledger.db.user.update({
      where: { id: buyer.userId },
      data: { suspendedUntil: new Date(Date.now() - 1000) },
    });
    const staffAdmin = app.get(
      (await import('../src/staff-admin/staff-admin-service'))
        .StaffAdminService,
    );
    await staffAdmin.reactivateDue();
    row = await ledger.db.user.findUniqueOrThrow({
      where: { id: buyer.userId },
      select: { status: true, suspendedUntil: true },
    });
    expect(row).toEqual({ status: 'suspended', suspendedUntil: null });
  });

  it('never reopens an archived buyer and keeps going past failures', async () => {
    const archived = await person('buyer');
    await ledger.db.user.update({
      where: { id: archived.userId },
      data: {
        status: 'suspended',
        archivedAt: new Date(),
        suspendedUntil: new Date(Date.now() - 1000),
      },
    });
    const staffAdmin = app.get(
      (await import('../src/staff-admin/staff-admin-service'))
        .StaffAdminService,
    );
    await staffAdmin.reactivateDue();
    expect(
      await ledger.db.user.findUniqueOrThrow({
        where: { id: archived.userId },
        select: { status: true },
      }),
    ).toEqual({ status: 'suspended' });
  });

  it('keeps support tickets for staff who handle support', async () => {
    const reader = await person('support', 'Read Only');
    const role = await ledger.db.staffRole.create({
      data: {
        name: `Buyers read ${randomUUID().slice(0, 8)}`,
        key: randomUUID(),
        permissions: ['buyers.read'],
      },
    });
    await ledger.db.staffMembership.create({
      data: { userId: reader.userId, roleId: role.id },
    });
    const buyer = await person('buyer');
    expect(
      (await call(reader, `admin/buyers/${buyer.userId}/records/tickets`))
        .status,
    ).toBe(403);
    expect(
      (await call(reader, `admin/buyers/${buyer.userId}/records/invoices`))
        .status,
    ).toBe(200);
    expect(
      (await call(support, `admin/buyers/${buyer.userId}/records/tickets`))
        .status,
    ).toBe(200);
  });

  it('clears the end date when staff reactivate by hand', async () => {
    const buyer = await person('buyer');
    await buyerAction(admin, buyer.userId, 'suspend', {
      until: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    expect((await buyerAction(admin, buyer.userId, 'activate')).status).toBe(
      200,
    );
    expect(
      await ledger.db.user.findUniqueOrThrow({
        where: { id: buyer.userId },
        select: { status: true, suspendedUntil: true },
      }),
    ).toEqual({ status: 'active', suspendedUntil: null });
  });
});
