import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { LedgerService } from '../src/ledger/ledger-service';
import { BuyerService } from '../src/buyers/buyer-service';
import { NotificationService } from '../src/closing/notification-service';
import {
  enqueueWatchEndingReminders,
  watchEndingItems,
  watchEndingMailSchema,
} from '../src/closing/watch-ending';
import { watchEndingEmail } from '../src/closing/watch-ending-email';
import { decryptPii, encryptPii, hashPii } from '../src/security/pii';

let ledger: LedgerService;
let buyers: BuyerService;
let categoryId: string;
let locationId: string;
const MIN = 60_000;

beforeAll(async () => {
  const url = process.env.WATCH_ENDING_TEST_DATABASE_URL;
  if (
    !url ||
    process.env.NODE_ENV !== 'test' ||
    !/^\/auction_ng_test_[a-f0-9]{16}$/.test(new URL(url).pathname)
  )
    throw Error('Isolated test database required');
  ledger = new LedgerService(url);
  buyers = new BuyerService(url);
  categoryId = (
    await ledger.db.category.create({
      data: { name: `Ending ${randomUUID().slice(0, 8)}`, slug: randomUUID() },
    })
  ).id;
  locationId = (
    await ledger.db.location.create({
      data: {
        name: `Ikeja ${randomUUID().slice(0, 8)}`,
        code: randomUUID().slice(0, 30),
        address: 'Synthetic test address',
        hours: {},
        capacityPerSlot: 20,
      },
    })
  ).id;
});
afterAll(async () => {
  await ledger?.db.$disconnect();
  await buyers?.db.$disconnect();
});
// Each test checks only its own buyers; earlier pending mail is set aside.
beforeEach(async () => {
  await ledger.db.notification.updateMany({
    where: { status: 'pending' },
    data: { status: 'failed' },
  });
});

async function buyer(options: { verified?: boolean; name?: string } = {}) {
  const email = `${randomUUID()}@example.test`;
  const user = await ledger.db.user.create({
    data: {
      name: options.name ?? 'Tunde Bakare',
      emailCiphertext: encryptPii(email, 'email'),
      emailHash: hashPii(email, 'email'),
      emailVerifiedAt: options.verified === false ? null : new Date(),
    },
  });
  return { id: user.id, email };
}
async function lot(
  title: string,
  endsInMs: number,
  options: { paused?: boolean; scheduleVersion?: number } = {},
) {
  return ledger.db.lot.create({
    data: {
      title,
      description: 'Test fixture',
      condition: 'open_box',
      retailPriceKobo: 900000n,
      startPriceKobo: 50000n,
      startAt: new Date(Date.now() - 3 * 60 * MIN),
      endAt: new Date(Date.now() + endsInMs),
      categoryId,
      locationId,
      status: 'open',
      scheduleVersion: options.scheduleVersion ?? 1,
      ...(options.paused ? { pausedAt: new Date() } : {}),
    },
  });
}
/** Watched long enough ago to be before the one-hour mark. */
async function watch(userId: string, lotId: string, agoMs = 3 * 60 * MIN) {
  await ledger.db.watchlist.create({
    data: { userId, lotId, createdAt: new Date(Date.now() - agoMs) },
  });
}
const notices = (userId: string, template: string) =>
  ledger.db.notification.findMany({
    where: { userId, template },
    orderBy: { createdAt: 'asc' },
  });
const message = (row: { payloadCiphertext: Uint8Array }) =>
  JSON.parse(decryptPii(Buffer.from(row.payloadCiphertext), 'notification'))
    .message as unknown;

describe('ending-soon reminders', () => {
  it('reminds once per item run: one bell notice per item and one combined email', async () => {
    const who = await buyer();
    const a = await lot('Samsung TV', 30 * MIN);
    const b = await lot('Standing fan', 50 * MIN);
    await watch(who.id, a.id);
    await watch(who.id, b.id);
    await enqueueWatchEndingReminders(ledger.db);
    await enqueueWatchEndingReminders(ledger.db);
    expect(await notices(who.id, 'watch-ending-item-v1')).toHaveLength(2);
    const mails = await notices(who.id, 'watch-ending-v1');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.status).toBe('pending');
    expect(watchEndingMailSchema.parse(message(mails[0] as never))).toEqual({
      lotIds: [a.id, b.id],
      total: 2,
    });
    const feed = await buyers.notifications(who.id, 10);
    expect(feed.items.map((item) => item.href).sort()).toEqual(
      [`/lots/${a.id}`, `/lots/${b.id}`].sort(),
    );
    expect(feed.items[0]?.title).toBe(
      'An item you watched ends in about an hour. Bid now if you want it',
    );
  });

  it('skips items bid on, paused, ending too soon, watched late, unverified buyers and switched-off reminders', async () => {
    const who = await buyer();
    const late = await buyer();
    const unverified = await buyer({ verified: false });
    const off = await buyer();
    await buyers.setReminders(off.id, false);
    const bidOn = await lot('Bid on', 30 * MIN);
    const paused = await lot('Paused', 30 * MIN, { paused: true });
    const tooSoon = await lot('Too soon', 4 * MIN);
    const notYet = await lot('Not yet', 90 * MIN);
    const fresh = await lot('Watched late', 30 * MIN);
    for (const item of [bidOn, paused, tooSoon, notYet])
      await watch(who.id, item.id);
    await watch(late.id, fresh.id, 10 * MIN);
    await watch(unverified.id, fresh.id);
    await watch(off.id, fresh.id);
    await ledger.db.bid.create({
      data: {
        lotId: bidOn.id,
        userId: who.id,
        amountKobo: 60000n,
        maxKobo: 60000n,
        idempotencyKey: randomUUID(),
      },
    });
    await enqueueWatchEndingReminders(ledger.db);
    for (const id of [who.id, late.id, unverified.id, off.id])
      expect(
        await ledger.db.notification.count({
          where: { userId: id, template: { startsWith: 'watch-ending' } },
        }),
      ).toBe(0);
    expect(await buyers.reminders(off.id)).toEqual({ endingSoon: false });
  });

  it('does not repeat after a soft-close extension, but reminds again for a new run', async () => {
    const who = await buyer();
    const item = await lot('Blender', 30 * MIN);
    await watch(who.id, item.id);
    await enqueueWatchEndingReminders(ledger.db);
    // Late bid extends the end: same run, no second reminder.
    await ledger.db.lot.update({
      where: { id: item.id },
      data: { endAt: new Date(Date.now() + 40 * MIN) },
    });
    await enqueueWatchEndingReminders(ledger.db);
    expect(await notices(who.id, 'watch-ending-item-v1')).toHaveLength(1);
    // Relisted: a new scheduled run gets its own reminder.
    await ledger.db.lot.update({
      where: { id: item.id },
      data: { scheduleVersion: 2 },
    });
    await enqueueWatchEndingReminders(ledger.db);
    expect(await notices(who.id, 'watch-ending-item-v1')).toHaveLength(2);
  });
});

describe('sending', () => {
  it('sends one email, leaves out items bid on since, and sends nothing when none are left', async () => {
    const who = await buyer({ name: 'Ngozi Okafor' });
    const keep = await lot('<b>Microwave</b> {{manageUrl}}', 30 * MIN);
    const gone = await lot('Toaster', 35 * MIN);
    await watch(who.id, keep.id);
    await watch(who.id, gone.id);
    await enqueueWatchEndingReminders(ledger.db);
    await ledger.db.bid.create({
      data: {
        lotId: gone.id,
        userId: who.id,
        amountKobo: 60000n,
        maxKobo: 60000n,
        idempotencyKey: randomUUID(),
      },
    });
    const sent: { to: string; Subject: string; HTML: string }[] = [];
    const service = new NotificationService(
      ledger,
      {
        async send(to: string, mail: { Subject: string; HTML: string }) {
          sent.push({ to, ...mail });
        },
      } as never,
      { savedSearchesEnabled: false },
    );
    await service.deliver();
    await service.deliver();
    const mine = sent.filter((m) => m.to === who.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.Subject).toBe(
      'Ending soon: an item you watched — GiddyDeal',
    );
    expect(mine[0]?.HTML).toContain('Hi Ngozi,');
    expect(mine[0]?.HTML).toContain(
      '&lt;b&gt;Microwave&lt;/b&gt; {{manageUrl}}',
    );
    expect(mine[0]?.HTML).not.toContain('Toaster');
    expect(mine[0]?.HTML).toContain('/watchlist');
    // Nothing left: the email is marked failed, not sent.
    const other = await buyer();
    const only = await lot('Kettle', 30 * MIN);
    await watch(other.id, only.id);
    await enqueueWatchEndingReminders(ledger.db);
    await buyers.setReminders(other.id, false);
    await service.deliver();
    expect(sent.filter((m) => m.to === other.email)).toHaveLength(0);
    expect((await notices(other.id, 'watch-ending-v1'))[0]?.status).toBe(
      'failed',
    );
  });

  it('renders without a photo and lists items in closing order', async () => {
    const who = await buyer();
    const first = await lot('Iron', 20 * MIN);
    const second = await lot('Rice cooker', 40 * MIN);
    await ledger.db.lotImage.create({
      data: {
        lotId: second.id,
        url: 'https://images.example.test/cooker.webp',
        sortOrder: 0,
      },
    });
    await watch(who.id, first.id);
    await watch(who.id, second.id);
    const found = await ledger.db.$transaction((tx) =>
      watchEndingItems(tx, who.id, {
        lotIds: [second.id, first.id],
        total: 2,
      }),
    );
    expect(found.items.map((i) => i.id)).toEqual([first.id, second.id]);
    const mail = watchEndingEmail(found.items, 'Tunde Bakare');
    expect(mail?.Subject).toBe('Ending soon: 2 items you watched — GiddyDeal');
    expect(mail?.HTML).toContain('https://images.example.test/cooker.webp');
    expect(mail?.HTML.match(/<img src="https:\/\/images/g)).toHaveLength(1);
    expect(mail?.Text).toContain('Bid now:');
    expect(watchEndingEmail([], 'Tunde')).toBeNull();
  });
});
