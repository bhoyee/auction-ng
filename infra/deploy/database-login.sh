#!/usr/bin/env bash
# Which database login the API uses (docs/specs/database-login.md).
#   database-login.sh status   Show the login in use.
#   database-login.sh on       Make the limited login and move the API to it.
#   database-login.sh off      Move the API back to the owner's login.
# The new API copy starts next to the old one and must be healthy before the
# old one stops, so visitors notice nothing. If it isn't, nothing changes.
set -Eeuo pipefail
APP_DIR=${APP_DIR:-/opt/lotvanta}
MODE=${1:-status}
ENV_FILE=.env.production
cd "$APP_DIR"
APP_VERSION=$(cat .deployed-version)
export APP_VERSION
C=(docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE")
setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r"'; }
in_use() {
  "${C[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select usename, count(*) from pg_stat_activity where datname = current_database() and client_addr is not null group by 1"'
}

# Replaces one line of the settings file; values never appear on a command line.
put() {
  local file
  file=$(mktemp "$APP_DIR/.env.production.XXXXXX")
  chmod 600 "$file"
  grep -v "^$1=" "$ENV_FILE" > "$file" || true
  printf '%s=%s\n' "$1" "$2" >> "$file"
  mv "$file" "$ENV_FILE"
}

replace_api() {
  local old new status=
  mapfile -t old < <("${C[@]}" ps -q api)
  "${C[@]}" up -d --no-build --no-deps --no-recreate --scale "api=$((${#old[@]} + 1))" api
  new=$("${C[@]}" ps -q api | grep -vxF -f <(printf '%s\n' "${old[@]}") | head -n 1 || true)
  for _ in $(seq 1 60); do
    status=$(docker inspect -f '{{.State.Health.Status}}' "$new" 2>/dev/null || echo gone)
    [[ "$status" == healthy || "$status" == unhealthy || "$status" == gone ]] && break
    sleep 3
  done
  if [[ "$status" != healthy ]]; then
    [[ -n "$new" ]] && docker logs --tail 30 "$new" >&2
    [[ -n "$new" ]] && docker rm -f "$new" >/dev/null
    return 1
  fi
  sleep 3
  docker stop -t 30 "${old[@]}" >/dev/null
  docker rm "${old[@]}" >/dev/null
}

if [[ "$MODE" != status ]]; then
  exec 9>/var/lock/lotvanta-deploy.lock
  flock -n 9 || { echo "A deploy is running. Try again when it ends." >&2; exit 1; }
  docker image inspect "lotvanta-app:$APP_VERSION" >/dev/null
  before=$(setting API_DATABASE_URL)
fi

case "$MODE" in
  status) ;;
  on)
    user=$(setting APP_DATABASE_USER)
    [[ -n "$(setting APP_DATABASE_PASSWORD)" ]] || put APP_DATABASE_PASSWORD "$(openssl rand -hex 32)"
    put API_DATABASE_URL "postgresql://${user:-giddydeal_app}:$(setting APP_DATABASE_PASSWORD)@postgres:5432/$(setting POSTGRES_DB)"
    # `migrate` also signs in with the new address, so a mistake stops here.
    if ! "${C[@]}" run --rm --no-deps -T migrate || ! replace_api; then
      put API_DATABASE_URL "$before"
      echo "The login was not switched; the API carries on as before." >&2
      exit 1
    fi
    ;;
  off)
    put API_DATABASE_URL ''
    if ! replace_api; then
      put API_DATABASE_URL "$before"
      echo "The login was not switched; the API carries on as before." >&2
      exit 1
    fi
    ;;
  *)
    echo "Usage: database-login.sh status | on | off" >&2
    exit 2
    ;;
esac
echo "Logins connected over the network, and how many connections each has:"
in_use
