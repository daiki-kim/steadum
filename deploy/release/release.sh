#!/usr/bin/env bash
# Production release, run from the operator's machine at a clean commit.
#
#   make release-dry-run   (release.sh --dry-run)
#     Build the linux/amd64 production image locally and print its tag and
#     digest. Pushes nothing and never contacts the production host.
#
#   make release           (release.sh)
#     1. Build linux/amd64 and push <GHCR_IMAGE>:<sha> to the registry; the
#        deploy uses the pushed digest (<GHCR_IMAGE>@sha256:...), never a tag.
#     2. Copy the release bundle to <PRODUCTION_DIR>/releases/<sha>/ over scp.
#     3. Over ssh, run remote-deploy.sh: compose version check → validation →
#        backup → replace → health check → rollback on failure.
#     The first release of the rebuild also stops every service once to
#     recreate the networks (after the backup; volumes are kept).
#
# Environment (release): PRODUCTION_HOST and GHCR_IMAGE (repository without
# tag, e.g. ghcr.io/owner/steadum) are required. PRODUCTION_USER (default
# ubuntu), PRODUCTION_DIR (default /opt/steadum), SSH_CMD (default ssh) and
# SCP_CMD (default scp) are optional. `docker login ghcr.io` must be done
# beforehand. RELEASE_PLATFORM overrides linux/amd64 (local rehearsal only).
# STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1 is passed on to remote-deploy.sh (deploy
# although a new-app release is installed and steadum_v2 is missing).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=release

dry_run=0
case "${1:-}" in
  "") ;;
  --dry-run) dry_run=1 ;;
  *) die "usage: release.sh [--dry-run]" ;;
esac

platform="${RELEASE_PLATFORM:-linux/amd64}"
root="$(git -C "$here" rev-parse --show-toplevel)"
sha="$(git -C "$root" rev-parse HEAD)"
dirty="$(git -C "$root" status --porcelain)"

if [[ $dry_run == 0 ]]; then
  require_env PRODUCTION_HOST GHCR_IMAGE
fi
repository="${GHCR_IMAGE:-steadum-release}"
is_repository "$repository" || die "GHCR_IMAGE must be a repository without tag or digest (e.g. ghcr.io/owner/steadum), got '$repository'"
if [[ $dry_run == 0 && "$repository" != */* ]]; then
  die "GHCR_IMAGE must include the registry (e.g. ghcr.io/owner/steadum), got '$repository'"
fi
if [[ -n "$dirty" ]]; then
  [[ $dry_run == 1 ]] || die "the working tree has uncommitted changes; release a committed revision"
  log "warning: uncommitted changes are included in this dry-run build"
fi

metadata="$(mktemp)"
trap 'rm -f "$metadata"' EXIT
tag="$repository:$sha"

build=(docker buildx build --platform "$platform" --tag "$tag" --metadata-file "$metadata")
if [[ $dry_run == 1 ]]; then build+=(--load); else build+=(--push); fi
log "building $tag for $platform"
"${build[@]}" "$root" || die "image build failed"

digest="$(sed -n 's/.*"containerimage\.digest"[[:space:]]*:[[:space:]]*"\(sha256:[0-9a-f]\{64\}\)".*/\1/p' "$metadata" | head -n 1)"
[[ -n "$digest" ]] || die "build metadata has no image digest"
reference="$repository@$digest"

if [[ $dry_run == 1 ]]; then
  printf 'tag:    %s\ndigest: %s\nimage:  %s\n' "$tag" "$digest" "$reference"
  log "dry run: nothing pushed, production not contacted"
  exit 0
fi

read -r -a ssh <<<"${SSH_CMD:-ssh}"
read -r -a scp <<<"${SCP_CMD:-scp}"
target="${PRODUCTION_USER:-ubuntu}@$PRODUCTION_HOST"
remote_dir="${PRODUCTION_DIR:-/opt/steadum}"
bundle="$remote_dir/releases/$sha"
log "pushed $reference"

"${ssh[@]}" "$target" "mkdir -p $(printf '%q' "$bundle")" || die "cannot reach $target"
bundle_files=()
while IFS= read -r file; do bundle_files+=("$file"); done < <(release_bundle_files "$root")
"${scp[@]}" "${bundle_files[@]}" "$target:$bundle/" || die "copying the release bundle failed"

log "deploying $sha on $PRODUCTION_HOST"
status=0
remote_env="STEADUM_DIR=$(printf '%q' "$remote_dir")"
if [[ "${STEADUM_DEPLOY_WITHOUT_APP_DATABASE:-}" == 1 ]]; then
  remote_env+=" STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1"
fi
"${ssh[@]}" "$target" "$remote_env bash $(printf '%q' "$bundle/remote-deploy.sh") $(printf '%q' "$reference") $sha" \
  || status=$?
case "$status" in
  0) ;;
  3) die "release $sha is live, but installing the backup timer failed (see the output above)" ;;
  *) die "deploy of $sha failed (exit $status); see the output above for whether it was rolled back" ;;
esac
log "released $sha ($reference)"
