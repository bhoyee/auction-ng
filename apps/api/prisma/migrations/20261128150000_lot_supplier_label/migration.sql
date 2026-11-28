-- Supplier label (owner request 2026-11-28): the code on the sticker an item
-- arrived with, so warehouse staff can find it. Staff only, never public.
ALTER TABLE "lots" ADD COLUMN "supplier_label" VARCHAR(60);

-- One active lot per label per supplier. Ended, cancelled and deleted lots
-- keep their label for history and pickup; a relist moves the item onto a
-- new active lot.
CREATE UNIQUE INDEX "lots_supplier_label_active_uniq" ON "lots" (
  COALESCE("supplier_id", '00000000-0000-0000-0000-000000000000'::uuid),
  lower("supplier_label")
) WHERE "supplier_label" IS NOT NULL
  AND "deleted_at" IS NULL
  AND "status" IN ('draft', 'scheduled', 'open', 'closing');

-- Staff search by label (lots list, pickup desk).
CREATE INDEX "lots_supplier_label_search_idx" ON "lots" (lower("supplier_label"))
  WHERE "supplier_label" IS NOT NULL;
