# Backups

`backup.sh [label]` dumps PostgreSQL, checks the dump can be listed, takes a
Redis snapshot, keeps both for 14 days in `/var/backups/lotvanta` and uploads
the PostgreSQL dump to the private R2 bucket. Redis snapshots stay on the
server. It runs daily at 02:30 Lagos time (`lotvanta-backup.timer`) and before
every deploy (label `pre-deploy`). Any other label counts as manual.

`restore.sh check [dump]` restores the newest backup into a temporary database
and drops it again. It runs on Sundays at 04:00 Lagos time
(`lotvanta-restore-check.timer`).

`restore.sh replace <dump>` replaces the live database. It asks for
confirmation, backs up first and stops the apps while it runs.

Both scripts leave small result files (`<dump>.offsite`,
`last-restore-check.json`) that `infra/ops/collect-ops.py` reads for the staff
page Engineering > Database backups. That page is view only, and staff who can
open it are alerted once a day when a backup, its off-site copy or the weekly
test has a problem.
