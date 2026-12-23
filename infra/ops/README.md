# Server operations scripts

Scripts installed by hand on the production VPS (not deployed by CI). Keep the
copy here in step with the server.

## Log and backup summaries for the staff portal (2026-12-15)

`collect-ops.py` runs every minute as root and writes to
`/var/lib/giddydeal-ops`, which the API container mounts read-only at `/ops`:

- `logs/<Lagos day>.jsonl`: warnings and errors from every container, masked
  and grouped, kept 30 days, at most 300 different messages per service a day;
- `status.json`: backups, off-site copies, the weekly restore test and when
  the script last ran.

The API never gets the Docker socket, the backup folder or systemd. Reading
positions are in `/var/lib/giddydeal-ops-state`. Deploys update the script;
the timer is installed once, as root:

```sh
cd /opt/lotvanta/infra/ops
install -m 644 giddydeal-ops.service giddydeal-ops.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now giddydeal-ops.timer
systemctl start giddydeal-ops.service && ls -l /var/lib/giddydeal-ops
```

Problems: `systemctl status giddydeal-ops` and `journalctl -u giddydeal-ops`.
If it stops, the pages say so after 10 minutes and staff are alerted after
two hours.

## Safe automatic reboot (2026-12-14)

Ubuntu installs security updates daily but does not reboot. `giddydeal-safe-reboot.sh`
runs every night at 03:30 Africa/Lagos and reboots only when
`/var/run/reboot-required` exists and no lot ends between 5 minutes ago and
35 minutes from now. If it cannot read the database it skips. Every decision is
logged: `journalctl -t giddydeal-safe-reboot`.

Install (as root):

```sh
install -m 755 giddydeal-safe-reboot.sh /usr/local/sbin/giddydeal-safe-reboot
cat > /etc/systemd/system/giddydeal-safe-reboot.service <<'UNIT'
[Unit]
Description=Reboot after updates when no auction is ending soon
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/giddydeal-safe-reboot
UNIT
cat > /etc/systemd/system/giddydeal-safe-reboot.timer <<'UNIT'
[Unit]
Description=Nightly safe reboot check, 03:30 Lagos time
[Timer]
OnCalendar=*-*-* 03:30:00 Africa/Lagos
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload && systemctl enable --now giddydeal-safe-reboot.timer
```

## Monitoring (2026-12-14)

- Netdata agent (stable channel, telemetry off), connected to Netdata Cloud.
  Its local dashboard listens on 127.0.0.1:19999 only (`[web] bind to` in
  `/etc/netdata/netdata.conf`); UFW also allows only 80/443.
- UptimeRobot checks the website, API `/health` and staff site from outside.
- Healthchecks.io receives the worker heartbeat (`WORKER_HEARTBEAT_URL`).

## Finding short stalls (2026-12-23)

Three short database stalls (15, 16 and 23 Dec) left only "will retry" lines.
To catch the cause next time:

- The API writes a warning to System logs when it is blocked for a second or
  more, when a request runs over 20 seconds, and when every database
  connection was busy (P2028). Each line lists the longest requests in
  progress (paths only). Deprecation warnings also say where they came from.
- PostgreSQL logs statements over one second and lock waits, without query
  values. Set once on the live database (no restart; kept in the data volume):

```sql
ALTER SYSTEM SET log_min_duration_statement = 1000;
ALTER SYSTEM SET log_lock_waits = on;
ALTER SYSTEM SET log_parameter_max_length = 0;
ALTER SYSTEM SET log_parameter_max_length_on_error = 0;
SELECT pg_reload_conf();
```

These are `LOG:` lines, so System logs does not show them. Read them with
`docker logs lotvanta-postgres-1 | grep -E 'duration:|still waiting'`.
