#!/usr/bin/env bash
# `make release-rehearsal`: run the real release path against a fake
# "production host" on this machine. Never touches production or GHCR.
#
#   registry  a local registry (127.0.0.1:$REHEARSAL_REGISTRY_PORT) stands in
#             for GHCR; images are built for the native platform
#   host      a temporary directory stands in for /opt/steadum; ssh and scp
#             run locally (tests/unit/release/fakes), sudo/systemd and the S3
#             upload are recorded but not performed
#   stack     compose project steadum-release-rehearsal, Caddy on
#             https://localhost:8443 (an overlay keeps every port on loopback)
#
# Scenario, all from HEAD (commit first; uncommitted changes are not used).
# Production starts on an empty steadum_v1 on a new db volume and never goes
# back to the legacy app (REL-1, REL-2):
#   0. the host runs the pre-rebuild stack: legacy-v1's compose.yaml,
#      Caddyfile and an .env without STEADUM_IMAGE; the legacy app is a
#      stub answering health and RELEASE on 8080, with a marker row in the
#      legacy `steadum` database
#   1. release.sh before the cutover is refused: nothing changes, the legacy
#      stack stays live with its data
#   2. the cutover script of docs/deployment.md: containers and networks
#      removed, the db volume removed (the legacy data is gone), the Caddy
#      volumes kept
#   3. first deploy with an image that never becomes healthy: no backup
#      (fresh host), NOT rolled back to the legacy stack
#   4. release.sh: new stack live through Caddy on an empty steadum_v1
#      (catalog seeded, no users), the only database on the volume; the
#      cutover script, run again, refuses and changes nothing
#   5. release.sh again: steadum_v1 backed up first (real pg_dump), no
#      network change, rollback snapshot = step 4's release
#   6. an unhealthy image on the new stack: rolled back to step 5's release
#   7. restore-backup.sh loads the backup into a disposable database on the
#      local dev Postgres (`make db`) with the same contents
# After steps 4, 5 and 6 the app must connect as steadum_app (created by
# bootstrap), which is not a superuser and cannot run DDL, and every
# container must run hardened (SEC-3).
# Everything is removed afterwards unless REHEARSAL_KEEP=1.
set -euo pipefail

source_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
registry_port="${REHEARSAL_REGISTRY_PORT:-5055}"
registry_name="steadum-rehearsal-registry"
export COMPOSE_PROJECT_NAME="steadum-release-rehearsal"
export COMPOSE_FILE="compose.yaml:compose.rehearsal.yaml"
export PROD_LOCAL_HTTPS_PORT="${REHEARSAL_HTTPS_PORT:-8443}"
export CADDY_HTTPS_PORT="$PROD_LOCAL_HTTPS_PORT"
export DEPLOY_WAIT_TIMEOUT="${REHEARSAL_WAIT_TIMEOUT:-240}"
dev_db_container="${REHEARSAL_DEV_DB_CONTAINER:-steadum-db-1}"

work="$(mktemp -d "${TMPDIR:-/tmp}/steadum-rehearsal.XXXXXX")"
src="$work/src"
host="$work/host"
shims="$work/bin"
calls="$work/calls.log"
restore_dbs=()

say() { printf 'rehearsal: %s\n' "$*"; }
fail() {
  printf 'rehearsal: FAIL: %s\n' "$*" >&2
  exit 1
}

compose() { (cd "$host" && docker compose "$@"); }

# Remove every container, network and volume of the rehearsal project by
# label (whatever compose.yaml is on disk, even half-deployed), and the
# registry.
remove_stack() {
  local label="label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
  docker ps -aq --filter "$label" | xargs docker rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter "$label" | xargs docker network rm >/dev/null 2>&1 || true
  docker volume ls -q --filter "$label" | xargs docker volume rm >/dev/null 2>&1 || true
  docker rm -f "$registry_name" >/dev/null 2>&1 || true
  if [[ -n "$(docker ps -aq --filter "$label")$(docker network ls -q --filter "$label")" ]]; then
    printf 'rehearsal: WARNING: project %s was not fully removed\n' "$COMPOSE_PROJECT_NAME" >&2
  fi
}

cleanup() {
  local status=$?
  if [[ $status -ne 0 && -d "$host" ]]; then
    say "recent logs:" >&2
    compose logs --tail 60 >&2 2>/dev/null || true
  fi
  for db in ${restore_dbs[@]+"${restore_dbs[@]}"}; do
    docker exec "$dev_db_container" psql -U steadum -d postgres -qc "DROP DATABASE IF EXISTS $db" >/dev/null 2>&1 || true
  done
  if [[ "${REHEARSAL_KEEP:-0}" == 1 ]]; then
    say "kept: $work (project $COMPOSE_PROJECT_NAME, registry $registry_name)"
  else
    remove_stack
    rm -rf "$work"
  fi
  exit $status
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Leftovers of an interrupted run.
remove_stack

docker inspect "$dev_db_container" >/dev/null 2>&1 || fail "dev Postgres container $dev_db_container is not running (make db)"

say "cloning HEAD into $src"
git clone --quiet --no-hardlinks "$source_root" "$src"
# Move the backend network off production's (and prod-local's) 172.30.0.0/24
# so the rehearsal never collides with `make prod-local` on this machine. The
# same rewrite is applied to the legacy compose file below; it is committed so
# release.sh sees a clean tree.
rehearsal_prefix="${REHEARSAL_SUBNET_PREFIX:-10.250.71}"
rewrite_subnet() { sed -i.bak "s/172\.30\.0\./$rehearsal_prefix./g" "$@" && for f in "$@"; do rm -f "$f.bak"; done; }
rewrite_subnet "$src/deploy/production/compose.yaml" "$src/deploy/release/lib.sh"
if grep -n '172\.30\.0\.' "$src/deploy/production/compose.yaml"; then fail "subnet rewrite left 172.30.0.x in compose.yaml"; fi
grep -q "subnet: $rehearsal_prefix.0/24" "$src/deploy/production/compose.yaml" || fail "subnet rewrite did not apply"
git -C "$src" -c user.name=rehearsal -c user.email=rehearsal@example.invalid commit -qam "rehearsal: backend subnet $rehearsal_prefix.0/24"
sha="$(git -C "$src" rev-parse HEAD)"

say "starting local registry on 127.0.0.1:$registry_port"
docker rm -f "$registry_name" >/dev/null 2>&1 || true
docker run -d --name "$registry_name" -p "127.0.0.1:$registry_port:5000" registry:2 >/dev/null
repository="localhost:$registry_port/steadum"

# Fake host: the operator-provided .env and the loopback-only Caddy overlay.
mkdir -p "$host" "$shims"
# Overlay for both the legacy and the new compose.yaml: Caddy on loopback
# only, the legacy app's 127.0.0.1:8080 not published.
cat >"$host/compose.rehearsal.yaml" <<'OVERLAY'
services:
  caddy:
    ports: !override
      - "127.0.0.1:${PROD_LOCAL_HTTPS_PORT:-8443}:443"
  app:
    ports: !reset []
OVERLAY
cat >"$host/.env" <<EOF
STEADUM_DOMAIN=localhost
ACME_EMAIL=rehearsal@example.invalid
POSTGRES_PASSWORD=rehearsal-$(openssl rand -hex 12)
POSTGRES_APP_PASSWORD=$(openssl rand -hex 32)
STEADUM_ALLOWED_EMAILS=rehearsal@example.invalid
GOOGLE_CLIENT_ID=rehearsal.apps.googleusercontent.com
SESSION_SECRET=$(openssl rand -hex 32)
AWS_S3_BUCKET=rehearsal-bucket
EOF
chmod 600 "$host/.env"

for tool in ssh scp sudo aws; do
  ln -s "$source_root/tests/unit/release/fakes/$tool" "$shims/$tool"
done
# Caddy serves localhost from its internal CA in the rehearsal.
real_curl="$(command -v curl)"
printf '#!/usr/bin/env bash\nexec %q --insecure "$@"\n' "$real_curl" >"$shims/curl"
chmod +x "$shims/curl"
export PATH="$shims:$PATH" FAKE_LOG="$calls" FAKE_SSH_EXEC=1
: >"$calls"

native="linux/$(docker version --format '{{.Server.Arch}}')"
release_out="$work/release.log"
release() {
  RELEASE_PLATFORM="$native" PRODUCTION_HOST=rehearsal.invalid GHCR_IMAGE="$repository" \
    PRODUCTION_DIR="$host" "$src/deploy/release/release.sh" 2>&1 | tee "$release_out"
}

psql_prod() {
  compose exec -T db psql -U steadum -d "$1" -tAc "$2" | tr -d '\r'
}

# check_hardening — the app's role and the containers' hardening (SEC-3).
check_hardening() {
  local role users out ddl service app_password
  role="$(psql_prod postgres "SELECT rolsuper || '/' || rolcreatedb || '/' || rolcreaterole || '/' || (SELECT count(*) FROM pg_auth_members WHERE member = r.oid) FROM pg_roles r WHERE rolname = 'steadum_app'")"
  [[ "$role" == "false/false/false/0" ]] || fail "steadum_app should be a plain role (super/createdb/createrole/memberships = $role)"
  users="$(psql_prod postgres "SELECT string_agg(DISTINCT usename, ',') FROM pg_stat_activity WHERE datname = 'steadum_v1' AND client_addr IS NOT NULL")"
  [[ "$users" == "steadum_app" ]] || fail "the app's connections use '$users', expected only steadum_app"
  app_password="$(env_file_value POSTGRES_APP_PASSWORD "$host/.env")"
  for ddl in "CREATE TABLE rehearsal_probe (id int)" "DROP TABLE exercises CASCADE"; do
    out="$(compose exec -T -e PGPASSWORD="$app_password" db psql -h 127.0.0.1 -U steadum_app -d steadum_v1 \
      -v ON_ERROR_STOP=1 -tAc "$ddl" 2>&1 || true)"
    grep -q "permission denied\|must be owner" <<<"$out" || fail "steadum_app could run '$ddl': $out"
  done
  for service in caddy app db; do
    [[ "$(docker inspect --format '{{json .HostConfig.CapDrop}} {{json .HostConfig.SecurityOpt}}' "$(compose ps -q "$service")")" \
      == '["ALL"] ["no-new-privileges:true"]' ]] || fail "$service is not hardened (cap_drop ALL, no-new-privileges)"
  done
  [[ "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$(compose ps -q app)")" == true ]] || fail "app root filesystem is writable"
}

check_version() {
  local body
  # Caddy may still be issuing its local certificate right after `up --wait`.
  body="$(curl --silent --fail --max-time 10 --retry 12 --retry-delay 2 --retry-all-errors \
    "https://localhost:$PROD_LOCAL_HTTPS_PORT/api/v1/version")" \
    || fail "version through Caddy failed"
  [[ "$body" == "{\"release\":\"$1\"}" ]] || fail "version is $body, expected $1"
}

running_image() {
  docker inspect --format '{{.Config.Image}}' "$(compose ps -aq app | head -n 1)"
}

pinned() {
  docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1" | grep "^$repository@" | head -n 1
}

# deploy_expect_rollback IMAGE LOG — remote-deploy.sh with IMAGE must fail
# and roll back.
deploy_expect_rollback() {
  local status=0
  DEPLOY_WAIT_TIMEOUT=30 STEADUM_DIR="$host" bash "$bundle/remote-deploy.sh" "$1" "$sha" 2>"$2" || status=$?
  cat "$2" >&2
  [[ $status -ne 0 ]] || fail "deploy of $1 succeeded"
  grep -q 'was rolled back' "$2" || fail "deploy of $1 was not rolled back"
}

# deploy_expect_no_rollback IMAGE LOG — remote-deploy.sh with IMAGE must fail
# without rolling back (there is no previous release of the new app).
deploy_expect_no_rollback() {
  local status=0
  DEPLOY_WAIT_TIMEOUT=30 STEADUM_DIR="$host" bash "$bundle/remote-deploy.sh" "$1" "$sha" 2>"$2" || status=$?
  cat "$2" >&2
  [[ $status -ne 0 ]] || fail "deploy of $1 succeeded"
  grep -q 'no previous release to roll back to' "$2" || fail "deploy of $1 did not report the missing rollback target"
  if grep -q 'was rolled back' "$2"; then fail "deploy of $1 was rolled back"; fi
}

# shellcheck source=deploy/release/lib.sh
. "$src/deploy/release/lib.sh"

# An image that never becomes healthy.
docker pull --quiet busybox:1.37 >/dev/null
docker tag busybox:1.37 "$repository:broken"
docker push --quiet "$repository:broken" >/dev/null
broken="$(pinned "$repository:broken")"
[[ -n "$broken" ]] || fail "could not resolve the digest of the broken image"

# Stand-in for the legacy app (the Go API on 8080 and the web on 3000): it
# answers /api/v1/health/* and /api/v1/version with its RELEASE, and ships
# curl for the legacy compose healthcheck.
mkdir -p "$work/legacy-stub"
cat >"$work/legacy-stub/server.js" <<'STUB'
const http = require("node:http");
const handler = (req, res) => {
  const body = req.url === "/api/v1/version"
    ? JSON.stringify({ release: process.env.RELEASE ?? "" })
    : req.url.startsWith("/api/v1/health/") ? '{"status":"ready"}' : "legacy";
  res.writeHead(200, { "content-type": "application/json" });
  res.end(body);
};
http.createServer(handler).listen(8080);
http.createServer(handler).listen(3000);
STUB
cat >"$work/legacy-stub/Dockerfile" <<'STUB'
FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
RUN apk add --no-cache curl
COPY server.js /server.js
CMD ["node", "/server.js"]
STUB
docker build --quiet -t "$repository:legacy" "$work/legacy-stub" >/dev/null
docker push --quiet "$repository:legacy" >/dev/null
legacy_image="$(pinned "$repository:legacy")"
[[ -n "$legacy_image" ]] || fail "could not resolve the digest of the legacy stub"
legacy_release="$(printf '1%.0s' {1..40})"

# 0. The pre-rebuild stack as production runs it: legacy-v1's compose.yaml
# and Caddyfile, an .env without STEADUM_IMAGE (the legacy deploy exported
# it). Started fresh, the legacy file can lose Caddy's 172.30.0.2 to db/app
# (no ip_range), so the networks are created once with the range — the
# running production networks are in a working state — and the untouched
# legacy file is put back: that file is what the first deploy finds.
# Containers and networks of an earlier attempt are removed first; the
# volumes (the legacy data) are kept.
git -C "$source_root" show legacy-v1:deploy/production/compose.yaml >"$work/legacy-compose.yaml"
rewrite_subnet "$work/legacy-compose.yaml"
grep -q "subnet: $rehearsal_prefix.0/24" "$work/legacy-compose.yaml" || fail "subnet rewrite did not apply to the legacy compose.yaml"
if grep -q ip_range "$work/legacy-compose.yaml"; then fail "legacy compose.yaml unexpectedly has ip_range"; fi
git -C "$source_root" show legacy-v1:deploy/caddy/Caddyfile >"$work/legacy-Caddyfile"
cp "$host/.env" "$work/legacy.env"
start_legacy_stack() {
  local label="label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"
  docker ps -aq --filter "$label" | xargs docker rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter "$label" | xargs docker network rm >/dev/null 2>&1 || true
  rm -rf "$host/rollback" "$host/current-release"
  cp "$work/legacy-Caddyfile" "$host/Caddyfile"
  cp -p "$work/legacy.env" "$host/.env"
  cp "$work/legacy-compose.yaml" "$host/compose.yaml"
  ensure_backend_ip_range "$host/compose.yaml"
  STEADUM_IMAGE="$legacy_image" RELEASE_SHA="$legacy_release" compose up -d --wait --wait-timeout 120 >/dev/null
  cp "$work/legacy-compose.yaml" "$host/compose.yaml"
  if grep -q '^STEADUM_IMAGE=' "$host/.env"; then fail "legacy .env should not carry STEADUM_IMAGE"; fi
  check_version "$legacy_release"
}
say "0. start the legacy stack"
start_legacy_stack
psql_prod steadum "CREATE TABLE rehearsal_marker (v text); INSERT INTO rehearsal_marker VALUES ('legacy')" >/dev/null
say "ok: legacy stack live ($legacy_image)"

# The bundle, staged exactly as release.sh copies it.
bundle="$host/releases/$sha"
mkdir -p "$bundle"
while IFS= read -r file; do cp "$file" "$bundle/"; done < <(release_bundle_files "$src")

databases() {
  psql_prod postgres "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres'"
}

# 1. Without the cutover, the release is refused and changes nothing.
say "1. release.sh before the cutover"
: >"$calls"
status=0
release >/dev/null || status=$?
[[ $status -ne 0 ]] || fail "release.sh deployed over the legacy stack"
grep -q 'uses the database steadum, not steadum_v1' "$release_out" || fail "the legacy app was not refused"
if grep -q 'compose up\|pg_dump' "$calls"; then fail "the refused release changed the stack"; fi
cmp -s "$work/legacy-compose.yaml" "$host/compose.yaml" || fail "the refused release replaced compose.yaml"
check_version "$legacy_release"
[[ "$(psql_prod steadum "SELECT v FROM rehearsal_marker")" == legacy ]] || fail "the legacy data is gone"
say "ok: refused; legacy stack still live with its data"

# 2. The cutover, with the script of docs/deployment.md (taken from the
# cloned docs, only its directory and project replaced).
say "2. cutover: the docs' script removes the legacy containers, networks and db volume"
project="$COMPOSE_PROJECT_NAME"
cutover="$work/cutover.sh"
awk '/^host\$ bash -euo pipefail <<.CUTOVER.$/ { on = 1; next } on && /^CUTOVER$/ { exit } on { print }' \
  "$src/docs/deployment.md" >"$cutover"
if ! grep -qx 'dir=/opt/steadum' "$cutover" || ! grep -qx 'project=steadum-production' "$cutover"; then
  fail "could not extract the cutover script from docs/deployment.md"
fi
sed -i.bak -e "s|^dir=/opt/steadum\$|dir=$host|" -e "s|^project=steadum-production\$|project=$project|" "$cutover" && rm -f "$cutover.bak"
run_cutover() { bash -euo pipefail "$cutover"; }
run_cutover | tee "$work/cutover.log"
grep -qx cutover-ok "$work/cutover.log" || fail "the cutover script did not finish"
if docker volume ls -q --filter "label=com.docker.compose.project=$project" | grep -q postgres-data; then fail "the db volume is still there"; fi
docker volume ls -q --filter "label=com.docker.compose.project=$project" | grep -q 'caddy-data$' || fail "the Caddy volume was removed"
[[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]] || fail "containers of the legacy stack are left"
say "ok: legacy stack and data removed"

# 3. A failed first deploy on the wiped host has nothing to roll back to.
say "3. first deploy with an image that never becomes healthy"
deploy_expect_no_rollback "$broken" "$work/cutover-fail.log"
grep -q 'fresh host' "$work/cutover-fail.log" || fail "the wiped host was not deployed as a fresh host"
if ls "$host/backups/"*.sql.gz >/dev/null 2>&1; then fail "a backup was taken on the wiped host"; fi
[[ ! -e "$host/rollback" ]] || fail "a rollback snapshot of the legacy stack was kept"
[[ "$(running_image)" == "$broken" ]] || fail "after the failed deploy the app runs $(running_image), expected $broken"
say "ok: not rolled back to the legacy stack"

# 4. The first release of the new app.
say "4. first release (release.sh)"
: >"$calls"
release
check_version "$sha"
[[ ! -e "$host/rollback-legacy-v1" ]] || fail "a legacy snapshot was kept"
first_image="$(running_image)"
[[ "$first_image" == "$repository@sha256:"* ]] || fail "app runs $first_image, not a digest-pinned image"
grep -qx "STEADUM_IMAGE=$first_image" "$host/.env" || fail ".env does not point at $first_image"
grep -q '^sudo systemctl enable --now steadum-backup.timer' "$calls" || fail "backup timer was not installed"
[[ "$(psql_prod steadum_v1 "SELECT count(*) FROM users")" == 0 ]] || fail "steadum_v1 is not empty"
[[ "$(psql_prod steadum_v1 "SELECT count(*) FROM exercises WHERE owner_id IS NULL")" -gt 0 ]] || fail "steadum_v1 has no preset exercises"
[[ "$(databases)" == "steadum_v1" ]] || fail "expected only steadum_v1 on the new volume, got $(databases)"
check_hardening
say "ok: new stack live on an empty steadum_v1 ($first_image); app connects as steadum_app (DML only), containers hardened"

# The cutover script refuses on the new stack (a second run cannot delete steadum_v1).
status=0
run_cutover >/dev/null 2>"$work/cutover-again.log" || status=$?
[[ $status -ne 0 ]] || fail "the cutover script ran on the new stack"
grep -q 'not the pre-rebuild app' "$work/cutover-again.log" || fail "the cutover script did not explain its refusal"
[[ "$(databases)" == "steadum_v1" ]] || fail "the refused cutover changed the databases"
check_version "$sha"
say "ok: the cutover script refuses on the new stack"

v1_count_query="SELECT (SELECT count(*) FROM exercises) || '/' || (SELECT count(*) FROM foods)"
v1_before="$(psql_prod steadum_v1 "$v1_count_query")"

# 5. Second release: steadum_v1 backed up first, no network change.
say "5. release again (backup, snapshot, replace)"
: >"$calls"
release
check_version "$sha"
if grep -q 'network definition changed' "$release_out"; then fail "a release without network changes stopped the stack"; fi
ls "$host/backups/steadum_v1-"*.sql.gz >/dev/null 2>&1 || fail "no backup of steadum_v1"
if find "$host/backups" -type f ! -name 'steadum_v1-*' | grep -q .; then fail "a backup of another database was taken"; fi
grep -q "^aws s3 cp .*steadum_v1-.*\.sql\.gz s3://rehearsal-bucket/postgres/" "$calls" || fail "backup of steadum_v1 was not uploaded"
[[ "$(sed -n 's/^STEADUM_IMAGE=//p' "$host/rollback/release.env")" == "$first_image" ]] || fail "rollback snapshot does not record the previous release"
second_image="$(running_image)"
check_hardening
say "ok: release live again after backup ($second_image)"

# 6. An unhealthy release on the new stack is rolled back.
say "6. deploy an image that never becomes healthy on the new stack"
deploy_expect_rollback "$broken" "$work/broken.log"
[[ "$(running_image)" == "$second_image" ]] || fail "after rollback the app runs $(running_image), expected $second_image"
check_version "$sha"
grep -qx "STEADUM_IMAGE=$second_image" "$host/.env" || fail ".env was not restored"
[[ "$(psql_prod steadum_v1 "$v1_count_query")" == "$v1_before" ]] || fail "steadum_v1 changed"
check_hardening
say "ok: rolled back to $second_image with data intact"

# 7. Restore the backup into a disposable database.
say "7. restore rehearsal"
# Stamps sort lexically; the newest backup is the last one.
file="$(find "$host/backups" -name "steadum_v1-*.sql.gz" | sort | tail -n 1)"
target="steadum_restore_rehearsal_$$"
restore_dbs+=("$target")
docker exec "$dev_db_container" psql -U steadum -d postgres -qc "CREATE DATABASE $target" >/dev/null
BACKUP_FILE="$file" STEADUM_RESTORE_REHEARSAL=1 \
  RESTORE_TARGET_DATABASE_URL="postgres://steadum@127.0.0.1:5432/$target" \
  PSQL="docker exec -i $dev_db_container psql" \
  "$src/deploy/release/restore-backup.sh"
restored_v1="$(docker exec "$dev_db_container" psql -U steadum -d "$target" -tAc "$v1_count_query")"
[[ "$restored_v1" == "$v1_before" ]] || fail "restored steadum_v1 has $restored_v1, expected $v1_before"
say "ok: the backup restores ($restored_v1 exercises/foods)"

say "all checks passed"
