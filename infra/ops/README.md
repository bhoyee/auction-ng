# Server operations scripts

Scripts installed by hand on the production VPS (not deployed by CI). Keep the
copy here in step with the server.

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
