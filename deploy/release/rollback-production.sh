#!/usr/bin/env bash
# Roll the production stack back to the snapshot remote-deploy.sh took of the
# release that was running before the last deploy ($STEADUM_DIR/rollback:
# compose.yaml, Caddyfile, .env and release.env with the digest-pinned image).
# Called by remote-deploy.sh when a deploy fails; can also be run by hand on
# the host: bash /opt/steadum/releases/rollback-production.sh
#
# The snapshot is always a release of the new app (on steadum_v1): the
# pre-rebuild (legacy) stack is never recorded, so there is no way back to it
# from here.
#
# All services are stopped first and the networks recreated, because the
# previous compose.yaml may define different networks. Volumes are never
# removed. Migrations and data are not reversed (steadum_v1 is left in place).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=rollback

dir="${STEADUM_DIR:-/opt/steadum}"
snapshot="$dir/rollback"
timeout="${DEPLOY_WAIT_TIMEOUT:-300}"

[[ -f "$snapshot/compose.yaml" && -f "$snapshot/release.env" ]] || die "no rollback snapshot in $snapshot"
image="$(env_file_value STEADUM_IMAGE "$snapshot/release.env")"
release="$(env_file_value RELEASE_SHA "$snapshot/release.env")"
is_pinned_image "$image" || die "snapshot image '$image' is not digest-pinned"
[[ -n "$release" ]] || die "snapshot has no RELEASE_SHA"

acquire_deploy_lock "$dir"
cd "$dir"
log "stopping all services (volumes are kept)"
docker compose down --remove-orphans || log "down of the current stack failed; continuing with the snapshot"

for file in compose.yaml Caddyfile .env; do
  if [[ -f "$snapshot/$file" ]]; then
    cp -p "$snapshot/$file" "$dir/$file"
  fi
done
rm -f "$dir/current-release"

export STEADUM_IMAGE="$image" RELEASE_SHA="$release"
docker compose up -d --wait --wait-timeout "$timeout" --remove-orphans \
  || die "rollback to $image did not become healthy; manual intervention required"
log "rolled back to $image (release $release). Migrations and data were not reversed."
