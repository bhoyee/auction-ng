// Reports part 2 browser fixtures (2026-12-10): batch stock of several ages
// and a year of support tickets, so the Inventory and Support reports have
// something to show. Synthetic data on isolated databases only. Nothing here
// closes a lot, so the Sales mockup numbers are unchanged.
import { randomUUID } from 'node:crypto';
import { supportCategories } from '@auction-ng/shared';
import type { LedgerService } from '../src/ledger/ledger-service';
import { encryptPii, hashPii } from '../src/security/pii';

const DAY = 86_400_000;

export async function seedReportFixtures(
  ledger: LedgerService,
  agents: string[],
) {
  const db = ledger.db;
  const [location] = await db.location.findMany({
    orderBy: { name: 'asc' },
    take: 1,
  });
  const categories = await db.category.findMany({
    where: { parentId: null },
    orderBy: { name: 'asc' },
    take: 4,
  });
  if (!location || !categories.length)
    throw new Error('Seed the report history first.');
  const supplier = await db.supplier.create({
    data: { name: 'Balogun Wholesale', type: 'overseas_pallets' },
  });
  const condition =
    (await db.lot.findFirst({ select: { condition: true } }))?.condition ??
    'new';
  const now = Date.now();
  // Three batches bought 40, 70 and 130 days ago. The default report period
  // (last 12 months) ends with last month, so every age must be over 31 days
  // or the newest batch drops out after the 20th of each month.
  for (const [b, age] of [40, 70, 130].entries()) {
    const cost = 4_000_000_00 + b * 1_500_000_00;
    const batch = await db.batch.create({
      data: {
        name: ['Phone returns', 'Kitchen overstock', 'Mixed pallet'][b] ?? '',
        supplierId: supplier.id,
        locationId: location.id,
        boughtOn: new Date(now - age * DAY),
        status: 'received',
        receivedOn: new Date(now - (age - 3) * DAY),
        itemsExpected: 40,
        itemsReceived: 40,
        costSupplierKobo: BigInt(cost),
      },
    });
    const ids = Array.from({ length: 40 }, () => randomUUID());
    const created = ids.map(
      (_, i) => new Date(now - (age - 2 - (i % 5)) * DAY),
    );
    await db.$executeRaw`
      INSERT INTO lots (id, title, description, condition, retail_price_kobo,
        start_price_kobo, category_id, location_id, start_at, end_at, status,
        batch_id, created_at, updated_at)
      SELECT id, 'Batch item', 'Synthetic batch stock for the Inventory report.',
        ${condition}, 2500000, 50000, category, ${location.id}::uuid,
        now() + interval '30 days', now() + interval '31 days', 'draft',
        ${batch.id}::uuid, created, created
      FROM unnest(${ids}::uuid[], ${ids.map((_, i) => categories[i % categories.length]?.id ?? '')}::uuid[],
        ${created}::timestamptz[]) AS t(id, category, created)`;
    await db.$executeRaw`DELETE FROM search_index_jobs WHERE lot_id = ANY(${ids}::uuid[])`;
    // A few items sold or written off; the rest are still in stock.
    await db.$executeRaw`
      INSERT INTO lot_costs (lot_id, batch_id, unit_cost_kobo, item_state, item_since)
      SELECT id, ${batch.id}::uuid, ${Math.round(cost / 40)}::bigint,
        CASE WHEN n % 7 = 0 THEN 'written_off' WHEN n % 3 = 0 THEN 'sold' ELSE 'unsold' END,
        CASE WHEN n % 7 = 0 OR n % 3 = 0 THEN now() - make_interval(days => (n % 15)::int) ELSE created END
      FROM unnest(${ids}::uuid[], ${created}::timestamptz[]) WITH ORDINALITY AS t(id, created, n)`;
  }

  const email = `report-support-${randomUUID()}@example.test`;
  const buyer = await db.user.create({
    data: {
      name: 'Kelechi Uba',
      emailHash: hashPii(email, 'email'),
      emailCiphertext: encryptPii(email, 'email'),
      emailVerifiedAt: new Date(),
    },
  });
  const topics = ['bidding', 'payments', 'wallet', 'pickup', 'condition'];
  for (let i = 0; i < 90; i++) {
    const created = new Date(now - (i * 4 + 1) * DAY);
    const human = i % 3 !== 0;
    const reply = [3, 6, 9, 14, 25, 40][i % 6] ?? 5;
    await db.supportConversation.create({
      data: {
        number: `SUP-RPT${String(i).padStart(4, '0')}`,
        buyerId: buyer.id,
        createdById: buyer.id,
        createKey: randomUUID(),
        requestHash: '0'.repeat(64),
        subjectCiphertext: encryptPii(
          'Synthetic report ticket',
          'support-text',
        ),
        referenceCiphertext: encryptPii('Synthetic', 'support-text'),
        topic: topics[i % topics.length] ?? 'other',
        mode: human ? 'human' : 'assistant',
        // Assistant chats and most staff chats are solved; the rest are open.
        ...(human && i % 5 === 1
          ? { status: 'in_progress', state: 'open' }
          : {
              status: 'resolved',
              state: 'solved',
              solvedAt: new Date(created.getTime() + DAY),
            }),
        channel: i % 4 === 0 ? 'ticket' : 'live_chat',
        categoryKey: supportCategories[i % supportCategories.length] ?? 'other',
        assigneeId: human ? (agents[i % agents.length] ?? null) : null,
        createdAt: created,
        updatedAt: created,
        lastMessageAt: created,
        handedOverAt: human ? new Date(created.getTime() + 60_000) : null,
        firstRepliedAt: human
          ? new Date(created.getTime() + 60_000 + reply * 60_000)
          : null,
        slaBreachedAt:
          human && reply >= 40
            ? new Date(created.getTime() + 30 * 60_000)
            : null,
        rating: human && i % 2 === 0 ? 3 + (i % 3) : null,
        ratedAt:
          human && i % 2 === 0 ? new Date(created.getTime() + DAY) : null,
      },
    });
  }
}
