import { z } from 'zod';
import { imageRules } from './image-rules';
import { lotNumberInputSchema } from './references';
import { databaseValues } from './database-values';
import { koboSchema } from './kobo-schema';
import { lotSchema } from './lot-schema';
import { merchandisingRules } from './merchandising';
import { RELIST_MAX_RETRIES } from './relist-schemas';
import { pageCursorSchema, pageInputSchema } from './page-schemas';
export { pageInputSchema, type PageInput } from './page-schemas';
export const publicLotResultSchema = z
  .object({
    lotId: z.uuid(),
    state: z.enum(['scheduled', 'open', 'closing', 'sold', 'unsold', 'closed']),
    finalPriceKobo: koboSchema.nullable(),
    serverTime: z.iso.datetime(),
  })
  .strict();
export type PublicLotResult = z.infer<typeof publicLotResultSchema>;

export { imageRules };
export const catalogueRules = {
  publicStatuses: ['scheduled', 'open', 'closing', 'closed'],
  browseStatuses: ['scheduled', 'open', 'closing'],
  endingSoonStatuses: ['open', 'closing'],
  editorRoles: ['admin', 'intake'],
} as const;
export const categorySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    parentId: z.uuid().nullable(),
    /** The icon staff chose; unknown ids fall back to a name match. */
    icon: z.string().max(32).optional(),
    activeLotCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export const locationSchema = z
  .object({ id: z.uuid(), name: z.string(), code: z.string() })
  .strict();
export const catalogueImageSchema = z
  .object({
    id: z.uuid(),
    url: z.url(),
    thumbnailUrl: z.url(),
    sortOrder: z.number().int().min(0),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    thumbnailBytes: z
      .number()
      .int()
      .positive()
      .max(imageRules.maxThumbnailBytes),
  })
  .strict();
export const catalogueLotSchema = lotSchema.safeExtend({
  fixedPriceKobo: koboSchema
    .refine((value) => value > 0)
    .nullable()
    .default(null),
  isTopDeal: z.boolean().default(false),
  /** A watch-only draft in Upcoming: date to be announced (2026-11-14). */
  comingSoon: z.boolean().default(false),
  topDealOrder: z
    .number()
    .int()
    .min(0)
    .max(merchandisingRules.maxOrder)
    .default(0),
  bidCount: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime(),
  lotNumber: z.string(),
  retailPriceKobo: koboSchema,
  category: categorySchema,
  location: locationSchema,
  thumbnail: catalogueImageSchema.nullable(),
  secondaryThumbnailUrl: z.url().nullable().optional(),
  priceSource: z.literal('unavailable'),
});
export const catalogueDetailSchema = catalogueLotSchema.safeExtend({
  pickupStorage: z
    .object({ dailyKobo: koboSchema, capKobo: koboSchema })
    .strict()
    .nullable()
    .optional(),
  location: locationSchema
    .extend({ address: z.string().max(1000).optional() })
    .strict(),
  description: z.string(),
  images: z.array(catalogueImageSchema),
  // What staff recorded about the item (owner request 2026-11-14). Item
  // details list only fields marked "show to buyers" that have a value.
  included: z.array(z.string()).default([]),
  defects: z.array(z.string()).default([]),
  brand: z.string().nullable().default(null),
  details: z
    .array(z.object({ name: z.string(), value: z.string() }).strict())
    .default([]),
});
export const pastAuctionSchema = catalogueLotSchema.safeExtend({
  finalPriceKobo: koboSchema,
});
export const pastAuctionPageSchema = z
  .object({
    items: z.array(pastAuctionSchema).max(50),
    nextCursor: z.string().nullable(),
    serverTime: z.iso.datetime(),
  })
  .strict();
const cursor = pageCursorSchema;
const integerQuery = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(koboSchema);
export const pageQuerySchema = z
  .object({
    limit: integerQuery.pipe(z.number().min(1).max(50)).default(50),
    cursor,
  })
  .strict();
/**
 * Upcoming lists accept an optional search word (2026-12-13): the search
 * index holds only open lots, so upcoming items are matched by name, brand
 * or lot number in the database. Blank means no search.
 */
export const upcomingQuerySchema = pageQuerySchema.extend({
  q: z
    .string()
    .trim()
    .max(120)
    .optional()
    .transform((value) => value || undefined),
});
/**
 * Categories may include their icon, only when asked (`icons=1`, the buyer
 * website). Installed apps parse the list strictly, so its default shape
 * must not change (2026-11-29).
 */
export const categoryQuerySchema = pageQuerySchema.extend({
  icons: z.enum(['1']).optional(),
});
const filters = {
  topDeals: z.boolean().optional(),
  categoryId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  endingSoon: z.boolean().optional(),
  minPriceKobo: koboSchema.optional(),
  maxPriceKobo: koboSchema.optional(),
};
const priceRange = (value: { minPriceKobo?: number; maxPriceKobo?: number }) =>
  value.minPriceKobo === undefined ||
  value.maxPriceKobo === undefined ||
  value.minPriceKobo <= value.maxPriceKobo;
export const catalogueListInputSchema = pageInputSchema
  .extend(filters)
  .refine(priceRange, 'Minimum exceeds maximum.');
export const catalogueListQuerySchema = pageQuerySchema
  .extend({
    ...filters,
    topDeals: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    endingSoon: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    minPriceKobo: integerQuery.optional(),
    maxPriceKobo: integerQuery.optional(),
  })
  .refine(priceRange, 'Minimum exceeds maximum.');
export const cataloguePageSchema = z
  .object({
    items: z.array(catalogueLotSchema).max(50),
    nextCursor: z.string().nullable(),
    serverTime: z.iso.datetime(),
  })
  .strict();
export const topDealEditSchema = z
  .object({
    isTopDeal: z.boolean(),
    topDealOrder: z.number().int().min(0).max(merchandisingRules.maxOrder),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
export const topDealAdminQuerySchema = pageQuerySchema
  .extend({
    reference: z.string().trim().min(1).max(40).optional(),
    unsoldOnly: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
  })
  .strict();
export const topDealAdminInputSchema = pageInputSchema
  .extend({
    reference: z.string().trim().min(1).max(40).optional(),
    unsoldOnly: z.boolean().optional(),
  })
  .strict();
export const topDealAdminLotSchema = catalogueLotSchema.safeExtend({
  autoRelistEnabled: z.boolean(),
  // Admin-configurable (Unsold items settings), at most RELIST_MAX_RETRIES.
  autoRelistCount: z.number().int().min(0).max(RELIST_MAX_RETRIES),
  updatedAt: z.iso.datetime(),
});
export const autoRelistEditSchema = z
  .object({
    autoRelistEnabled: z.boolean(),
    expectedUpdatedAt: z.iso.datetime(),
  })
  .strict();
export const topDealAdminPageSchema = z
  .object({
    items: z.array(topDealAdminLotSchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const categoryPageSchema = z
  .object({
    items: z.array(categorySchema).max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const locationPageSchema = z
  .object({
    items: z
      .array(
        locationSchema
          .extend({ address: z.string().max(1000).optional() })
          .strict(),
      )
      .max(50),
    nextCursor: z.string().nullable(),
  })
  .strict();
const draftFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(10_000),
  condition: z.enum(databaseValues.lotConditions),
  retailPriceKobo: koboSchema,
  startPriceKobo: koboSchema.refine((value) => value > 0),
  categoryId: z.uuid(),
  locationId: z.uuid(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
};
// Lot setup (T15e): an optional bin, brand and the category's item details.
// Answers are keyed by the category field key; existing lots keep theirs when
// a category's fields change.
export const lotDetailsSchema = z
  .record(
    z
      .string()
      .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/)
      .max(60),
    z.union([z.string().trim().max(200), z.number().finite(), z.boolean()]),
  )
  .refine((v) => Object.keys(v).length <= 40, 'Too many item details.');
const lotSetupFields = {
  binId: z.uuid().nullable().optional(),
  brandId: z.uuid().nullable().optional(),
  details: lotDetailsSchema.optional(),
};
export const createLotInputSchema = z
  .object({
    ...draftFields,
    ...lotSetupFields,
    /** The batch the item came from; the API refuses a lot without one. */
    batchId: z.uuid().optional(),
    lotNumber: lotNumberInputSchema.optional(),
  })
  .strict()
  .refine(
    (value) => Date.parse(value.endsAt) > Date.parse(value.startsAt),
    'End must follow start.',
  );
export const editLotInputSchema = z
  .object({ ...draftFields, ...lotSetupFields })
  .partial()
  .extend({ expectedUpdatedAt: z.iso.datetime() })
  .strict()
  .refine((value) => Object.keys(value).length > 1, 'Provide an edit.');
export const draftLotSchema = z
  .object({
    id: z.uuid(),
    lotNumber: z.string(),
    ...draftFields,
    binId: z.uuid().nullable(),
    brandId: z.uuid().nullable(),
    details: lotDetailsSchema,
    status: z.literal('draft'),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export const imageUploadInputSchema = z
  .object({
    idempotencyKey: z.uuid(),
    contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    sizeBytes: z.number().int().positive().max(imageRules.maxUploadBytes),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sortOrder: z
      .number()
      .int()
      .min(0)
      .max(imageRules.maxImages - 1),
  })
  .strict();
export const imageUploadSchema = z
  .object({
    uploadId: z.uuid(),
    uploadUrl: z.url(),
    expiresAt: z.iso.datetime(),
    headers: z
      .object({
        'Content-Type': z.string(),
        'x-amz-meta-sha256': z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict();
export type CatalogueListInput = z.input<typeof catalogueListInputSchema>;
export type CatalogueList = z.output<typeof catalogueListInputSchema>;
export type CreateLotInput = z.infer<typeof createLotInputSchema>;
export type EditLotInput = z.infer<typeof editLotInputSchema>;
export type ImageUploadInput = z.infer<typeof imageUploadInputSchema>;
export type CatalogueImage = z.infer<typeof catalogueImageSchema>;
export type CatalogueLot = z.infer<typeof catalogueLotSchema>;
export type CatalogueDetail = z.infer<typeof catalogueDetailSchema>;
export type TopDealEdit = z.infer<typeof topDealEditSchema>;
