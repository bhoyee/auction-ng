-- The permissions the requester had when the file was made. A download needs
-- all of them still, because a report's content changes with permissions
-- (full names, expenses, unmasked phones).
ALTER TABLE "report_export_jobs" ADD COLUMN "made_with" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
