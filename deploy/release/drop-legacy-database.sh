#!/usr/bin/env bash
# Drop the legacy app's database (`steadum`) on the production host, once the
# first cutover to the new app is verified. Production starts on an empty
# steadum_v2: nothing is imported from the legacy database, and there is no
# rollback to the legacy app, so the legacy data is deleted for good.
#
# IRREVERSIBLE. No backup is taken (the backups only ever cover steadum_v2).
# Run by the PO on the host (docs/deployment.md):
#   STEADUM_DROP_LEGACY_DATABASE=steadum bash /opt/steadum/releases/drop-legacy-database.sh
#
# Refuses, without changing anything, unless all of these hold:
#   - STEADUM_DROP_LEGACY_DATABASE is exactly "steadum" (explicit confirmation)
#   - the db and app containers of the production project are running
#   - the running app's DATABASE_URL names steadum_v2, and it answers ready
#   - steadum_v2 exists
#   - nothing is connected to `steadum`
# Exits 0 without doing anything when `steadum` no longer exists.
#
# Environment: STEADUM_DIR (default /opt/steadum).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=drop-legacy

legacy="steadum"
[[ "${STEADUM_DROP_LEGACY_DATABASE:-}" == "$legacy" ]] \
  || die "set STEADUM_DROP_LEGACY_DATABASE=$legacy to confirm; this deletes the legacy database for good"

dir="${STEADUM_DIR:-/opt/steadum}"
acquire_deploy_lock "$dir"

db="$(service_container db)"
[[ -n "$db" ]] || die "the db container of project $(compose_project) is not running"
app="$(service_container app)"
[[ -n "$app" ]] || die "the app container of project $(compose_project) is not running"

[[ "$(container_database "$app")" == "$APP_DATABASE" ]] \
  || die "the running app does not use $APP_DATABASE; finish the cutover first"
probe="fetch('http://127.0.0.1:3000/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
docker exec "$app" node -e "$probe" || die "the app is not ready; fix it before deleting anything"

psql_db() {
  docker exec "$db" psql -U steadum -d postgres -v ON_ERROR_STOP=1 -tAc "$1"
}

status=0
database_exists "$db" "$legacy" || status=$?
[[ $status -ne 2 ]] || die "could not list the databases"
if [[ $status -ne 0 ]]; then
  log "database $legacy does not exist; nothing to do"
  exit 0
fi
status=0
database_exists "$db" "$APP_DATABASE" || status=$?
[[ $status -eq 0 ]] || die "database $APP_DATABASE does not exist; refusing to delete $legacy"

connections="$(psql_db "SELECT count(*) FROM pg_stat_activity WHERE datname = '$legacy'")" \
  || die "could not count the connections to $legacy"
[[ "$connections" == 0 ]] || die "$connections connection(s) to $legacy; find and stop the client first"

log "dropping database $legacy (the app uses $APP_DATABASE)"
psql_db "DROP DATABASE $legacy" >/dev/null || die "DROP DATABASE $legacy failed"
status=0
database_exists "$db" "$legacy" || status=$?
[[ $status -eq 1 ]] || die "database $legacy is still listed after DROP DATABASE"
log "database $legacy dropped"
