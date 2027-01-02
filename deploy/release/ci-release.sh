#!/usr/bin/env bash
# ci-release.sh TAG — the build step of the tag-driven release workflow
# (.github/workflows/release.yml, REL-3). Runs on a GitHub-hosted runner in a
# full-history checkout of the pushed tag:
#
#   1. refetches the tags from origin (a tag checkout may hold the pushed tag
#      as a lightweight ref) and refuses, before building, a tag that is not
#      an annotated tag object (make tag writes one; CHANGELOG-1), whose notes
#      are invalid, that is not vX.Y.Z, does not point at
#      the checked-out commit, is not on main, or is not newer than the
#      previous release tag, and a tag whose GitHub Release already exists;
#   2. builds linux/amd64 with build-image.sh (the build of make release) and
#      pushes <GHCR_IMAGE>:<TAG> and <GHCR_IMAGE>:<sha>, with TAG baked in;
#   3. creates the GitHub Release TAG: notes headed by "## In-app changelog"
#      (the user-facing blocks of the tag message, in a fenced block), then
#      the pushed digest and the conventional commits since the previous
#      release tag (release-notes.sh), and the asset steadum-image.env (RELEASE_TAG, RELEASE_SHA and the
#      digest-pinned STEADUM_IMAGE) for resolving a tag to its digest later.
#
# Environment: GHCR_IMAGE (lower-case repository, no tag) and GITHUB_SHA are
# required; gh reads GH_TOKEN and GH_REPO. MAIN_REF overrides the main branch
# ref (default refs/remotes/origin/main). The registry login happens before.
# Never deploys and needs no production secret. The checks run from the
# tagged commit's own copy of this script, so they stop mistakes, not misuse;
# a tag ruleset restricts who may create v* tags (docs/deployment.md).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=ci-release

tag="${1:-}"
[[ $# == 1 ]] || die "usage: ci-release.sh vX.Y.Z"
is_release_tag "$tag" || die "the tag must be vX.Y.Z (no leading zeros, no suffix), got '$tag'"
require_env GHCR_IMAGE GITHUB_SHA
is_repository "$GHCR_IMAGE" && [[ "$GHCR_IMAGE" == */* ]] \
  || die "GHCR_IMAGE must be a lower-case repository with its registry and without tag (e.g. ghcr.io/owner/steadum), got '$GHCR_IMAGE'"

root="$(git -C "$here" rev-parse --show-toplevel)"
[[ -z "$(git -C "$root" status --porcelain)" ]] || die "the checkout has uncommitted changes"
# The checkout of a tag push may store the pushed tag as a lightweight ref;
# the forced fetch replaces every tag with origin's object (public
# repository: no credential needed). The run log prints what the tag is.
git -C "$root" fetch --quiet --force --tags origin || die "fetching the tags from origin failed"
tag_type="$(git -C "$root" cat-file -t "refs/tags/$tag" 2>/dev/null || true)"
log "refs/tags/$tag is a '$tag_type' object"
[[ "$tag_type" == tag ]] || die "$tag is not an annotated tag (make tag creates one with the user-facing notes); delete it and tag again"
commit="$(git -C "$root" rev-parse -q --verify "refs/tags/$tag^{commit}")" || die "tag $tag does not exist in the checkout"
expected="$(git -C "$root" rev-parse -q --verify "$GITHUB_SHA^{commit}")" || die "commit $GITHUB_SHA is not in the checkout"
head="$(git -C "$root" rev-parse HEAD)"
for checked_out in "$expected" "$head"; do
  [[ "$commit" == "$checked_out" ]] || die "tag $tag points at $commit, but the workflow checked out $head ($GITHUB_SHA)"
done
main_ref="${MAIN_REF:-refs/remotes/origin/main}"
git -C "$root" rev-parse -q --verify "$main_ref^{commit}" >/dev/null \
  || die "$main_ref is missing (the checkout needs fetch-depth: 0)"
git -C "$root" merge-base --is-ancestor "$commit" "$main_ref" \
  || die "the commit of $tag ($commit) is not on main; tag a commit of main"
previous="$(previous_release_tag "$root" "$tag")"
if [[ -n "$previous" ]] && ! version_gt "$tag" "$previous"; then
  die "$tag is not newer than $previous, an earlier release tag on main"
fi
if gh release view "$tag" >/dev/null 2>&1; then
  die "the GitHub Release $tag already exists; tag a new version instead of rebuilding this one"
fi
in_app="$(node "$here/changelog.mjs" --release-notes "$tag" --repo "$root")" \
  || die "the user-facing notes of $tag are invalid; no release was created"

digest="$(RELEASE_TAG="$tag" RELEASE_PLATFORM=linux/amd64 bash "$here/build-image.sh" --push "$GHCR_IMAGE")" \
  || die "image build failed; no release was created"
pinned="$GHCR_IMAGE@$digest"
log "pushed $GHCR_IMAGE:$tag and $GHCR_IMAGE:$commit ($pinned)"

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
printf 'RELEASE_TAG=%s\nRELEASE_SHA=%s\nSTEADUM_IMAGE=%s\n' "$tag" "$commit" "$pinned" >"$out/steadum-image.env"
# shellcheck disable=SC2016 # the backquotes are Markdown code spans
{
  printf '%s\n\n' "$in_app"
  printf '## Image\n\n'
  printf -- '- Tags: `%s:%s`, `%s:%s`\n' "$GHCR_IMAGE" "$tag" "$GHCR_IMAGE" "$commit"
  printf -- '- Digest: `%s`\n' "$digest"
  printf -- '- Pinned: `%s`\n' "$pinned"
  printf -- '- Commit: `%s`\n\n' "$commit"
  bash "$here/release-notes.sh" "$tag"
} >"$out/notes.md"

gh release create "$tag" --verify-tag --title "$tag" --notes-file "$out/notes.md" "$out/steadum-image.env" \
  || die "creating the GitHub Release $tag failed; the image $pinned was pushed"

summary="released $tag: $pinned (commit $commit)"
printf '%s\n' "$summary"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then printf '%s\n' "$summary" >>"$GITHUB_STEP_SUMMARY"; fi
