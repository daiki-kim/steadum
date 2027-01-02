#!/usr/bin/env bash
# `make prod-local`: build the production image for the native architecture,
# start deploy/production/compose.yaml (caddy + app + db) on this machine, and
# check the release through Caddy:
#   - GET /api/v1/health/live, /health/ready, /version over https://localhost
#   - the app runs as a non-root user without tsx / drizzle-kit in the image,
#     on a read-only root filesystem where only the tmpfs mounts /tmp and
#     .next/cache are writable
#   - hardening (SEC-3): no capabilities in app, NET_BIND_SERVICE only in
#     Caddy, no-new-privileges, limits and log rotation on every container
#   - the server connects as steadum_app, which is not a superuser, cannot
#     run DDL, and the server process does not hold the superuser URL
#   - the app reaches Google's JWKS over HTTPS (egress network; needs internet)
#   - steadum_v1 is the only application database on the new volume and
#     was migrated and seeded
#   - a restart re-runs migrate + seed without changing anything
#   - the restore of docs/deployment.md ("Restore") brings the data back
#     and the app connects as steadum_app again
# Everything (containers, volumes, network) is removed afterwards unless
# PROD_LOCAL_KEEP=1. Never touches production.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
project="steadum-prod-local"
port="${PROD_LOCAL_HTTPS_PORT:-8443}"
release="$(git -C "$root" rev-parse HEAD)"
image="steadum:prod-local"

export STEADUM_IMAGE="$image"
export RELEASE_SHA="$release"
export STEADUM_DOMAIN="localhost"
export ACME_EMAIL="prod-local@example.invalid"
export CADDYFILE_PATH="$root/deploy/caddy/Caddyfile"
POSTGRES_PASSWORD="prod-local-$(openssl rand -hex 12)"
export POSTGRES_PASSWORD
POSTGRES_APP_PASSWORD="$(openssl rand -hex 32)"
export POSTGRES_APP_PASSWORD
export STEADUM_ALLOWED_EMAILS="prod-local@example.invalid"
export GOOGLE_CLIENT_ID="prod-local.apps.googleusercontent.com"
SESSION_SECRET="$(openssl rand -hex 32)"
export SESSION_SECRET
export PROD_LOCAL_HTTPS_PORT="$port"

compose() {
  docker compose -p "$project" \
    -f "$root/deploy/production/compose.yaml" \
    -f "$root/deploy/container/compose.prod-local.yaml" \
    --env-file /dev/null "$@"
}

cleanup() {
  local status=$?
  if [[ $status -ne 0 ]]; then
    echo "prod-local: failed; recent logs:" >&2
    compose logs --tail 80 >&2 || true
  fi
  if [[ -n "${changelog_context:-}" ]]; then rm -rf "$changelog_context"; fi
  if [[ "${PROD_LOCAL_KEEP:-0}" == "1" ]]; then
    echo "prod-local: kept running (https://localhost:$port). Remove with:"
    echo "  docker compose -p $project down -v --remove-orphans"
  else
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  exit $status
}
trap cleanup EXIT

fail() {
  echo "prod-local: FAIL: $*" >&2
  exit 1
}

# Leftovers from an interrupted run would keep the old volume and password.
compose down -v --remove-orphans >/dev/null 2>&1 || true

echo "prod-local: building $image ($(uname -m))"
# The image needs the changelog build context (CHANGELOG-1); an empty
# changelog here, as a dev build has no release notes.
changelog_context="$(mktemp -d)"
printf '[]\n' >"$changelog_context/changelog.json"
docker build --build-context "changelog=$changelog_context" -t "$image" "$root"
rm -rf "$changelog_context"

echo "prod-local: starting caddy + app + db"
compose up -d --wait --wait-timeout 180

get() {
  # Caddy has no healthcheck, so `up --wait` can return before it listens.
  curl --silent --show-error --fail --insecure --max-time 10 --retry 10 --retry-delay 1 --retry-all-errors \
    "https://localhost:$port$1"
}

check_body() {
  local path="$1" expected="$2" body
  body="$(get "$path")" || fail "GET $path did not return 2xx"
  [[ "$body" == "$expected" ]] || fail "GET $path returned $body, expected $expected"
  echo "prod-local: ok GET $path -> $body"
}

check_all() {
  check_body /api/v1/health/live '{"status":"live"}'
  check_body /api/v1/health/ready '{"status":"ready"}'
  check_body /api/v1/version "{\"release\":\"$release\",\"tag\":null}"
}

check_all

headers="$(curl --silent --insecure --head --max-time 10 "https://localhost:$port/api/v1/health/live")"
grep -qi '^strict-transport-security:' <<<"$headers" || fail "Caddy security headers missing"
echo "prod-local: ok security headers from Caddy"

uid="$(compose exec -T app id -u | tr -d '\r')"
[[ "$uid" != "0" ]] || fail "app runs as root"
echo "prod-local: ok app uid=$uid (non-root)"

compose exec -T app sh -c 'test -w /app/.next/cache && test ! -w /app/server.js' \
  || fail "only /app/.next/cache should be writable by the app user"
echo "prod-local: ok .next/cache writable, code read-only"

# Writes: the root filesystem is read-only; the tmpfs mounts take writes.
compose exec -T app sh -c 'touch /app/.next/cache/probe /tmp/probe && rm /app/.next/cache/probe /tmp/probe' \
  || fail "the app cannot write its tmpfs mounts"
if compose exec -T app sh -c 'touch /app/.next/probe 2>/dev/null || touch /home/node/probe 2>/dev/null || touch /probe 2>/dev/null'; then
  fail "the app's root filesystem is writable"
fi
mounts="$(compose exec -T app cat /proc/mounts | tr -d '\r')"
for target in /tmp /app/.next/cache; do
  grep -qE "^tmpfs $target tmpfs " <<<"$mounts" || fail "$target is not a tmpfs"
done
grep -qE '^overlay / overlay ro[, ]' <<<"$mounts" || fail "the root filesystem is not mounted read-only"
# The image optimizer writes .next/cache/images: it must keep working.
curl --silent --fail --insecure --max-time 10 -o /dev/null "https://localhost:$port/_next/image?url=%2Ficon.png&w=64&q=75" \
  || fail "the image optimizer cannot write its cache"
echo "prod-local: ok read-only root; /tmp and .next/cache are tmpfs and writable"

# Hardening of every container (SEC-3), from the running containers.
inspect() { docker inspect --format "$2" "$(compose ps -q "$1")"; }
for service in caddy app db; do
  [[ "$(inspect "$service" '{{json .HostConfig.SecurityOpt}}')" == *'no-new-privileges:true'* ]] \
    || fail "$service runs without no-new-privileges"
  [[ "$(inspect "$service" '{{json .HostConfig.CapDrop}}')" == '["ALL"]' ]] || fail "$service does not drop all capabilities"
  [[ "$(inspect "$service" '{{.HostConfig.Memory}}')" -gt 0 ]] || fail "$service has no memory limit"
  [[ "$(inspect "$service" '{{.HostConfig.PidsLimit}}')" -gt 0 ]] || fail "$service has no pids limit"
  [[ "$(inspect "$service" '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}')" == "json-file 10m 5" ]] \
    || fail "$service logs are not rotated (json-file 10m x 5)"
done
[[ "$(inspect app '{{.HostConfig.ReadonlyRootfs}}')" == true ]] || fail "app root filesystem is not read-only"
[[ "$(inspect caddy '{{json .HostConfig.CapAdd}}')" == '["CAP_NET_BIND_SERVICE"]' || "$(inspect caddy '{{json .HostConfig.CapAdd}}')" == '["NET_BIND_SERVICE"]' ]] \
  || fail "caddy should keep only NET_BIND_SERVICE"
# The kernel's view: the app's processes hold no capability at all.
cap_eff="$(compose exec -T app sh -c "sed -n 's/^CapEff:[[:space:]]*//p' /proc/1/status" | tr -d '\r')"
[[ "$cap_eff" =~ ^0+$ ]] || fail "app holds capabilities (CapEff $cap_eff)"
echo "prod-local: ok no-new-privileges, cap_drop ALL (app CapEff 0), limits and log rotation on caddy, app, db"

# Sign-in fetches Google's JWKS, so the app needs outbound HTTPS (egress network).
compose exec -T app node -e "fetch('https://www.googleapis.com/oauth2/v3/certs').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
  || fail "app cannot reach https://www.googleapis.com (egress)"
echo "prod-local: ok app reaches https://www.googleapis.com/oauth2/v3/certs"

# The start-up step is the self-contained bootstrap.mjs, not a dev toolchain.
compose exec -T app sh -c 'test ! -e /app/node_modules/tsx && test ! -e /app/node_modules/drizzle-kit' \
  || fail "image ships tsx or drizzle-kit"
echo "prod-local: ok no tsx / drizzle-kit in the image"

psql() {
  compose exec -T db psql -U steadum -d "$1" -tAc "$2" | tr -d '\r'
}

databases="$(psql postgres "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres'")"
[[ "$databases" == "steadum_v1" ]] || fail "expected only the database steadum_v1, got '$databases'"
echo "prod-local: ok databases $databases"

# The app's database role (SEC-3): a plain role, the only user of the
# server's connections, able to read but not to run DDL.
app_psql() {
  compose exec -T -e PGPASSWORD="$POSTGRES_APP_PASSWORD" db \
    psql -h 127.0.0.1 -U steadum_app -d steadum_v1 -v ON_ERROR_STOP=1 -tAc "$1" 2>&1 | tr -d '\r'
}
check_app_role() {
  local role users out ddl
  role="$(psql postgres "SELECT rolsuper || '/' || rolcreatedb || '/' || rolcreaterole || '/' || (SELECT count(*) FROM pg_auth_members WHERE member = r.oid) FROM pg_roles r WHERE rolname = 'steadum_app'")"
  [[ "$role" == "false/false/false/0" ]] || fail "steadum_app should be a plain role (super/createdb/createrole/memberships = $role)"
  # The server's connections (after a health check) all use steadum_app.
  users="$(psql postgres "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE datname = 'steadum_v1' AND client_addr IS NOT NULL")"
  [[ "$users" == "steadum_app" ]] || fail "the app's connections use '$users', expected only steadum_app"
  [[ "$(app_psql "SELECT rolsuper FROM pg_roles WHERE rolname = current_user")" == f ]] || fail "steadum_app is a superuser"
  [[ "$(app_psql "SELECT count(*) > 0 FROM exercises")" == t ]] || fail "steadum_app cannot read the catalog"
  for ddl in "CREATE TABLE prod_local_probe (id int)" "DROP TABLE exercises CASCADE" "TRUNCATE exercises CASCADE"; do
    out="$(app_psql "$ddl" || true)"
    grep -q "permission denied\|must be owner" <<<"$out" || fail "steadum_app could run '$ddl': $out"
  done
}
check_app_role
# Only bootstrap holds the superuser URL; the server process does not.
# The server renames itself to "next-server"; `docker exec` itself (and tini,
# PID 1) are given the container's full environment, so only its process counts.
server_pid="$(compose exec -T app pgrep -f '^next-server' | tr -d '\r')"
[[ "$server_pid" =~ ^[0-9]+$ ]] || fail "expected one next-server process, got '$server_pid'"
server_env="$(compose exec -T app sh -c "tr '\\0' '\\n' </proc/$server_pid/environ" | tr -d '\r')"
grep -q '^DATABASE_URL=postgres://steadum_app:' <<<"$server_env" || fail "the server does not run with the app role's DATABASE_URL"
if grep -q '^BOOTSTRAP_DATABASE_URL=' <<<"$server_env"; then fail "the server process holds BOOTSTRAP_DATABASE_URL"; fi
echo "prod-local: ok the server connects as steadum_app (not superuser, no DDL); no superuser URL in its environment"

catalog_query="SELECT (SELECT count(*) FROM drizzle.__drizzle_migrations) || '/' || (SELECT count(*) FROM exercises WHERE owner_id IS NULL) || '/' || (SELECT count(*) FROM foods WHERE owner_id IS NULL)"
before="$(psql steadum_v1 "$catalog_query")"
[[ "$before" =~ ^[1-9][0-9]*/[1-9][0-9]*/[1-9][0-9]*$ ]] || fail "steadum_v1 not migrated and seeded (migrations/exercises/foods = $before)"
echo "prod-local: ok steadum_v1 migrations/exercises/foods = $before"

echo "prod-local: restarting app (bootstrap runs again)"
compose restart app >/dev/null
compose up -d --wait --wait-timeout 180 >/dev/null
app_logs="$(compose logs app)"
grep -q "bootstrap: database steadum_v1 exists" <<<"$app_logs" || fail "second bootstrap did not see the existing database"
[[ "$(grep -c "bootstrap: app role steadum_app ready (DML only)" <<<"$app_logs")" -ge 2 ]] || fail "second bootstrap did not keep the app role current"
if grep -qF -e "$POSTGRES_APP_PASSWORD" -e "$POSTGRES_PASSWORD" <<<"$app_logs"; then
  fail "a database password reached the app's log"
fi
after="$(psql steadum_v1 "$catalog_query")"
[[ "$after" == "$before" ]] || fail "re-run changed the catalog ($before -> $after)"
echo "prod-local: ok re-run is a no-op ($after)"
check_all

# The production restore of docs/deployment.md ("Restore"), as written
# there: dump (as backup-production.sh: --no-owner --no-privileges), stop
# caddy and app, rename steadum_v1 aside, load into a new empty steadum_v1,
# start, and the app serves the restored data as steadum_app again.
echo "prod-local: restore rehearsal (backup-restore.md §5)"
marker="00000000-0000-4000-8000-000000000001"
psql steadum_v1 "INSERT INTO users (id, google_sub) VALUES ('$marker', 'prod-local-restore')" >/dev/null
dump="$(mktemp "${TMPDIR:-/tmp}/steadum-prod-local-dump.XXXXXX")"
compose exec -T db pg_dump -U steadum --format=plain --no-owner --no-privileges --dbname steadum_v1 >"$dump" \
  || fail "pg_dump failed"
compose stop caddy app >/dev/null
compose exec -T db psql -U steadum -d postgres -qv ON_ERROR_STOP=1 \
  -c "ALTER DATABASE steadum_v1 RENAME TO steadum_v1_broken_prodlocal" -c "CREATE DATABASE steadum_v1" >/dev/null \
  || fail "could not move steadum_v1 aside"
compose exec -T db psql -U steadum -d steadum_v1 -v ON_ERROR_STOP=1 --single-transaction --quiet <"$dump" >/dev/null \
  || fail "the dump does not load into an empty steadum_v1"
rm -f "$dump"
compose up -d --wait --wait-timeout 180 >/dev/null
check_all
[[ "$(psql steadum_v1 "SELECT count(*) FROM users WHERE id = '$marker'")" == 1 ]] || fail "the restored steadum_v1 lacks the row written before the dump"
[[ "$(psql steadum_v1 "$catalog_query")" == "$before" ]] || fail "the restored catalog differs"
check_app_role
psql postgres "DROP DATABASE steadum_v1_broken_prodlocal" >/dev/null
echo "prod-local: ok restore: data back, app connects as steadum_app (DML only) after bootstrap re-granted it"

echo "prod-local: all checks passed"
