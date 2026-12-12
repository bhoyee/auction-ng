import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { hubsOf } from '../auth/staff-access';
import { z } from 'zod';
import {
  activeToggleSchema,
  brandMergeSchema,
  brandPageSchema,
  brandSaveSchema,
  canDeleteBrand,
  canDeleteSupplier,
  conditionListSchema,
  conditionOrderSchema,
  conditionSaveSchema,
  lotSetupDeleteSchema,
  lotSetupListSchema,
  lotSetupOptionsSchema,
  lotSetupSummarySchema,
  supplierBatchesSchema,
  supplierPageSchema,
  supplierSaveSchema,
  binIsFull,
} from '@auction-ng/shared';
import { Prisma } from '../generated/prisma/client';
import type { AuthIdentity } from '../auth/auth-service';
import {
  LotSetupBase,
  blocked,
  fieldError,
  assertFresh,
  deletedNameClash,
  nextUpdatedAt,
  parseInput,
  type Tx,
} from './lot-setup-base';
import { staffAccess } from '../auth/staff-access';
import { decryptPii, encryptPii } from '../security/pii';
import { supplierBatches, supplierTotals } from '../batches/batch-service';
import { supplierPhonePurpose } from '../batches/batch-recalc';
import type { CategoryService } from './category-service';
import { CURRENT_LOT } from './location-service';

const bankSchema = z
  .object({ bankName: z.string(), accountNumber: z.string() })
  .strict();
const cursorSchema = z.object({ name: z.string(), id: z.uuid() }).strict();
function readCursor(cursor?: string) {
  if (!cursor) return undefined;
  try {
    return cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString()),
    );
  } catch {
    throw new BadRequestException('Reload the list and try again.');
  }
}
const writeCursor = (row?: { name: string; id: string }) =>
  row
    ? Buffer.from(JSON.stringify({ name: row.name, id: row.id })).toString(
        'base64url',
      )
    : null;
// Keyset pagination by (name, id) with optional case-insensitive search.
// Suppliers and brands in Deleted items are hidden from every normal list.
const pageWhere = (search?: string, after?: z.infer<typeof cursorSchema>) => ({
  deletedAt: null,
  ...(search
    ? { name: { contains: search, mode: 'insensitive' as const } }
    : {}),
  ...(after
    ? {
        OR: [
          { name: { gt: after.name } },
          { name: after.name, id: { gt: after.id } },
        ],
      }
    : {}),
});

export class CatalogService extends LotSetupBase {
  constructor(
    staff: ConstructorParameters<typeof LotSetupBase>[0],
    private readonly categories: CategoryService,
  ) {
    super(staff);
  }

  async summary(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const { canManage } = await this.reader(tx, who);
      const [categories, locations, conditions, suppliers, brands] =
        await Promise.all([
          tx.category.count({ where: { archivedAt: null } }),
          tx.location.count({ where: { archivedAt: null } }),
          tx.condition.count(),
          tx.supplier.count({ where: { deletedAt: null } }),
          tx.brand.count({ where: { deletedAt: null } }),
        ]);
      return lotSetupSummarySchema.parse({
        categories,
        locations,
        conditions,
        suppliers,
        brands,
        canManage,
      });
    });
  }

  // ---- Conditions ---------------------------------------------------------
  async conditions(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      const { canManage } = await this.reader(tx, who);
      const rows = await tx.condition.findMany({
        orderBy: { sortOrder: 'asc' },
      });
      const counts = await tx.$queryRaw<{ condition: string; n: bigint }[]>`
        SELECT condition, count(*) AS n FROM lots WHERE archived_at IS NULL GROUP BY condition`;
      return conditionListSchema.parse({
        canManage,
        items: rows.map((r) => ({
          id: r.id,
          key: r.key,
          label: r.label,
          meaning: r.meaning,
          colour: r.colour,
          sortOrder: r.sortOrder,
          active: r.active,
          lots: Number(counts.find((c) => c.condition === r.key)?.n ?? 0),
          updatedAt: r.updatedAt.toISOString(),
        })),
      });
    });
  }

  async saveCondition(who: AuthIdentity, input: unknown) {
    const v = parseInput(conditionSaveSchema, input);
    return this.change(who, v, 'condition', 'updated', async (tx) => {
      await tx.$queryRaw`SELECT id FROM conditions WHERE id=${v.id}::uuid FOR UPDATE`;
      const before = await tx.condition.findUnique({ where: { id: v.id } });
      if (!before) throw new NotFoundException();
      assertFresh(before.updatedAt, v.expectedUpdatedAt, 'condition');
      if (
        !v.active &&
        (await tx.condition.count({ where: { active: true } })) <= 1 &&
        before.active
      )
        throw blocked('Keep at least one condition switched on.');
      const after = await tx.condition.update({
        where: { id: v.id },
        data: {
          label: v.label,
          meaning: v.meaning,
          colour: v.colour,
          active: v.active,
          updatedAt: nextUpdatedAt(before.updatedAt),
        },
      });
      return {
        result: { id: v.id, message: `${after.label} saved.` },
        before,
        after,
      };
    });
  }

  async orderConditions(who: AuthIdentity, input: unknown) {
    const v = parseInput(conditionOrderSchema, input);
    return this.change(who, v, 'condition', 'reordered', async (tx) => {
      const rows = await tx.condition.findMany({
        select: { id: true, sortOrder: true },
      });
      if (
        rows.length !== v.ids.length ||
        rows.some((r) => !v.ids.includes(r.id))
      )
        throw blocked('The list changed. Reload and try again.');
      for (const [index, id] of v.ids.entries())
        await tx.condition.update({
          where: { id },
          data: { sortOrder: index + 1, updatedAt: new Date() },
        });
      return {
        result: { id: v.ids[0] ?? '', message: 'New order saved.' },
        before: rows,
        after: v.ids,
      };
    });
  }

  // ---- Suppliers ----------------------------------------------------------
  // Contacts, spend and bank details: suppliers.read (bank: suppliers.bank).
  // Lot setup readers without it (intake, support) can't open suppliers.
  private async supplierAccess(tx: Tx, who: AuthIdentity) {
    const { permissions } = await staffAccess(tx, who.user.id);
    if (
      !permissions.includes('suppliers.read') &&
      !permissions.includes('setup.manage')
    )
      throw new ForbiddenException(
        'Your account does not have permission to view suppliers.',
      );
    await this.staff.actor(
      tx,
      who,
      permissions.includes('suppliers.read')
        ? 'suppliers.read'
        : 'setup.manage',
    );
    return {
      canManage: permissions.includes('setup.manage'),
      canSeeBank: permissions.includes('suppliers.bank'),
      canSeeCosts: permissions.includes('batches.costs'),
      canAddBatch:
        permissions.includes('batches.manage') &&
        permissions.includes('batches.costs'),
    };
  }

  async suppliers(who: AuthIdentity, input: unknown) {
    const q = parseInput(lotSetupListSchema, input);
    return this.db.$transaction(async (tx) => {
      const access = await this.supplierAccess(tx, who);
      const rows = await tx.supplier.findMany({
        where: pageWhere(q.search, readCursor(q.cursor)),
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
        include: { createdBy: { select: { name: true } } },
      });
      const page = rows.slice(0, q.limit);
      const totals = await supplierTotals(
        tx,
        page.map((r) => r.id),
      );
      const categories = await tx.category.findMany({
        where: { archivedAt: null, parentId: null },
        orderBy: { sortOrder: 'asc' },
        take: 200,
        select: { id: true, name: true },
      });
      return supplierPageSchema.parse({
        canManage: access.canManage,
        canSeeBank: access.canSeeBank,
        canAddBatch: access.canAddBatch,
        categories,
        items: page.map((r) => {
          const total = totals.get(r.id);
          const batches = total?.batches ?? 0;
          return {
            id: r.id,
            name: r.name,
            type: r.type,
            contactName: r.contactName,
            phone: r.phoneCiphertext
              ? decryptPii(Buffer.from(r.phoneCiphertext), supplierPhonePurpose)
              : r.phone,
            email: r.email,
            address: r.addressCiphertext
              ? decryptPii(Buffer.from(r.addressCiphertext), 'supplier-address')
              : null,
            bank:
              access.canSeeBank && r.bankCiphertext
                ? bankSchema.parse(
                    JSON.parse(
                      decryptPii(
                        Buffer.from(r.bankCiphertext),
                        'supplier-bank',
                      ),
                    ),
                  )
                : null,
            paymentTerms: r.paymentTerms,
            usualCategoryIds: r.usualCategoryIds,
            notes: r.notes,
            active: r.active,
            batches,
            totalSpentKobo: access.canSeeCosts ? (total?.spentKobo ?? 0) : null,
            gotBackPercent: access.canSeeCosts
              ? (total?.gotBackPercent ?? null)
              : null,
            createdAt: r.createdAt.toISOString(),
            addedBy: r.createdBy?.name ?? null,
            updatedAt: r.updatedAt.toISOString(),
            deleteCheck: canDeleteSupplier({ batches }),
          };
        }),
        nextCursor: rows.length > q.limit ? writeCursor(page.at(-1)) : null,
      });
    });
  }

  async supplierBatches(who: AuthIdentity, id: string, input: unknown) {
    const { cursor } = parseInput(
      z.object({ cursor: z.string().max(400).optional() }).strict(),
      input,
    );
    return this.db.$transaction(async (tx) => {
      const { canSeeCosts } = await this.supplierAccess(tx, who);
      return supplierBatchesSchema.parse(
        await supplierBatches(tx, id, cursor, canSeeCosts),
      );
    });
  }

  async saveSupplier(who: AuthIdentity, input: unknown) {
    const v = parseInput(supplierSaveSchema, input);
    return this.change(
      who,
      v,
      'supplier',
      v.id ? 'updated' : 'created',
      async (tx) => {
        const access = await this.supplierAccess(tx, who);
        if (v.bank && !access.canSeeBank)
          throw blocked('Your role can’t change a supplier’s bank details.');
        let before = null;
        if (v.id) {
          await tx.$queryRaw`SELECT id FROM suppliers WHERE id=${v.id}::uuid FOR UPDATE`;
          before = await tx.supplier.findUnique({ where: { id: v.id } });
          if (!before || before.deletedAt) throw new NotFoundException();
          assertFresh(before.updatedAt, v.expectedUpdatedAt, 'supplier');
        }
        await deletedNameClash(tx, 'supplier', v.name, v.id);
        const usualCategoryIds = [...new Set(v.usualCategoryIds)];
        if (
          usualCategoryIds.length &&
          (await tx.category.count({
            where: { id: { in: usualCategoryIds } },
          })) !== usualCategoryIds.length
        )
          throw fieldError(
            'usualCategoryIds',
            'Pick categories from the list.',
            400,
          );
        const data = {
          name: v.name,
          type: v.type,
          contactName: v.contactName,
          phone: null,
          phoneCiphertext: v.phone
            ? encryptPii(v.phone, supplierPhonePurpose)
            : null,
          email: v.email,
          addressCiphertext: v.address
            ? encryptPii(v.address, 'supplier-address')
            : null,
          ...(v.bank
            ? {
                bankCiphertext: v.bank.accountNumber
                  ? encryptPii(JSON.stringify(v.bank), 'supplier-bank')
                  : null,
              }
            : {}),
          paymentTerms: v.paymentTerms,
          usualCategoryIds,
          notes: v.notes,
          updatedAt: nextUpdatedAt(before?.updatedAt),
        };
        const after = v.id
          ? await tx.supplier.update({ where: { id: v.id }, data })
          : await tx.supplier.create({
              data: { ...data, createdById: who.user.id },
            });
        return {
          result: { id: after.id, message: `${after.name} saved.` },
          before,
          after,
        };
      },
    );
  }

  async supplierActive(who: AuthIdentity, input: unknown) {
    const v = parseInput(activeToggleSchema, input);
    return this.change(
      who,
      v,
      'supplier',
      v.active ? 'activated' : 'deactivated',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM suppliers WHERE id=${v.id}::uuid FOR UPDATE`;
        const before = await tx.supplier.findUnique({ where: { id: v.id } });
        if (!before) throw new NotFoundException();
        assertFresh(before.updatedAt, v.expectedUpdatedAt, 'supplier');
        const after = await tx.supplier.update({
          where: { id: v.id },
          data: {
            active: v.active,
            updatedAt: nextUpdatedAt(before.updatedAt),
          },
        });
        return {
          result: {
            id: v.id,
            message: v.active
              ? `${after.name} is active again.`
              : `${after.name} is paused. It can’t be picked for new batches.`,
          },
          before,
          after,
        };
      },
    );
  }

  async removeSupplier(who: AuthIdentity, input: unknown) {
    const v = parseInput(lotSetupDeleteSchema, input);
    return this.change(who, v, 'supplier', 'deleted', async (tx) => {
      await tx.$queryRaw`SELECT id FROM suppliers WHERE id=${v.id}::uuid FOR UPDATE`;
      const before = await tx.supplier.findUnique({ where: { id: v.id } });
      if (!before || before.deletedAt) throw new NotFoundException();
      assertFresh(before.updatedAt, v.expectedUpdatedAt, 'supplier');
      const check = canDeleteSupplier({
        batches: await tx.batch.count({ where: { supplierId: v.id } }),
      });
      if (!check.allowed) throw blocked(check.reason);
      // Moves to Deleted items; restore or delete permanently from there.
      const after = await tx.supplier.update({
        where: { id: v.id },
        data: {
          deletedAt: new Date(),
          updatedAt: nextUpdatedAt(before.updatedAt),
        },
      });
      return {
        result: { id: v.id, message: `${before.name} moved to Deleted items.` },
        before,
        after,
      };
    });
  }

  // ---- Brands -------------------------------------------------------------
  async brands(who: AuthIdentity, input: unknown) {
    const q = parseInput(lotSetupListSchema, input);
    return this.db.$transaction(async (tx) => {
      const { canManage } = await this.reader(tx, who);
      const rows = await tx.brand.findMany({
        where: pageWhere(q.search, readCursor(q.cursor)),
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: q.limit + 1,
        include: {
          categories: {
            include: { category: { select: { id: true, name: true } } },
          },
        },
      });
      const page = rows.slice(0, q.limit);
      const counts = page.length
        ? await tx.$queryRaw<{ id: string; n: bigint }[]>`
            SELECT brand_id::text AS id, count(*) AS n FROM lots
            WHERE brand_id IN (${Prisma.join(page.map((b) => Prisma.sql`${b.id}::uuid`))})
            GROUP BY brand_id`
        : [];
      return brandPageSchema.parse({
        canManage,
        items: page.map((b) => {
          const lots = Number(counts.find((c) => c.id === b.id)?.n ?? 0);
          return {
            id: b.id,
            name: b.name,
            categories: b.categories
              .map((c) => c.category)
              .sort((x, y) => x.name.localeCompare(y.name)),
            lots,
            updatedAt: b.updatedAt.toISOString(),
            deleteCheck: canDeleteBrand({ lots }),
          };
        }),
        nextCursor: rows.length > q.limit ? writeCursor(page.at(-1)) : null,
      });
    });
  }

  private async brandSnapshot(tx: Tx, id: string) {
    const row = await tx.brand.findUnique({
      where: { id },
      include: { categories: { select: { categoryId: true } } },
    });
    return row
      ? { ...row, categories: row.categories.map((c) => c.categoryId) }
      : null;
  }

  async saveBrand(who: AuthIdentity, input: unknown) {
    const v = parseInput(brandSaveSchema, input);
    return this.change(
      who,
      v,
      'brand',
      v.id ? 'updated' : 'created',
      async (tx) => {
        let before: Awaited<ReturnType<CatalogService['brandSnapshot']>> = null;
        if (v.id) {
          await tx.$queryRaw`SELECT id FROM brands WHERE id=${v.id}::uuid FOR UPDATE`;
          before = await this.brandSnapshot(tx, v.id);
          if (!before || before.deletedAt) throw new NotFoundException();
          assertFresh(before.updatedAt, v.expectedUpdatedAt, 'brand');
        }
        await deletedNameClash(tx, 'brand', v.name, v.id);
        const categories = await tx.category.count({
          where: { id: { in: v.categoryIds }, archivedAt: null },
        });
        if (categories !== new Set(v.categoryIds).size)
          throw new BadRequestException('Pick active categories only.');
        const data = {
          name: v.name,
          updatedAt: nextUpdatedAt(before?.updatedAt),
        };
        const row = v.id
          ? await tx.brand.update({ where: { id: v.id }, data })
          : await tx.brand.create({ data });
        await tx.brandCategory.deleteMany({ where: { brandId: row.id } });
        await tx.brandCategory.createMany({
          data: [...new Set(v.categoryIds)].map((categoryId) => ({
            brandId: row.id,
            categoryId,
          })),
        });
        return {
          result: { id: row.id, message: `${row.name} saved.` },
          before,
          after: await this.brandSnapshot(tx, row.id),
        };
      },
    );
  }

  async mergeBrands(who: AuthIdentity, input: unknown) {
    const v = parseInput(brandMergeSchema, input);
    return this.change(who, v, 'brand', 'merged', async (tx) => {
      await tx.$queryRaw`SELECT id FROM brands WHERE id IN (${v.sourceId}::uuid, ${v.targetId}::uuid) ORDER BY id FOR UPDATE`;
      const [source, target] = await Promise.all([
        this.brandSnapshot(tx, v.sourceId),
        this.brandSnapshot(tx, v.targetId),
      ]);
      if (!source || !target || source.deletedAt || target.deletedAt)
        throw new NotFoundException();
      const moved = await tx.lot.updateMany({
        where: { brandId: v.sourceId },
        data: { brandId: v.targetId },
      });
      await tx.brandCategory.createMany({
        data: source.categories.map((categoryId) => ({
          brandId: v.targetId,
          categoryId,
        })),
        skipDuplicates: true,
      });
      await tx.brand.delete({ where: { id: v.sourceId } });
      await tx.brand.update({
        where: { id: v.targetId },
        data: { updatedAt: nextUpdatedAt(target.updatedAt) },
      });
      return {
        result: {
          id: v.targetId,
          message: `Merged ${source.name} into ${target.name}. ${moved.count.toLocaleString('en-NG')} ${moved.count === 1 ? 'lot was' : 'lots were'} updated.`,
        },
        before: { source, target },
        after: {
          target: await this.brandSnapshot(tx, v.targetId),
          lots: moved.count,
        },
      };
    });
  }

  async removeBrand(who: AuthIdentity, input: unknown) {
    const v = parseInput(lotSetupDeleteSchema, input);
    return this.change(who, v, 'brand', 'deleted', async (tx) => {
      await tx.$queryRaw`SELECT id FROM brands WHERE id=${v.id}::uuid FOR UPDATE`;
      const before = await this.brandSnapshot(tx, v.id);
      if (!before || before.deletedAt) throw new NotFoundException();
      assertFresh(before.updatedAt, v.expectedUpdatedAt, 'brand');
      const check = canDeleteBrand({
        lots: await tx.lot.count({ where: { brandId: v.id } }),
      });
      if (!check.allowed) throw blocked(check.reason);
      const after = await tx.brand.update({
        where: { id: v.id },
        data: {
          deletedAt: new Date(),
          updatedAt: nextUpdatedAt(before.updatedAt),
        },
      });
      return {
        result: { id: v.id, message: `${before.name} moved to Deleted items.` },
        before,
        after,
      };
    });
  }

  // ---- Create lot form ----------------------------------------------------
  async options(who: AuthIdentity) {
    return this.db.$transaction(async (tx) => {
      await this.reader(tx, who, true);
      const categories = await tx.category.findMany({
        where: { archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: 500,
      });
      const names = new Map(categories.map((c) => [c.id, c.name]));
      const items = [];
      for (const c of categories) {
        const effective = await this.categories.effective(tx, c);
        items.push({
          id: c.id,
          parentId: c.parentId,
          name: c.name,
          path: c.parentId
            ? `${names.get(c.parentId) ?? ''} › ${c.name}`
            : c.name,
          ...effective,
        });
      }
      const today = new Date(Date.now() + 3600000).toISOString().slice(0, 10);
      const hubs = hubsOf(tx);
      const locations = await tx.location.findMany({
        where: {
          archivedAt: null,
          status: 'open',
          ...(hubs ? { id: { in: [...hubs] } } : {}),
        },
        orderBy: { name: 'asc' },
        take: 50,
        include: {
          bins: {
            where: { deletedAt: null, acceptsNewLots: true },
            orderBy: { code: 'asc' },
          },
        },
      });
      const binIds = locations.flatMap((l) => l.bins.map((b) => b.id));
      const heldRows = binIds.length
        ? await tx.$queryRaw<{ id: string; n: bigint }[]>`
            SELECT l.bin_id::text AS id, count(*) AS n FROM lots l
            WHERE l.bin_id IN (${Prisma.join(binIds.map((id) => Prisma.sql`${id}::uuid`))})
              AND ${CURRENT_LOT}
            GROUP BY l.bin_id`
        : [];
      const held = new Map(heldRows.map((r) => [r.id, Number(r.n)]));
      const brands = await tx.brand.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
        take: 500,
        include: { categories: { select: { categoryId: true } } },
      });
      const { permissions } = await staffAccess(tx, who.user.id);
      const suppliers = permissions.some((p) =>
        ['inventory.read', 'batches.read', 'suppliers.read'].includes(p),
      )
        ? await tx.supplier.findMany({
            where: { deletedAt: null, active: true },
            orderBy: { name: 'asc' },
            take: 500,
            select: { id: true, name: true },
          })
        : [];
      return lotSetupOptionsSchema.parse({
        categories: items,
        suppliers,
        locations: locations
          .filter(
            (l) => !l.opensOn || l.opensOn.toISOString().slice(0, 10) <= today,
          )
          .map((l) => ({
            id: l.id,
            name: l.name,
            code: l.code,
            binRequiredToPublish: l.binRequiredToPublish,
            bins: l.bins.map((b) => ({
              id: b.id,
              code: b.code,
              full: binIsFull(b.capacity, held.get(b.id) ?? 0),
              held: held.get(b.id) ?? 0,
              capacity: b.capacity,
            })),
          })),
        brands: brands.map((b) => ({
          id: b.id,
          name: b.name,
          categoryIds: b.categories.map((c) => c.categoryId),
        })),
      });
    });
  }
}
