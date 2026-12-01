-- One supplier label, one item (owner decision 2026-12-01): codes are now
-- unique across all suppliers, not per supplier. The application also refuses
-- a code used on any ended item (except relists of the same item); this index
-- guards the active lots against two saves racing each other.
DROP INDEX "lots_supplier_label_active_uniq";
CREATE UNIQUE INDEX "lots_supplier_label_active_uniq" ON "lots" (lower("supplier_label"))
  WHERE "supplier_label" IS NOT NULL
    AND "deleted_at" IS NULL
    AND "status" IN ('draft', 'scheduled', 'open', 'closing');
