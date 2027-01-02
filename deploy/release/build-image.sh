#!/usr/bin/env bash
# build-image.sh --push|--load REPOSITORY — the production image build, shared
# by release.sh (make release, make release-dry-run) and ci-release.sh (the
# tag-driven release workflow, REL-3), so both build the same image the same
# way.
#
# Builds the checkout this script belongs to (at its HEAD) for
# RELEASE_PLATFORM (default linux/amd64) and tags it REPOSITORY:<HEAD sha>,
# plus REPOSITORY:<RELEASE_TAG> when RELEASE_TAG is set. RELEASE_TAG (empty by
# default) is baked into the image as an environment variable, so
# /api/v1/version reports it. --push pushes the tags, --load loads the image
# into the local Docker. Prints only the image digest on stdout.
#
# The in-app changelog (CHANGELOG-1): changelog.mjs writes changelog.json from
# the noted release tags merged into HEAD into a temporary directory, passed
# as the build context "changelog"; the Dockerfile copies it to
# /app/changelog.json. Tags without notes (lightweight or a bare message)
# are left out, never an error.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG="${STEADUM_LOG_TAG:-build}"

usage="usage: build-image.sh --push|--load REPOSITORY"
mode="${1:-}"
repository="${2:-}"
case "$mode" in
  --push | --load) ;;
  *) die "$usage" ;;
esac
[[ $# == 2 ]] || die "$usage"
is_repository "$repository" || die "the repository must have no tag or digest (e.g. ghcr.io/owner/steadum), got '$repository'"
release_tag="${RELEASE_TAG:-}"
if [[ -n "$release_tag" ]]; then
  is_release_tag "$release_tag" || die "RELEASE_TAG must be vX.Y.Z, got '$release_tag'"
fi

platform="${RELEASE_PLATFORM:-linux/amd64}"
root="$(git -C "$here" rev-parse --show-toplevel)"
sha="$(git -C "$root" rev-parse HEAD)"

metadata="$(mktemp)"
changelog="$(mktemp -d)"
trap 'rm -f "$metadata"; rm -rf "$changelog"' EXIT
node "$here/changelog.mjs" --repo "$root" --out "$changelog/changelog.json" || die "building the in-app changelog failed"

build=(docker buildx build --platform "$platform" --tag "$repository:$sha")
if [[ -n "$release_tag" ]]; then build+=(--tag "$repository:$release_tag"); fi
build+=(--build-arg "RELEASE_TAG=$release_tag" --build-context "changelog=$changelog" --metadata-file "$metadata" "$mode")
log "building $repository:$sha${release_tag:+ ($release_tag)} for $platform"
"${build[@]}" "$root" >&2 || die "image build failed"

digest="$(sed -n 's/.*"containerimage\.digest"[[:space:]]*:[[:space:]]*"\(sha256:[0-9a-f]\{64\}\)".*/\1/p' "$metadata" | head -n 1)"
[[ -n "$digest" ]] || die "build metadata has no image digest"
printf '%s\n' "$digest"
