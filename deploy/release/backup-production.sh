#!/usr/bin/env bash
# Production PostgreSQL backup. Runs on the production host, daily from
# steadum-backup.timer and before every deploy (remote-deploy.sh).
#
# Dumps the app's database (steadum_v2) with pg_dump inside the running db
# container into one gzip file plus a .sha256 under $STEADUM_DIR/backups, and
# uploads both to s3://$AWS_S3_BUCKET/postgres/. Nothing else is dumped: the
# legacy `steadum` database is not carried over and is deleted after the
# first cutover (docs/deployment.md). Fails when steadum_v2 does not
# exist or the dump or upload fails. Grants are not dumped (--no-privileges):
# the app role's rights are recreated by the app's bootstrap on start, and a
# dump without them loads into any Postgres, whether steadum_app exists or not.
#
# Environment: STEADUM_DIR (default /opt/steadum), AWS_S3_BUCKET (or the same
# key in $STEADUM_DIR/.env), BACKUP_KEEP_DAYS (local copies, default 7).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=backup

dir="${STEADUM_DIR:-/opt/steadum}"
AWS_S3_BUCKET="${AWS_S3_BUCKET:-$(env_file_value AWS_S3_BUCKET "$dir/.env")}"
require_env AWS_S3_BUCKET
command -v aws >/dev/null 2>&1 || die "aws CLI is required for production backups"
keep_days="${BACKUP_KEEP_DAYS:-7}"

db="$(service_container db)"
[[ -n "$db" ]] || die "the db container of project $(compose_project) is not running"

status=0
database_exists "$db" "$APP_DATABASE" || status=$?
[[ $status -ne 2 ]] || die "could not list databases"
[[ $status -eq 0 ]] || die "database $APP_DATABASE does not exist; nothing to back up"

backups="$dir/backups"
umask 077
mkdir -p "$backups"
trap 'rm -f "$backups"/*.partial' EXIT
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

name="$APP_DATABASE"
file="$name-$stamp.sql.gz"
partial="$backups/$file.partial"
docker exec "$db" pg_dump -U steadum --format=plain --no-owner --no-privileges --dbname "$name" | gzip -9 >"$partial" \
  || die "pg_dump of $name failed; nothing uploaded"
# pg_dump ends every complete plain dump with this line.
gzip -dc "$partial" | tail -n 5 | grep -q '^-- PostgreSQL database dump complete' \
  || die "dump of $name is incomplete; nothing uploaded"
mv "$partial" "$backups/$file"
(cd "$backups" && sha256sum "$file" >"$file.sha256")
for upload in "$file" "$file.sha256"; do
  aws s3 cp "$backups/$upload" "s3://$AWS_S3_BUCKET/postgres/$upload" --sse AES256 --only-show-errors \
    || die "upload of $upload failed"
done
printf '%s\n' "$backups/$file"

find "$backups" -name '*.sql.gz*' -mtime "+$keep_days" -delete
