# Deleted items: automatic removal

Owner-approved 2026-12-12 (staff and roles plan, part 5b).

Deleting is a soft delete. A deleted item can be restored for **30 or 60 days**; after that the nightly clean-up removes it permanently. Admins can still remove an item permanently straight away, as before.

## What it covers

| Kind                       | Deleted when              | Removal path reused                                                                                     |
| -------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| Lots                       | `lots.deleted_at`         | `LotsAdminService.purgeOne` (kept if bids, pre-bids, invoices, purchases, settlements or relists exist) |
| Categories, pickup centres | `archived_at`             | `TrashService.removeDeleted` (kept if lots, child categories, pickup history or assigned staff)         |
| Bins, suppliers, brands    | `deleted_at`              | `TrashService.removeDeleted` (kept if lots or batches link to them)                                     |
| Archived roles             | `staff_roles.archived_at` | `StaffAdminService.removeExpiredRole` (built-in roles and roles someone holds are never removed)        |
| Inventory batches          | `batches.deleted_at`      | Existing hourly batch clean-up, now reading the same setting                                            |

Not covered: buyer and staff accounts (they stay deactivated because audit history names them) and items taken off Unsold review (the lot keeps its sale record).

## Setting

`record_retention` holds one row: `purge_after_days` is 30 (default) or 60. `GET /staff/record-retention` is readable by staff who see deleted items; `POST` needs `records.purge` (admin only unless an admin delegates it), a reason, the current revision and an idempotency key. Changes are audited as `records.retention_updated`. Switching from 60 to 30 shows how many deleted items are already 30 days old.

## Clean-up

The worker calls `POST /internal/records/purge-expired` at 02:00 Africa/Lagos with the private maintenance token. For each kind it pages through items deleted on or before `now − days`, oldest first. Each item runs in its own transaction with a row lock (`FOR UPDATE SKIP LOCKED` for lots and roles), re-checks that it is still deleted and past its date, then calls the kind's own removal path. Items with history stay and are counted as kept; they are re-checked on later runs. Each removal writes an audit row with no actor and `{ automatic: true, afterDays }`. The job is safe to repeat.

Staff see "Removed permanently on …" under each deleted lot and each Lot setup deleted item.
