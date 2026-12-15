import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  groupCountSchema,
  isGroupQuietHour,
  type GroupFilters,
} from '@auction-ng/shared';
import { createApi } from '../src/app';
import { EmailGroupService } from '../src/buyers/email-group-service';
import { LedgerService } from '../src/ledger/ledger-service';
import { readEmailContent } from '../src/email/email-service';
import { encryptPii, hashPii } from '../src/security/pii';
import { confirmStaffFixture } from './confirmed-staff';

// Email a group (owner brief, 2026-12-01): who is in the group and who is
// left out, approval by another admin, quiet hours, a fixed group once
// sending starts, and each buyer once.
let app: Awaited<ReturnType<typeof createApi>>;
let base = '';
let ledger: LedgerService;
let groups: EmailGroupService;
type Who = { token: string; device: string; userId: string };
let admin: Who, otherAdmin: Who, support: Who;
let hub = '';
const HOUR = 3_600_000;

beforeAll(async () => {
  const url = process.env.EMAIL_GROUPS_TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== 'test' ||
    !url ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw new Error('Isolated email groups database required.');
  app = await createApi({
    databaseUrl: url,
    mode: 'local',
    origins: ['http://localhost:3301'],
    emailProvider: { async sendCode() {} },
  });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ledger = new LedgerService(url);
  groups = new EmailGroupService(ledger);
  admin = await person('admin', 'Olumide Sanni');
  otherAdmin = await person('admin', 'Ada Okafor');
  support = await person('support', 'Bisi Adeyemi');
  hub = (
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

async function person(
  role: string,
  name = `Test ${role}`,
  extra: {
    marketingOptIn?: boolean;
    status?: string;
    emailStatus?: string;
    hub?: string;
    segment?: string;
  } = {},
): Promise<Who> {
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
      marketingOptIn: extra.marketingOptIn ?? false,
      status: extra.status ?? 'active',
      emailStatus: extra.emailStatus ?? 'ok',
      ...(role === 'buyer'
        ? {}
        : {
            staffCredential: {
              create: { passwordHash: 'synthetic-not-a-login' },
            },
          }),
    },
  });
  if (role === 'buyer')
    await ledger.db.buyerStats.upsert({
      where: { userId: user.id },
      update: {},
      create: {
        userId: user.id,
        lastActiveAt: new Date(),
        lastBidAt: new Date(),
        segment: extra.segment ?? 'regular',
        usualLocationId: extra.hub ?? null,
      },
    });
  await ledger.db.authSession.create({
    data: {
      userId: user.id,
      client: 'web',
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
  return { token, device, userId: user.id };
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

/** A segment unique to one test, so groups don't overlap between tests. */
async function cohort(size: {
  optedIn: number;
  optedOut: number;
  suspended: number;
  bounced: number;
}) {
  const location = (
    await ledger.db.location.create({
      data: {
        code: randomUUID().slice(0, 30),
        name: 'Hub ' + randomUUID().slice(0, 6),
        address: 'Lagos',
        hours: {},
        capacityPerSlot: 20,
      },
    })
  ).id;
  const ids: string[] = [];
  const add = async (n: number, extra: Parameters<typeof person>[2]) => {
    for (let i = 0; i < n; i++)
      ids.push(
        (
          await person('buyer', `Buyer ${i} ${randomUUID().slice(0, 4)}`, {
            hub: location,
            ...extra,
          })
        ).userId,
      );
  };
  await add(size.optedIn, { marketingOptIn: true });
  await add(size.optedOut, { marketingOptIn: false });
  await add(size.suspended, { marketingOptIn: true, status: 'suspended' });
  await add(size.bounced, { marketingOptIn: true, emailStatus: 'bounced' });
  const filters: GroupFilters = { locationId: location };
  return { filters, ids };
}
async function draft(
  who: Who,
  filters: GroupFilters,
  kind: 'news' | 'service',
) {
  const r = await call(who, 'admin/email-groups/campaigns', 'POST', {
    idempotencyKey: randomUUID(),
    kind,
    subject: '200+ phones go live tonight',
    message: 'Over **200 phones** go live tonight, {{firstName}}.',
    lotIds: [],
    button: { label: 'See tonight’s phones', path: '/search?q=phones' },
    filters,
  });
  if (r.status !== 200) throw new Error(r.text);
  return r.json as { id: string; revision: number };
}
async function drain() {
  for (let i = 0; i < 10; i++) {
    const r = await groups.run();
    if (!r.campaigns) break;
  }
}

describe('quiet hours', () => {
  it('blocks 9pm to 7am Lagos time', () => {
    // Lagos is UTC+1.
    expect(isGroupQuietHour(new Date('2026-12-02T19:59:00Z'))).toBe(false); // 8:59pm
    expect(isGroupQuietHour(new Date('2026-12-02T20:00:00Z'))).toBe(true); // 9pm
    expect(isGroupQuietHour(new Date('2026-12-03T05:59:00Z'))).toBe(true); // 6:59am
    expect(isGroupQuietHour(new Date('2026-12-03T06:00:00Z'))).toBe(false); // 7am
  });
});

describe('who gets it', () => {
  it('counts the group and says who is left out and why', async () => {
    const c = await cohort({
      optedIn: 3,
      optedOut: 2,
      suspended: 1,
      bounced: 1,
    });
    const news = groupCountSchema.parse(
      (
        await call(admin, 'admin/email-groups/count', 'POST', {
          filters: c.filters,
          kind: 'news',
        })
      ).json,
    );
    expect(news).toMatchObject({
      matches: 7,
      recipients: 3,
      excluded: { noNews: 2, suspended: 1, notReachable: 1 },
    });
    const service = groupCountSchema.parse(
      (
        await call(admin, 'admin/email-groups/count', 'POST', {
          filters: c.filters,
          kind: 'service',
        })
      ).json,
    );
    expect(service).toMatchObject({
      matches: 7,
      recipients: 5,
      excluded: { noNews: 0, suspended: 1, notReachable: 1 },
    });
    const members = await call(admin, 'admin/email-groups/members', 'POST', {
      filters: c.filters,
      kind: 'news',
    });
    expect((members.json.items as unknown[]).length).toBe(3);
  });

  it('is only for staff who can email groups', async () => {
    expect(
      (
        await call(support, 'admin/email-groups/count', 'POST', {
          filters: {},
          kind: 'service',
        })
      ).status,
    ).toBe(403);
  });
});

describe('sending', () => {
  it('sends each buyer in the group once, fixes the group when it starts, and reports', async () => {
    const c = await cohort({
      optedIn: 2,
      optedOut: 1,
      suspended: 0,
      bounced: 0,
    });
    const d = await draft(admin, c.filters, 'news');
    const submitted = await call(
      admin,
      'admin/email-groups/campaigns/submit',
      'POST',
      {
        id: d.id,
        expectedRevision: d.revision,
      },
    );
    expect(submitted.status).toBe(200);
    expect(
      (await ledger.db.emailCampaign.findUniqueOrThrow({ where: { id: d.id } }))
        .status,
    ).toBe('scheduled');
    await groups.run();
    // Someone who matches after sending started doesn't get it.
    await person('buyer', 'Late Joiner', {
      hub: c.filters.locationId,
      marketingOptIn: true,
    });
    await drain();
    const campaign = await ledger.db.emailCampaign.findUniqueOrThrow({
      where: { id: d.id },
    });
    expect(campaign.status).toBe('sent');
    expect(campaign.recipientCount).toBe(2);
    const emails = await ledger.db.email.findMany({
      where: { campaignId: d.id },
    });
    expect(emails).toHaveLength(2);
    expect(new Set(emails.map((e) => e.userId)).size).toBe(2);
    expect(emails.every((e) => e.kind === 'news')).toBe(true);
    const content = readEmailContent(
      emails[0] as { contentCiphertext: Uint8Array },
    );
    expect(content.HTML).toContain('200 phones');
    expect(content.HTML).toMatch(/unsubscribe/i);
    expect(content.HTML).toContain('/search?q=phones');
    // Running again sends nothing more.
    await drain();
    expect(await ledger.db.email.count({ where: { campaignId: d.id } })).toBe(
      2,
    );
    await ledger.db.email.updateMany({
      where: { campaignId: d.id },
      data: { status: 'delivered', deliveredAt: new Date() },
    });
    const detail = await call(admin, `admin/email-groups/campaigns/${d.id}`);
    expect(detail.json).toMatchObject({
      status: 'sent',
      delivered: 2,
      sent: 2,
    });
    const recipients = await call(
      admin,
      `admin/email-groups/campaigns/${d.id}/recipients`,
    );
    expect((recipients.json.items as unknown[]).length).toBe(2);
  });

  it('needs another admin to approve a big group', async () => {
    await ledger.db.buyerSettings.update({
      where: { id: 1 },
      data: { groupEmailApprovalOver: 1 },
    });
    try {
      const c = await cohort({
        optedIn: 2,
        optedOut: 0,
        suspended: 0,
        bounced: 0,
      });
      const d = await draft(admin, c.filters, 'service');
      const r = await call(
        admin,
        'admin/email-groups/campaigns/submit',
        'POST',
        {
          id: d.id,
          expectedRevision: d.revision,
        },
      );
      expect(r.status).toBe(200);
      let row = await ledger.db.emailCampaign.findUniqueOrThrow({
        where: { id: d.id },
      });
      expect(row.status).toBe('waiting_approval');
      expect(
        await ledger.db.staffActivityEvent.count({
          where: { kind: 'email-group.review', entityId: d.id },
        }),
      ).toBe(1);
      await groups.run();
      expect(await ledger.db.email.count({ where: { campaignId: d.id } })).toBe(
        0,
      );
      const own = await call(
        admin,
        'admin/email-groups/campaigns/decide',
        'POST',
        {
          id: d.id,
          expectedRevision: row.revision,
          decision: 'approve',
          note: 'Looks good',
        },
      );
      expect(own.status).toBe(403);
      const approved = await call(
        otherAdmin,
        'admin/email-groups/campaigns/decide',
        'POST',
        {
          id: d.id,
          expectedRevision: row.revision,
          decision: 'approve',
          note: 'Checked the wording',
        },
      );
      expect(approved.status).toBe(200);
      row = await ledger.db.emailCampaign.findUniqueOrThrow({
        where: { id: d.id },
      });
      expect(row).toMatchObject({
        status: 'scheduled',
        approvedById: otherAdmin.userId,
        approvalNote: 'Checked the wording',
      });
      await drain();
      expect(await ledger.db.email.count({ where: { campaignId: d.id } })).toBe(
        2,
      );
    } finally {
      await ledger.db.buyerSettings.update({
        where: { id: 1 },
        data: { groupEmailApprovalOver: 500 },
      });
    }
  });

  it('refuses quiet hours, waits for a scheduled time and can be cancelled', async () => {
    const c = await cohort({
      optedIn: 1,
      optedOut: 0,
      suspended: 0,
      bounced: 0,
    });
    const d = await draft(admin, c.filters, 'service');
    // Tomorrow at 11pm Lagos (22:00 UTC).
    const night = new Date(Date.now() + 86_400_000);
    night.setUTCHours(22, 0, 0, 0);
    const quiet = await call(
      admin,
      'admin/email-groups/campaigns/submit',
      'POST',
      {
        id: d.id,
        expectedRevision: d.revision,
        scheduledFor: night.toISOString(),
      },
    );
    expect(quiet.status).toBe(400);
    const day = new Date(Date.now() + 86_400_000);
    day.setUTCHours(10, 0, 0, 0);
    const scheduled = await call(
      admin,
      'admin/email-groups/campaigns/submit',
      'POST',
      {
        id: d.id,
        expectedRevision: d.revision,
        scheduledFor: day.toISOString(),
      },
    );
    expect(scheduled.status).toBe(200);
    await drain();
    expect(await ledger.db.email.count({ where: { campaignId: d.id } })).toBe(
      0,
    );
    const row = await ledger.db.emailCampaign.findUniqueOrThrow({
      where: { id: d.id },
    });
    const cancelled = await call(
      admin,
      'admin/email-groups/campaigns/cancel',
      'POST',
      {
        id: d.id,
        expectedRevision: row.revision,
      },
    );
    expect(cancelled.status).toBe(200);
    expect(
      (await ledger.db.emailCampaign.findUniqueOrThrow({ where: { id: d.id } }))
        .status,
    ).toBe('cancelled');
  });

  it('cannot cancel once sending has started', async () => {
    const c = await cohort({
      optedIn: 1,
      optedOut: 0,
      suspended: 0,
      bounced: 0,
    });
    const d = await draft(admin, c.filters, 'service');
    await call(admin, 'admin/email-groups/campaigns/submit', 'POST', {
      id: d.id,
      expectedRevision: d.revision,
    });
    await drain();
    const row = await ledger.db.emailCampaign.findUniqueOrThrow({
      where: { id: d.id },
    });
    const r = await call(admin, 'admin/email-groups/campaigns/cancel', 'POST', {
      id: d.id,
      expectedRevision: row.revision,
    });
    expect(r.status).toBe(409);
  });

  it('searches recent group emails by subject and recipients by name or buyer ID', async () => {
    const c = await cohort({
      optedIn: 3,
      optedOut: 0,
      suspended: 0,
      bounced: 0,
    });
    const d = await draft(admin, c.filters, 'service');
    await call(admin, 'admin/email-groups/campaigns/submit', 'POST', {
      id: d.id,
      expectedRevision: d.revision,
    });
    await drain();
    const unique = 'Lekki hours ' + randomUUID().slice(0, 6);
    await ledger.db.emailCampaign.update({
      where: { id: d.id },
      data: { subject: unique },
    });
    const found = await call(
      admin,
      'admin/email-groups/campaigns?q=' +
        encodeURIComponent(unique.toLowerCase()),
    );
    expect((found.json.items as { id: string }[]).map((r) => r.id)).toEqual([
      d.id,
    ]);
    const none = await call(
      admin,
      'admin/email-groups/campaigns?q=zzzz-nothing',
    );
    expect(none.json.items).toEqual([]);
    // A letters-only name: a search of digits is read as a buyer ID.
    const surname =
      'Okon' +
      randomUUID()
        .replace(/[^a-f]/g, '')
        .slice(0, 6);
    const target = await ledger.db.user.update({
      where: { id: c.ids[0] },
      data: { name: 'Ngozi ' + surname },
      select: { name: true, buyerNumber: true },
    });
    const byName = await call(
      admin,
      `admin/email-groups/campaigns/${d.id}/recipients?q=` +
        encodeURIComponent(surname.toLowerCase()),
    );
    expect((byName.json.items as { id: string }[]).map((r) => r.id)).toEqual([
      c.ids[0],
    ]);
    const byNumber = await call(
      admin,
      `admin/email-groups/campaigns/${d.id}/recipients?q=B-${String(target.buyerNumber)}`,
    );
    expect((byNumber.json.items as { id: string }[]).map((r) => r.id)).toEqual([
      c.ids[0],
    ]);
  });

  it('saves a group by name and lists it', async () => {
    const r = await call(admin, 'admin/email-groups/saved', 'POST', {
      idempotencyKey: randomUUID(),
      name: 'Resellers at Ikeja',
      filters: { segments: ['reseller'], locationId: hub },
    });
    expect(r.status).toBe(200);
    const list = await call(admin, 'admin/email-groups/saved');
    expect(
      (list.json.items as { name: string }[]).map((g) => g.name),
    ).toContain('Resellers at Ikeja');
    const dup = await call(admin, 'admin/email-groups/saved', 'POST', {
      idempotencyKey: randomUUID(),
      name: 'resellers at ikeja',
      filters: {},
    });
    expect(dup.status).toBe(400);
  });
});

describe('approval setting (2026-12-02)', () => {
  let editor: Who;
  beforeAll(async () => {
    editor = await person('admin', 'Tunde Bakare');
  });
  it('lets admins who approve change the limit, with a reason', async () => {
    const current = await call(editor, 'admin/email-groups/settings');
    expect(current.json.approvalOver).toBe(500);
    expect(
      (
        await call(support, 'admin/email-groups/settings', 'POST', {
          approvalOver: 200,
          reason: 'Smaller groups need checks',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(editor, 'admin/email-groups/settings', 'POST', {
          approvalOver: 0,
          reason: 'Smaller groups need checks',
        })
      ).status,
    ).toBe(400);
    const saved = await call(editor, 'admin/email-groups/settings', 'POST', {
      approvalOver: 250,
      reason: 'Smaller groups need checks',
    });
    expect(saved.status).toBe(200);
    const after = await call(editor, 'admin/email-groups/settings');
    expect(after.json).toMatchObject({
      approvalOver: 250,
      updatedBy: 'Tunde Bakare',
    });
    const count = await call(editor, 'admin/email-groups/count', 'POST', {
      filters: {},
      kind: 'service',
    });
    expect(count.json.approvalOver).toBe(250);
    await call(editor, 'admin/email-groups/settings', 'POST', {
      approvalOver: 500,
      reason: 'Back to the default',
    });
  });
});
