#!/bin/sh
# Nightly 03:30 WAT: reboot only when updates need it and no auction ends soon.
set -u
tag=giddydeal-safe-reboot
if [ ! -f /var/run/reboot-required ]; then
  logger -t "$tag" "no reboot required"
  exit 0
fi
pkgs=$(tr '\n' ' ' < /var/run/reboot-required.pkgs 2>/dev/null)
sql="select count(*) from lots where end_at between now() - interval '5 minutes' and now() + interval '35 minutes'"
soon=$(docker exec -e SQL="$sql" lotvanta-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$SQL"' 2>/dev/null)
case "$soon" in
  "" | *[!0-9]*)
    logger -t "$tag" "skipped: could not check auctions"
    exit 0
    ;;
esac
if [ "$soon" -gt 0 ]; then
  logger -t "$tag" "skipped: $soon auction(s) end within 35 minutes; will retry tomorrow"
  exit 0
fi
logger -t "$tag" "rebooting for: $pkgs"
/usr/bin/systemctl reboot
