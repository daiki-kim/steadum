#!/usr/bin/env bash
# Restore rehearsal: load one backup file from backup-production.sh
# (<database>-<stamp>.sql.gz) into a disposable, empty local database and
# check that it loads cleanly. It never writes to the production database;
# restoring production is a deliberate human operation (docs/deployment.md).
#
# Environment:
#   BACKUP_FILE                  path to <database>-<stamp>.sql.gz; its
#                                .sha256 must sit next to it and match
#   RESTORE_TARGET_DATABASE_URL  postgres://...@127.0.0.1|localhost/<name>,
#                                where <name> contains "restore" and is empty
#   STEADUM_RESTORE_REHEARSAL=1  explicit confirmation
#   PSQL                         psql command (default `psql`), e.g.
#                                "docker run --rm -i --network host postgres:17-alpine psql"
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=restore

require_env BACKUP_FILE RESTORE_TARGET_DATABASE_URL STEADUM_RESTORE_REHEARSAL
[[ "$STEADUM_RESTORE_REHEARSAL" == 1 ]] || die "STEADUM_RESTORE_REHEARSAL must be 1"
[[ -r "$BACKUP_FILE" ]] || die "cannot read $BACKUP_FILE"

url="$RESTORE_TARGET_DATABASE_URL"
rest="${url#*://}"
authority="${rest%%/*}"
hostport="${authority##*@}"
target_host="${hostport%:*}"
database="${rest#*/}"
database="${database%%\?*}"
case "$target_host" in
  127.0.0.1 | localhost) ;;
  *) die "restore target must be a disposable local database (host is $target_host)" ;;
esac
[[ "$database" == *restore* && "$database" =~ ^[a-z0-9_]+$ ]] \
  || die "restore target must be a disposable database whose name contains 'restore' (got '$database')"

checksum="$BACKUP_FILE.sha256"
[[ -r "$checksum" ]] || die "checksum file $checksum is missing"
(cd "$(dirname "$BACKUP_FILE")" && sha256sum -c --status "$(basename "$checksum")") \
  || die "checksum of $BACKUP_FILE does not match"

read -r -a psql <<<"${PSQL:-psql}"
tables="$("${psql[@]}" "$url" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")" \
  || die "cannot connect to the restore target"
[[ "$tables" == 0 ]] || die "restore target $database is not empty ($tables tables)"

gzip -dc "$BACKUP_FILE" | "${psql[@]}" "$url" -v ON_ERROR_STOP=1 --single-transaction --quiet >/dev/null \
  || die "restore failed"
log "restored $(basename "$BACKUP_FILE") into $database"
