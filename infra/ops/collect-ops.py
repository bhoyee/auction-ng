#!/usr/bin/env python3
"""Collects safe summaries for the staff portal's Engineering pages.

Runs on the server as root, every minute (giddydeal-ops.timer). The API has no
Docker, systemd or backup-folder access; it only reads the files written here:

  status.json            backups, restore test and when this last ran
  logs/YYYY-MM-DD.jsonl  warnings and errors, one grouped entry per line

Only warnings and errors are kept, personal data and secrets are masked before
anything is written, and each service is capped per day. Standard library only.
"""
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone

OPS_DIR = os.environ.get("OPS_DIR", "/var/lib/giddydeal-ops")
# Reading positions stay outside the folder the API can see.
STATE_FILE = os.environ.get("OPS_STATE_FILE", "/var/lib/giddydeal-ops-state/state.json")
BACKUP_DIR = os.environ.get("BACKUP_DIR", "/var/backups/lotvanta")
PROJECT = os.environ.get("OPS_COMPOSE_PROJECT", "lotvanta")
# The API container runs as this group; everyone else is kept out.
READER_GID = int(os.environ.get("OPS_READER_GID", "1000"))
DOCKER = json.loads(os.environ.get("OPS_DOCKER", '["docker"]'))
SYSTEMCTL = json.loads(os.environ.get("OPS_SYSTEMCTL", '["systemctl"]'))

KEEP_DAYS = 30  # as systemLogKeepDays in packages/shared
MAX_ENTRIES = 300  # different messages per service per day
MAX_MESSAGE = 800
MAX_STACK_LINES = 8
# Docker rescans whole log files for --since alone (seconds of CPU a minute on
# a busy server), so a resumed read looks at the last lines first.
TAIL_LINES = 3000
UPLOAD_GRACE = timedelta(minutes=30)
LAGOS = timezone(timedelta(hours=1))

SERVICES = ("api", "worker", "realtime", "web", "admin", "postgres", "redis", "meilisearch", "caddy")
NODE_SERVICES = ("api", "worker", "realtime", "web", "admin")

ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
# Known harmless start-up notices.
IGNORE = re.compile(
    r"\.env not found\. Continuing without it"
    r"|\[Sentry\] Channel-based integrations"
    r"|HTTP/[23] skipped because it requires TLS"
)
LOOKS_LIKE_ERROR = re.compile(
    r"\b(\w*error|fail(ed|ure)?|fatal|panic|exception|crash(ed)?|unavailable|unhandled|could not|cannot|"
    r"E(CONN|TIMEDOUT|PIPE|NOTFOUND|ADDR)\w*|ERR_\w+)\b",
    re.I,
)

# Same rules, in the same order, as packages/shared/src/error-report-scrub.ts;
# tests/ops-collector.test.ts checks both against the same samples.
SCRUB = [
    (re.compile(r"(\b[a-z][a-z0-9+.-]*://)[^\s/@]+@", re.I | re.A), r"\1[login]@"),
    (re.compile(r"\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}", re.I | re.A), r"\1 [token]"),
    (re.compile(r"\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}", re.A), "[key]"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", re.A), "[email]"),
    (re.compile(r"(?:\+?234|\b0)[789][01]\d{8}\b", re.A), "[phone]"),
    (re.compile(r"\b(?:\d[ -]?){12,18}\d\b", re.A), "[number]"),
    (re.compile(r"\b\d{11}\b", re.A), "[number]"),
    (re.compile(r"\b\d{6}\b", re.A), "[code]"),
    (re.compile(r"\b[A-Za-z0-9_-]{32,}\b", re.A), "[token]"),
]
# Extra rules for raw server logs.
QUERY = re.compile(r"(\b(?:https?|wss?)://[^\s?\"'<>]+|(?<![\w?])/[\w./:%\[\]-]+)\?[^\s\"'<>)]*")
IPV4 = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])", re.A)
IPV6 = re.compile(
    r"(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6}|::ffff:[\d.]+)(?![\w:])",
    re.I | re.A,
)


def scrub(text):
    for pattern, replacement in SCRUB:
        text = pattern.sub(replacement, text)
    return text


def clean(text):
    text = CONTROL.sub(" ", ANSI.sub("", text))
    text = IPV6.sub("[ip]", IPV4.sub("[ip]", QUERY.sub(r"\1", text)))
    return scrub(text).strip()


def iso(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (moment.microsecond // 1000)


def parse_time(value):
    """Docker's nanosecond timestamps, trimmed to microseconds."""
    match = re.match(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$", value)
    if not match:
        return None
    zone = "+00:00" if match[3] == "Z" else match[3]
    return datetime.fromisoformat("%s.%s%s" % (match[1], (match[2] or "0")[:6].ljust(6, "0"), zone))


def classify(service, stream, line):
    """(level, message, duration ms) for a line worth keeping, else None."""
    text = ANSI.sub("", line).rstrip()
    if not text.strip() or IGNORE.search(text):
        return None
    if service == "caddy":
        return classify_caddy(text)
    if service == "postgres":
        match = re.search(r"\b(WARNING|ERROR|FATAL|PANIC):\s+(.*)$", text)
        # DETAIL, STATEMENT and CONTEXT lines can hold row values; never kept.
        if not match or re.search(r"\b(DETAIL|STATEMENT|CONTEXT|HINT|LOG):", text[: match.start()]):
            return None
        return ("warning" if match[1] == "WARNING" else "error", "%s: %s" % (match[1], match[2]), None)
    if service == "redis":
        match = re.match(r"^\d+:\w .*?\d\d:\d\d:\d\d\.\d+ # (.*)$", text)
        if not match:
            return None
        return ("error" if LOOKS_LIKE_ERROR.search(match[1]) else "warning", match[1], None)
    if service == "meilisearch":
        match = re.match(r"^\S+\s+(WARN|ERROR)\s+(.*)$", text)
        return ("warning" if match[1] == "WARN" else "error", match[2], None) if match else None
    nest = re.match(r"^\[Nest\] \d+\s+- .*?\s(ERROR|WARN|FATAL)\s+(.*)$", text)
    if nest:
        return ("warning" if nest[1] == "WARN" else "error", re.sub(r"\s\+\d+ms$", "", nest[2]), None)
    if stream == "stderr" or text.startswith("\u2a2f"):
        return ("error" if LOOKS_LIKE_ERROR.search(text) else "warning", text, None)
    return None


def classify_caddy(text):
    try:
        entry = json.loads(text)
    except ValueError:
        return None
    if not isinstance(entry, dict):
        return None
    if str(entry.get("logger", "")).startswith("http.log.access"):
        status, request = entry.get("status"), entry.get("request")
        if not isinstance(status, int) or status < 500 or not isinstance(request, dict):
            return None
        # Method, host and path only: no address, headers or query string.
        path = re.split(r"[?#]", str(request.get("uri", "")))[0]
        duration = entry.get("duration")
        return (
            "warning" if status == 503 else "error",
            "%s %s%s answered %d" % (request.get("method", "?"), request.get("host", "?"), path, status),
            round(duration * 1000) if isinstance(duration, (int, float)) else None,
        )
    if entry.get("level") not in ("warn", "error", "fatal", "panic"):
        return None
    message = str(entry.get("msg", ""))
    if entry.get("error"):
        message += ": " + str(entry["error"])
    return ("warning" if entry["level"] == "warn" else "error", message, None)


class Days:
    """Grouped entries per Lagos day, written back only when they change."""

    def __init__(self, folder, now):
        self.folder = folder
        self.oldest = (now.astimezone(LAGOS) - timedelta(days=KEEP_DAYS - 1)).strftime("%Y-%m-%d")
        self.days = {}
        self.changed = set()

    def path(self, day):
        return os.path.join(self.folder, day + ".jsonl")

    def load(self, day):
        if day not in self.days:
            entries = {}
            try:
                with open(self.path(day), encoding="utf-8") as file:
                    for line in file:
                        try:
                            entry = json.loads(line)
                            entries[entry["id"]] = entry
                        except (ValueError, KeyError, TypeError):
                            continue
            except FileNotFoundError:
                pass
            self.days[day] = entries
        return self.days[day]

    def add(self, service, level, message, moment, duration):
        day = moment.astimezone(LAGOS).strftime("%Y-%m-%d")
        if day < self.oldest:
            return
        message = clean(message)[:MAX_MESSAGE]
        if not message:
            return
        entries = self.load(day)
        key = hashlib.sha256("\0".join((day, service, level, message)).encode()).hexdigest()[:16]
        entry = entries.get(key)
        if entry is None and sum(1 for e in entries.values() if e["service"] == service) >= MAX_ENTRIES:
            # The cap is reached: count the rest in one entry.
            level, duration = "warning", None
            message = "More different messages than can be shown today. Check the server logs."
            key = hashlib.sha256("\0".join((day, service, "more")).encode()).hexdigest()[:16]
            entry = entries.get(key)
        at = iso(moment)
        if entry is None:
            entry = entries[key] = {
                "id": key, "service": service, "level": level, "message": message,
                "count": 0, "firstAt": at, "lastAt": at,
            }
        entry["count"] += 1
        entry["firstAt"] = min(entry["firstAt"], at)
        entry["lastAt"] = max(entry["lastAt"], at)
        if duration is not None:
            entry["slowestMs"] = max(entry.get("slowestMs", 0), duration)
        self.changed.add(day)

    def save(self):
        for day in self.changed:
            rows = sorted(self.days[day].values(), key=lambda e: e["lastAt"])
            write_atomic(self.path(day), "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
        for path in glob.glob(os.path.join(self.folder, "????-??-??.jsonl")):
            if os.path.basename(path)[:10] < self.oldest:
                os.remove(path)


def secure(path, mode):
    os.chmod(path, mode)
    if hasattr(os, "chown") and os.geteuid() == 0:
        os.chown(path, 0, READER_GID)


def write_atomic(path, text, mode=0o640):
    handle, temporary = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".new-")
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as file:
            file.write(text)
        secure(temporary, mode)
        os.replace(temporary, path)
    except BaseException:
        if os.path.exists(temporary):
            os.remove(temporary)
        raise


def read_json(path):
    try:
        with open(path, encoding="utf-8") as file:
            value = json.load(file)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def run(command, timeout=30):
    return subprocess.run(
        command, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout, check=True
    ).stdout


def containers():
    output = run(DOCKER + [
        "ps", "-a", "--no-trunc", "--filter", "label=com.docker.compose.project=" + PROJECT,
        "--format", '{{.ID}} {{.Label "com.docker.compose.service"}}',
    ])
    found = []
    for line in output.splitlines():
        parts = line.split()
        # Names change on each deploy; the Compose service label does not.
        if len(parts) == 2 and parts[1] in SERVICES:
            found.append((parts[0], parts[1]))
    return found


def count_lines(file):
    file.seek(0)
    return sum(1 for _ in file)


def read_container(container, service, since, after, days):
    """Adds new entries and returns the newest timestamp seen."""
    command = DOCKER + ["logs", "--timestamps"] + (["--since", since] if since else [])
    newest = after
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        tail = ["--tail", str(TAIL_LINES)] if after else []
        subprocess.run(command + tail + [container], stdout=out, stderr=err, timeout=240, check=True)
        if tail and count_lines(out) + count_lines(err) >= TAIL_LINES:
            # More than that since last time: read everything, miss nothing.
            for file in (out, err):
                file.seek(0)
                file.truncate()
            subprocess.run(command + [container], stdout=out, stderr=err, timeout=240, check=True)
        for stream, file in (("stdout", out), ("stderr", err)):
            file.seek(0)
            pending, stack = None, 0
            for raw in file:
                stamp, _, line = raw.decode("utf-8", "replace").rstrip("\r\n").partition(" ")
                moment = parse_time(stamp)
                # Docker's fixed-width UTC timestamps compare as text.
                if moment is None or (after and stamp <= after):
                    continue
                newest = max(newest or "", stamp)
                plain = ANSI.sub("", line)
                if pending and service in NODE_SERVICES and re.match(r"^(\s+\S|[}\])]+[,;]?\s*$)", plain):
                    # A stack trace or object belongs to the line above it.
                    if stack < MAX_STACK_LINES:
                        pending[1] += "\n" + plain.rstrip()
                        stack += 1
                    continue
                if pending:
                    days.add(service, *pending)
                kept = classify(service, stream, line)
                pending, stack = ([kept[0], kept[1], moment, kept[2]], 0) if kept else (None, 0)
            if pending:
                days.add(service, *pending)
    return newest


def collect_logs(state, now):
    folder = os.path.join(OPS_DIR, "logs")
    os.makedirs(folder, exist_ok=True)
    secure(folder, 0o750)
    days = Days(folder, now)
    previous = state.get("containers") if isinstance(state.get("containers"), dict) else None
    positions, failed = {}, []
    for container, service in containers():
        after = (previous or {}).get(container)
        # First run ever: the last day only. A new container: from its start.
        since = after or (iso(now - timedelta(days=1)) if previous is None else None)
        try:
            positions[container] = read_container(container, service, since, after, days) or after
        except (subprocess.SubprocessError, OSError) as error:
            print("Could not read %s logs: %s" % (service, type(error).__name__), file=sys.stderr)
            positions[container] = after
            failed.append(service)
    days.save()
    # Saved only after the entries, so a crash repeats lines, never loses them.
    state["containers"] = positions
    return failed


def unit(name, *properties):
    """Systemd values, or nothing when systemd cannot answer."""
    try:
        output = run(SYSTEMCTL + ["show", name] + ["--property=" + p for p in properties])
    except (subprocess.SubprocessError, OSError):
        return {}
    return dict(line.split("=", 1) for line in output.splitlines() if "=" in line)


def systemd_time(value):
    match = re.search(r"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) UTC$", value or "")
    return iso(datetime.fromisoformat(match[1] + "+00:00")) if match else None


def collect_backups(now):
    items, used = [], 0
    for path in glob.glob(os.path.join(BACKUP_DIR, "*")):
        try:
            size = os.path.getsize(path)
        except OSError:
            continue
        used += size
        match = re.match(r"^postgres-(\d{8}T\d{6}Z)-([A-Za-z0-9_-]{1,40})\.dump$", os.path.basename(path))
        if not match:
            continue
        at = datetime.strptime(match[1], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
        offsite = "unknown"
        try:
            with open(path + ".offsite", encoding="utf-8") as file:
                offsite = file.read(20).strip()
        except OSError:
            pass
        if offsite not in ("yes", "off", "pending"):
            offsite = "unknown"
        if offsite == "pending" and now - at > UPLOAD_GRACE:
            offsite = "failed"
        items.append({
            "id": match[1] + "-" + match[2], "at": iso(at), "label": match[2], "bytes": size,
            "checksum": os.path.exists(path + ".sha256"), "offsite": offsite,
        })
    items.sort(key=lambda i: i["id"], reverse=True)
    restore = read_json(os.path.join(BACKUP_DIR, "last-restore-check.json"))
    result = unit("lotvanta-backup.service", "Result", "ActiveState")
    return {
        "usedBytes": used,
        "lastRunFailed": result.get("Result", "success") != "success",
        "running": result.get("ActiveState") == "activating",
        "nextDailyAt": systemd_time(unit("lotvanta-backup.timer", "NextElapseUSecRealtime").get("NextElapseUSecRealtime")),
        "restoreTest": {
            "at": restore["at"], "ok": restore["ok"], "backup": str(restore.get("backup", ""))[:120],
        } if isinstance(restore.get("at"), str) and isinstance(restore.get("ok"), bool) else None,
        "nextRestoreTestAt": systemd_time(
            unit("lotvanta-restore-check.timer", "NextElapseUSecRealtime").get("NextElapseUSecRealtime")
        ),
        "items": items[:500],
    }


def main():
    now = datetime.now(timezone.utc)
    os.makedirs(OPS_DIR, exist_ok=True)
    secure(OPS_DIR, 0o750)
    os.makedirs(os.path.dirname(STATE_FILE), mode=0o700, exist_ok=True)
    state = read_json(STATE_FILE)
    logs_ok, unread = True, []
    try:
        unread = collect_logs(state, now)
        write_atomic(STATE_FILE, json.dumps(state), 0o600)
    except (subprocess.SubprocessError, OSError) as error:
        # Docker being down must not hide the backup status.
        print("Could not collect logs: %s" % type(error).__name__, file=sys.stderr)
        logs_ok = False
    write_atomic(os.path.join(OPS_DIR, "status.json"), json.dumps({
        "version": 1,
        "collectedAt": iso(now),
        "logsOk": logs_ok and not unread,
        "backups": collect_backups(now),
    }))
    return 0 if logs_ok else 1


if __name__ == "__main__":
    sys.exit(main())
