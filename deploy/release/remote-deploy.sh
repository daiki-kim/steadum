#!/usr/bin/env bash
# Deploy one release on the production host. release.sh copies this bundle
# (this script, lib.sh, the other release scripts, compose.yaml, Caddyfile and
# the backup units) to $STEADUM_DIR/releases/<sha>/ and runs:
#   bash remote-deploy.sh <repository@sha256:digest> <40-hex release sha>
#
# Steps, each stopping the deploy on failure:
#   1. Docker Compose on the host is >= MIN_COMPOSE_VERSION (lib.sh).
#   2. The new compose.yaml validates against the host's .env (all required
#      variables present) — nothing has been touched yet.
#   3. The host state is checked, then the new image is pulled. The running
#      app image (digest-pinned) and release are the rollback target. The
#      only host states that deploy (everything else refuses, changing
#      nothing):
#        a. fresh host: no app or db container, no db volume (a new host, or
#           the cutover host after its stack and db volume were removed by
#           hand, docs/deployment.md); no backup, no rollback target, and a
#           leftover rollback/ snapshot is removed
#        b. db running with steadum_v1, and no app container or an app
#           container on steadum_v1: backup first
#        c. db running without steadum_v1, an app container on steadum_v1,
#           and STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1 (passed on by
#           release.sh; e.g. during a restore that renamed the database)
#      Refused: an app container on another database (the pre-rebuild app),
#      a db without steadum_v1 otherwise (a db volume POSTGRES_DB did not
#      create, i.e. the pre-rebuild volume), and a db container or volume
#      without a running db.
#   4. Backup of steadum_v1 (backup-production.sh) in state b. Without a
#      backup nothing is replaced.
#   5. Snapshot of the running files for rollback, then install compose.yaml,
#      Caddyfile and STEADUM_IMAGE / RELEASE_SHA in .env.
#      If the existing networks differ from compose.yaml (the backend
#      ip_range or the `egress` network is missing), all services are
#      stopped and the networks recreated here — after the backup. Volumes
#      are kept.
#   6. `up --wait`, then health: ready + version (inside the app container)
#      and ready through Caddy on this host.
#   7. Failure in 6 rolls back to the snapshot (rollback-production.sh) and
#      exits non-zero. Success installs the backup scripts and timer; if
#      only that fails, the release stays live and the exit status is 3.
#
# One deploy or rollback at a time: $STEADUM_DIR/.deploy.lock (lib.sh).
#
# Environment: STEADUM_RELEASE_TAG (set by deploy-tag.sh, `make deploy`): the
# release tag vX.Y.Z the app must report in step 6, instead of any tag or
# null. STEADUM_DIR (default /opt/steadum), DEPLOY_WAIT_TIMEOUT
# (seconds, default 300), CADDY_HTTPS_PORT (default 443), CADDY_CACERT
# (optional CA file for the Caddy check; the rehearsal uses Caddy's local CA).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=deploy

image="${1:-}"
release="${2:-}"
is_pinned_image "$image" || die "image must be a digest-pinned reference (repository@sha256:...), got '$image'"
is_release_sha "$release" || die "release must be a 40-hex commit sha, got '$release'"
release_tag="${STEADUM_RELEASE_TAG:-}"
[[ -z "$release_tag" ]] || is_release_tag "$release_tag" || die "STEADUM_RELEASE_TAG must be vX.Y.Z, got '$release_tag'"

dir="${STEADUM_DIR:-/opt/steadum}"
project="$(compose_project)"
timeout="${DEPLOY_WAIT_TIMEOUT:-300}"
caddy_port="${CADDY_HTTPS_PORT:-443}"
[[ -f "$dir/.env" ]] || die "$dir/.env is missing (see deploy/production/env.example)"
acquire_deploy_lock "$dir"
for file in compose.yaml Caddyfile steadum-backup.service steadum-backup.timer; do
  [[ -f "$here/$file" ]] || die "release bundle is missing $file"
done

# 1. Compose version.
compose_version="$(docker compose version --short)" || die "docker compose is not available"
version_ge "$compose_version" "$MIN_COMPOSE_VERSION" \
  || die "Docker Compose $compose_version is older than $MIN_COMPOSE_VERSION; upgrade it on the host first"
log "Docker Compose $compose_version"

# 2. Validate the new compose file against the host's .env.
STEADUM_IMAGE="$image" RELEASE_SHA="$release" \
  docker compose --project-directory "$dir" --env-file "$dir/.env" -f "$here/compose.yaml" config --quiet \
  || die "the new compose.yaml does not validate against $dir/.env (missing variables?)"

# 3. Host state, rollback target and image pull.
previous_image=""
previous_release=""
app="$(service_container app all)"
if [[ -n "$app" ]]; then
  app_database="$(container_database "$app")"
  [[ "$app_database" == "$APP_DATABASE" ]] \
    || die "the app container uses the database ${app_database:-(unknown)}, not $APP_DATABASE; nothing was changed. For the cutover from the pre-rebuild app, stop the stack and remove the db volume first (docs/deployment.md)"
  previous_image="$(docker inspect --format '{{.Config.Image}}' "$app")"
  previous_release="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$app" | sed -n 's/^RELEASE=//p' | head -n 1)"
  is_pinned_image "$previous_image" \
    || die "running app image '$previous_image' is not digest-pinned; refusing to deploy without a reliable rollback target"
  [[ -n "$previous_release" ]] || die "running app container has no RELEASE; refusing to deploy without a rollback target"
  log "rollback target: $previous_image (release $previous_release)"
fi

backup=0
db="$(service_container db)"
if [[ -n "$db" ]]; then
  status=0
  database_exists "$db" "$APP_DATABASE" || status=$?
  [[ $status -ne 2 ]] || die "could not list the databases; nothing was changed"
  if [[ $status -eq 0 ]]; then
    backup=1
  elif [[ -z "$previous_image" ]]; then
    # A volume the db container initialised itself always has steadum_v1
    # (POSTGRES_DB), so this is a volume from before the rebuild.
    die "the db is running without $APP_DATABASE and no release is installed (a db volume from before the rebuild?); nothing was changed. For the cutover, stop the stack and remove the db volume first (docs/deployment.md)"
  elif [[ "${STEADUM_DEPLOY_WITHOUT_APP_DATABASE:-}" != 1 ]]; then
    # A release of the new app is installed but its database is gone (for
    # example renamed during a restore, backup-restore.md §5): starting now
    # would create an empty steadum_v1 and serve it.
    die "a release of the new app is installed but $APP_DATABASE does not exist; nothing was changed. If that is expected, deploy with STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1"
  else
    log "STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1: deploying without $APP_DATABASE; the app creates an empty one"
  fi
elif [[ -n "$(service_container db all)" ]] || docker volume inspect "${project}_postgres-data" >/dev/null 2>&1; then
  die "the db is not running but its container or volume exists; start it so a backup can be taken (for the cutover from the pre-rebuild app, remove the db volume instead: docs/deployment.md)"
elif [[ -n "$app" ]]; then
  die "an app container exists but there is no db container and no db volume; nothing was changed. Remove the app container or start the db (docs/deployment.md)"
else
  log "fresh host (no db container, no db volume): no backup to take"
  log "no app container: there is no rollback target"
  if [[ -e "$dir/rollback" ]]; then
    # It does not describe a running release (e.g. the pre-rebuild stack's).
    rm -rf "$dir/rollback"
    log "removed the stale rollback snapshot $dir/rollback"
  fi
fi
docker pull "$image" >/dev/null || die "pull of $image failed"

# 4. Backup.
if [[ $backup == 1 ]]; then
  STEADUM_DIR="$dir" "$here/backup-production.sh" || die "backup failed; nothing was changed"
fi

# 5. Snapshot, network check, install.
if [[ -n "$previous_image" ]]; then
  rm -rf "$dir/rollback.new"
  mkdir -p "$dir/rollback.new"
  for file in compose.yaml Caddyfile .env; do
    if [[ -f "$dir/$file" ]]; then cp -p "$dir/$file" "$dir/rollback.new/$file"; fi
  done
  printf 'STEADUM_IMAGE=%s\nRELEASE_SHA=%s\n' "$previous_image" "$previous_release" >"$dir/rollback.new/release.env"
  rm -rf "$dir/rollback"
  mv "$dir/rollback.new" "$dir/rollback"
fi

network_changed=0
if backend_ranges="$(docker network inspect --format '{{range .IPAM.Config}}{{.IPRange}} {{end}}' "${project}_backend" 2>/dev/null)"; then
  if [[ " $backend_ranges " != *" $BACKEND_IP_RANGE "* ]] || ! docker network inspect "${project}_egress" >/dev/null 2>&1; then
    network_changed=1
  fi
fi

cp "$here/compose.yaml" "$dir/compose.yaml"
cp "$here/Caddyfile" "$dir/Caddyfile"
env_file_set "$dir/.env" STEADUM_IMAGE "$image"
env_file_set "$dir/.env" RELEASE_SHA "$release"
export STEADUM_IMAGE="$image" RELEASE_SHA="$release"
cd "$dir"

rollback() {
  log "ERROR: $*"
  if [[ -z "$previous_image" ]]; then
    die "deploy failed and there is no previous release to roll back to"
  fi
  if DEPLOY_WAIT_TIMEOUT="$timeout" STEADUM_DIR="$dir" "$here/rollback-production.sh"; then
    log "deploy of $image failed and was rolled back to $previous_image"
  else
    log "deploy of $image failed and the rollback failed too; manual intervention required"
  fi
  exit 1
}

if [[ $network_changed == 1 ]]; then
  log "network definition changed: stopping all services to recreate the networks (volumes are kept)"
  docker compose down --remove-orphans || rollback "stopping the stack failed"
fi

# 6. Start and check.
docker compose up -d --wait --wait-timeout "$timeout" --remove-orphans \
  || rollback "the stack did not become healthy within ${timeout}s"

probe="const b='http://127.0.0.1:3000/api/v1/';Promise.all([fetch(b+'health/ready'),fetch(b+'version')]).then(async([r,v])=>{if(!r.ok||!v.ok)process.exit(1);process.stdout.write(await v.text())},()=>process.exit(1))"
version_body="$(docker compose exec -T app node -e "$probe")" || rollback "the app is not ready"
if [[ -n "$release_tag" ]]; then
  [[ "$version_body" == "{\"release\":\"$release\",\"tag\":\"$release_tag\"}" ]] \
    || rollback "the app reports $version_body, expected release $release tagged $release_tag"
else
  is_version_body "$version_body" "$release" \
    || rollback "the app reports $version_body, expected release $release"
fi

domains="$(env_file_value STEADUM_DOMAIN "$dir/.env")"
domain="${domains%%,*}"
domain="${domain// /}"
[[ -n "$domain" ]] || rollback "STEADUM_DOMAIN is empty in $dir/.env"
curl_args=(--silent --show-error --fail --max-time 10 --retry 12 --retry-delay 5 --retry-all-errors
  --resolve "$domain:$caddy_port:127.0.0.1")
if [[ -n "${CADDY_CACERT:-}" ]]; then curl_args+=(--cacert "$CADDY_CACERT"); fi
caddy_body="$(curl "${curl_args[@]}" "https://$domain:$caddy_port/api/v1/health/ready")" \
  || rollback "https://$domain/api/v1/health/ready through Caddy failed"
[[ "$caddy_body" == '{"status":"ready"}' ]] || rollback "Caddy answered $caddy_body"

printf 'STEADUM_IMAGE=%s\nRELEASE_SHA=%s\n' "$image" "$release" >"$dir/current-release"
log "release $release is live ($image)"

# 7. Backup scripts at a stable path for the timer and manual use. The release
# is already live: a failure here is reported as such (exit 3), not rolled back.
install_backup() {
  local file
  for file in lib.sh backup-production.sh restore-backup.sh rollback-production.sh; do
    cp "$here/$file" "$dir/releases/$file" || return 1
  done
  sudo install -m 0644 "$here/steadum-backup.service" /etc/systemd/system/steadum-backup.service &&
    sudo install -m 0644 "$here/steadum-backup.timer" /etc/systemd/system/steadum-backup.timer &&
    sudo systemctl daemon-reload &&
    sudo systemctl enable --now steadum-backup.timer
}
if ! install_backup; then
  log "ERROR: release $release is live, but installing the backup scripts or timer failed; install them by hand"
  exit 3
fi
log "backup timer installed"
