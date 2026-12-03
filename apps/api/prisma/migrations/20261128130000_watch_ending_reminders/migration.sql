-- Ending-soon reminders (2026-11-28, search & retention step 5): about an
-- hour before a watched item ends, buyers who haven't bid get a reminder,
-- once per scheduled run. Buyers can switch reminders off.
ALTER TABLE watchlist ADD COLUMN ending_reminded_version integer;
ALTER TABLE users ADD COLUMN ending_soon_reminders boolean NOT NULL DEFAULT true;
