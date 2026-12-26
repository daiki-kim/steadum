#!/usr/bin/env bash
# deploy-tag.sh TAG — `make deploy TAG=vX.Y.Z` (REL-4), run from the
# operator's machine: deploy the released tag TAG without building anything.
#
#   1. Downloads the asset steadum-image.env of the GitHub Release TAG (written
#      by ci-release.sh, REL-3) and checks it: exactly RELEASE_TAG (= TAG),
#      RELEASE_SHA (40 hex) and STEADUM_IMAGE (<GHCR_IMAGE>@sha256:..., the
#      digest pushed by the release workflow).
#   2. Fetches the tag from origin (never moving a local tag of that name) and
#      checks that it points at RELEASE_SHA.
#   3. Checks that the digest resolves in the registry (manifest only; no
#      image is pulled on this machine).
#   4. Takes the release bundle from the tagged commit (git archive; the
#      working tree is not used) and runs the remote steps of `make release`
#      (deploy_release in lib.sh): copy it to <PRODUCTION_DIR>/releases/<sha>/,
#      then remote-deploy.sh over ssh — backup, replace, health checks
#      (the app must report RELEASE_SHA and TAG), rollback on failure.
#   Nothing is sent to the host before every check of 1-3 has passed.
#
# Environment: the same as release.sh — PRODUCTION_HOST and GHCR_IMAGE
# (repository without tag, e.g. ghcr.io/owner/steadum; the asset's image must
# be in it) are required; PRODUCTION_USER, PRODUCTION_DIR, SSH_CMD, SCP_CMD and
# STEADUM_DEPLOY_WITHOUT_APP_DATABASE are optional. gh must be logged in (it
# reads the repository from the checkout's remote, or GH_REPO), and
# `docker login ghcr.io` done when the package is private. TAG_REMOTE
# overrides the git remote (default origin).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=deploy-tag

tag="${1:-}"
if [[ $# != 1 ]] || ! is_release_tag "$tag"; then
  die "usage: make deploy TAG=vX.Y.Z (a released tag: no leading zeros, no suffix), got '${*:-}'"
fi
require_env PRODUCTION_HOST GHCR_IMAGE
is_repository "$GHCR_IMAGE" && [[ "$GHCR_IMAGE" == */* ]] \
  || die "GHCR_IMAGE must be a repository with its registry and without tag or digest (e.g. ghcr.io/owner/steadum), got '$GHCR_IMAGE'"
remote="${TAG_REMOTE:-origin}"
root="$(git -C "$here" rev-parse --show-toplevel)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# 1. The digest the release workflow recorded for TAG.
gh release download "$tag" --pattern steadum-image.env --dir "$work" \
  || die "downloading steadum-image.env of the GitHub Release $tag failed (is it released? is gh logged in?)"
asset="$work/steadum-image.env"
[[ -f "$asset" ]] || die "the GitHub Release $tag has no steadum-image.env"
asset_tag="" asset_sha="" image=""
while IFS= read -r line || [[ -n "$line" ]]; do
  key="${line%%=*}"
  value="${line#*=}"
  case "$key" in
    RELEASE_TAG) [[ -z "$asset_tag" ]] || die "steadum-image.env sets RELEASE_TAG more than once"; asset_tag="$value" ;;
    RELEASE_SHA) [[ -z "$asset_sha" ]] || die "steadum-image.env sets RELEASE_SHA more than once"; asset_sha="$value" ;;
    STEADUM_IMAGE) [[ -z "$image" ]] || die "steadum-image.env sets STEADUM_IMAGE more than once"; image="$value" ;;
    *) die "steadum-image.env of $tag has an unexpected line; expected only RELEASE_TAG, RELEASE_SHA and STEADUM_IMAGE" ;;
  esac
done <"$asset"
[[ "$asset_tag" == "$tag" ]] || die "steadum-image.env records RELEASE_TAG '$asset_tag', not $tag"
is_release_sha "$asset_sha" || die "steadum-image.env records RELEASE_SHA '$asset_sha', not a 40-hex commit"
is_pinned_image "$image" || die "steadum-image.env records STEADUM_IMAGE '$image', not a digest-pinned reference"
[[ "${image%@*}" == "$GHCR_IMAGE" ]] || die "the image of $tag ($image) is not in GHCR_IMAGE ($GHCR_IMAGE)"

# 2. The tag on origin points at the recorded commit. Without "+" a local tag
# of that name that differs from origin's makes the fetch fail.
git -C "$root" fetch --quiet --no-tags "$remote" "refs/tags/$tag:refs/tags/$tag" \
  || die "fetching tag $tag from $remote failed (it is missing on $remote, or a local tag $tag differs from $remote's)"
commit="$(git -C "$root" rev-parse -q --verify "refs/tags/$tag^{commit}")" || die "tag $tag is not a commit"
[[ "$commit" == "$asset_sha" ]] || die "tag $tag points at $commit, but its GitHub Release records $asset_sha"

# 3. The digest exists in the registry: the manifest the registry returns for
# the pinned reference must carry that digest (reads the manifest only).
resolved="$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$image")" \
  || die "the image $image does not resolve in the registry (docker login ghcr.io?)"
[[ "$resolved" == "${image#*@}" ]] || die "the registry answered digest '$resolved' for $image"

# 4. The bundle of the tagged commit, as that commit's lib.sh lists it.
src="$work/src"
mkdir -p "$src"
git -C "$root" archive "$commit" deploy | tar -x -C "$src" || die "extracting deploy/ of $tag failed"
bundle_files=()
while IFS= read -r file; do
  [[ -f "$file" ]] || die "the release bundle of $tag is missing $file"
  bundle_files+=("$file")
done < <(bash -c '. "$1/deploy/release/lib.sh" && release_bundle_files "$1"' bundle "$src")
[[ ${#bundle_files[@]} -gt 0 ]] || die "the release bundle of $tag is empty"

log "deploying $tag ($image, commit $commit)"
deploy_release "$image" "$commit" "$tag" "${bundle_files[@]}"
log "deployed $tag ($image)"
