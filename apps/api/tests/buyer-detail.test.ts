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
import { confirmStaffFixture } from './confirmed-staff';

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
  await confirmStaffFixture(ledger.db, user.id);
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

describe('send email to one buyer', () => {
  const templates = async (who: Who) =>
    call(who, 'admin/buyers/email-templates');
  const send = (who: Who, buyerId: string, body: Record<string, unknown>) =>
    call(who, `admin/buyers/${buyerId}/emails`, 'POST', {
      idempotencyKey: randomUUID(),
      ...body,
    });

  it('lists the starter templates for staff who can email buyers', async () => {
    const list = await templates(admin);
    expect(list.status).toBe(200);
    const names = (list.json.items as { name: string }[]).map((t) => t.name);
    expect(names).toEqual([
      'Ready for pickup',
      'Bring your ID',
      'Refund sent',
      'Missing item',
    ]);
    // Support starts without buyers.email (admins hand it out).
    expect((await templates(support)).status).toBe(403);
  });

  it('fills placeholders from a linked invoice and adds its button', async () => {
    const buyer = await person('buyer', 'Chiamaka Obi');
    const invoice = await win(buyer.userId, 3_136_638);
    const draft = {
      subject: 'Your items are ready at {{hub}}',
      message: 'Invoice **{{invoiceNumber}}** ({{amount}}) is at {{hub}}.',
      link: { kind: 'invoice', id: invoice.id },
    };
    const preview = await call(
      admin,
      `admin/buyers/${buyer.userId}/emails/preview`,
      'POST',
      draft,
    );
    expect(preview.status).toBe(200);
    expect(preview.json.subject).toBe('Your items are ready at Ikeja hub');
    expect(preview.json.html).toContain('Hi Chiamaka');
    expect(preview.json.html).toContain(invoice.number);
    expect(preview.json.html).toContain('₦31,366.38');
    expect(preview.json.html).toContain('View invoice ' + invoice.number);
    expect(preview.json.missing).toEqual([]);
    expect(preview.json.reachable).toBe(true);
    // Without the link the invoice details are missing and sending is refused.
    const bare = await call(
      admin,
      `admin/buyers/${buyer.userId}/emails/preview`,
      'POST',
      { subject: draft.subject, message: draft.message },
    );
    expect(bare.json.missing).toEqual(['hub', 'invoiceNumber', 'amount']);
    expect(
      (
        await send(admin, buyer.userId, {
          subject: draft.subject,
          message: draft.message,
        })
      ).status,
    ).toBe(400);
  });

  it('sends once per key, logs it on the Emails tab and shows it as sent', async () => {
    const buyer = await person('buyer', 'Kelechi Uba');
    const invoice = await win(buyer.userId, 1_874_550);
    const body = {
      idempotencyKey: randomUUID(),
      subject: 'About {{invoiceNumber}}',
      message: 'Hello from the team.',
      link: { kind: 'invoice', id: invoice.id },
    };
    const path = `admin/buyers/${buyer.userId}/emails`;
    const first = await call(admin, path, 'POST', body);
    expect(first.status).toBe(200);
    const again = await call(admin, path, 'POST', body);
    expect(again.json.id).toBe(first.json.id);
    const rows = await ledger.db.email.findMany({
      where: { userId: buyer.userId, templateKey: 'staff-message-v1' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'service',
      sentById: admin.userId,
      isTest: false,
    });
    const tab = buyerTabPageSchemas.emails.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/emails`)).json,
    );
    expect(tab.items[0]).toMatchObject({
      subject: 'About ' + invoice.number,
      sentBy: 'Adaeze Okafor',
      kind: 'service',
    });
    const view = await call(
      admin,
      `admin/buyers/${buyer.userId}/emails/${String(first.json.id)}`,
    );
    expect(view.status).toBe(200);
    expect(view.json.html).toContain('Hello from the team.');
    expect(
      await ledger.db.auditLog.count({
        where: { action: 'buyer.email_sent', entityId: buyer.userId },
      }),
    ).toBe(1);
  });

  it('sends a test to the staff member only', async () => {
    const buyer = await person('buyer');
    const r = await send(admin, buyer.userId, {
      subject: 'Checking',
      message: 'Just a test.',
      test: true,
    });
    expect(r.status).toBe(200);
    const row = await ledger.db.email.findUniqueOrThrow({
      where: { id: String(r.json.id) },
    });
    expect(row.isTest).toBe(true);
    expect(row.userId).toBeNull();
    expect(readEmailContent(row).Subject).toBe('[Test] Checking');
    const tab = buyerTabPageSchemas.emails.parse(
      (await call(admin, `admin/buyers/${buyer.userId}/records/emails`)).json,
    );
    expect(tab.items).toHaveLength(0);
  });

  it('refuses unreachable addresses, invoices of other buyers and more than 20 an hour', async () => {
    const bounced = await person('buyer');
    await ledger.db.user.update({
      where: { id: bounced.userId },
      data: { emailStatus: 'bounced' },
    });
    expect(
      (await send(admin, bounced.userId, { subject: 'Hi', message: 'Hello' }))
        .status,
    ).toBe(409);
    const buyer = await person('buyer');
    const other = await person('buyer');
    const theirs = await win(other.userId, 100_000);
    expect(
      (
        await send(admin, buyer.userId, {
          subject: 'Hi',
          message: 'Hello',
          link: { kind: 'invoice', id: theirs.id },
        })
      ).status,
    ).toBe(400);
    for (let i = 0; i < 20; i++)
      expect(
        (await send(admin, buyer.userId, { subject: 'Hi', message: `n${i}` }))
          .status,
      ).toBe(200);
    expect(
      (await send(admin, buyer.userId, { subject: 'Hi', message: 'one more' }))
        .status,
    ).toBe(429);
  });

  it('lets template editors add and change templates, revision-checked', async () => {
    const save = (who: Who, body: Record<string, unknown>) =>
      call(who, 'admin/buyers/email-templates', 'POST', {
        idempotencyKey: randomUUID(),
        ...body,
      });
    expect(
      (await save(support, { name: 'Late pickup', subject: 'S', body: 'x' }))
        .status,
    ).toBe(403);
    const created = await save(admin, {
      name: 'Late pickup',
      subject: 'Your items are still at {{hub}}',
      body: 'Please collect them soon.',
    });
    expect(created.status).toBe(200);
    const row = await ledger.db.emailTemplate.findUniqueOrThrow({
      where: { id: String(created.json.id) },
    });
    expect(
      (await save(admin, { name: 'Ready for pickup', subject: 'D', body: 'D' }))
        .status,
    ).toBe(400);
    const changed = await save(admin, {
      id: row.id,
      expectedRevision: row.revision,
      name: 'Late pickup',
      subject: 'Your items are waiting at {{hub}}',
      body: 'Please collect them this week.',
    });
    expect(changed.status).toBe(200);
    const stale = await save(admin, {
      id: row.id,
      expectedRevision: row.revision,
      name: 'Late pickup',
      subject: 'Old',
      body: 'Old',
    });
    expect(stale.status).toBe(409);
    const removed = await call(
      admin,
      'admin/buyers/email-templates/remove',
      'POST',
      {
        idempotencyKey: randomUUID(),
        id: row.id,
        expectedRevision: row.revision + 1,
      },
    );
    expect(removed.status).toBe(200);
    const names = (
      (await templates(admin)).json.items as { name: string }[]
    ).map((t) => t.name);
    expect(names).not.toContain('Late pickup');
  });

  it('tells open staff screens a buyer changed', async () => {
    const buyer = await person('buyer');
    await call(admin, `admin/buyers/${buyer.userId}/notes`, 'POST', {
      idempotencyKey: randomUUID(),
      body: 'Called about pickup.',
    });
    expect(
      await ledger.db.staffActivityEvent.count({
        where: { kind: 'workspace.changed', entityId: buyer.userId },
      }),
    ).toBe(1);
  });
});

describe('strike reasons and group templates (2026-12-02)', () => {
  let editor: Who;
  beforeAll(async () => {
    editor = await person('admin', 'Tunde Bakare');
  });
  it('lets Fees and rules staff add, rename and remove strike reasons', async () => {
    const save = (body: Record<string, unknown>) =>
      call(editor, 'admin/buyers/strike-reasons', 'POST', {
        idempotencyKey: randomUUID(),
        ...body,
      });
    // Support can read the list for the dialog but not change it.
    expect((await call(support, 'admin/buyers/strike-reasons')).status).toBe(
      200,
    );
    expect(
      (
        await call(support, 'admin/buyers/strike-reasons', 'POST', {
          idempotencyKey: randomUUID(),
          label: 'Rude on the phone',
        })
      ).status,
    ).toBe(403);
    const added = await save({ label: 'Threatened another buyer' });
    expect(added.status).toBe(200);
    const code = String(added.json.id);
    expect(code).toBe('threatened_another_b');
    expect((await save({ label: 'fraud suspicion' })).status).toBe(400);
    const renamed = await save({ code, label: 'Threatened a buyer' });
    expect(renamed.status).toBe(200);
    const buyer = await person('buyer');
    expect(
      (await buyerAction(editor, buyer.userId, 'strike', { reasonCode: code }))
        .status,
    ).toBe(200);
    const removed = await call(
      editor,
      'admin/buyers/strike-reasons/remove',
      'POST',
      {
        idempotencyKey: randomUUID(),
        code,
      },
    );
    expect(removed.status).toBe(200);
    // A removed reason can't be picked again, but old strikes keep it.
    expect(
      (await buyerAction(editor, buyer.userId, 'strike', { reasonCode: code }))
        .status,
    ).toBe(400);
    const strikes = buyerTabPageSchemas.strikes.parse(
      (await call(editor, `admin/buyers/${buyer.userId}/records/strikes`)).json,
    );
    expect(strikes.items[0]).toMatchObject({
      reason: code,
      reasonLabel: 'Threatened a buyer',
    });
    const list = await call(editor, 'admin/buyers/strike-reasons');
    expect(
      (list.json.items as { code: string }[]).map((r) => r.code),
    ).not.toContain(code);
    expect(
      (
        await call(editor, 'admin/buyers/strike-reasons/remove', 'POST', {
          idempotencyKey: randomUUID(),
          code: 'other',
        })
      ).status,
    ).toBe(409);
  });

  it('keeps group email templates apart from one-buyer templates', async () => {
    const created = await call(editor, 'admin/buyers/email-templates', 'POST', {
      idempotencyKey: randomUUID(),
      name: 'New phones tonight',
      subject: '200+ phones go live tonight',
      body: 'Over **200 phones** go live tonight.',
      forGroups: true,
      kind: 'news',
    });
    expect(created.status).toBe(200);
    const group = await call(editor, 'admin/buyers/email-templates?for=group');
    expect(group.json.items).toEqual([
      expect.objectContaining({
        name: 'New phones tonight',
        forGroups: true,
        kind: 'news',
      }),
    ]);
    const single = await call(editor, 'admin/buyers/email-templates');
    expect(
      (single.json.items as { name: string }[]).map((t) => t.name),
    ).not.toContain('New phones tonight');
    // One-buyer templates are always service emails.
    expect(
      (
        await call(editor, 'admin/buyers/email-templates', 'POST', {
          idempotencyKey: randomUUID(),
          name: 'Promo to one buyer',
          subject: 'Deal',
          body: 'Deal',
          kind: 'news',
        })
      ).status,
    ).toBe(400);
  });
});
