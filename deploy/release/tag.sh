#!/usr/bin/env bash
# tag.sh VERSION — `make tag VERSION=X.Y.Z [NOTES=FILE|none] [YES=1]` (REL-3,
# CHANGELOG-1): create the annotated release tag vX.Y.Z on the current HEAD,
# its message carrying the user-facing notes, and push only that tag to origin.
# Pushing it starts the release workflow (.github/workflows/release.yml),
# which builds and publishes the image and the GitHub Release. Nothing is
# deployed.
#
# Refuses, creating no tag, unless VERSION is X.Y.Z (a leading "v" is
# accepted), the checkout is clean, HEAD is origin/main after a fetch, the tag
# does not exist locally or on origin, and VERSION is newer than every release
# tag. TAG_REMOTE overrides the remote (default origin).
#
# NOTES (default tmp/release-notes.md; relative to the repository root) is the
# notes file checked by changelog.mjs ([ja] required, [en] optional; see
# docs/deployment.md), or "none" for a release without user-facing changes.
# The tag message is vX.Y.Z, a blank line, then the blocks; the app's
# changelog is built from it. A tag cannot be edited afterwards, so the notes
# are shown first and the tag is created only with YES=1 or a "y" on stdin.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=tag

version="${1:-}"
[[ -n "$version" ]] || die "usage: make tag VERSION=X.Y.Z"
tag="v${version#v}"
is_release_tag "$tag" || die "VERSION must be X.Y.Z (no leading zeros, no suffix), got '$version'"
remote="${TAG_REMOTE:-origin}"
root="$(git -C "$here" rev-parse --show-toplevel)"

# The notes first: a bad file stops the tag before anything is fetched.
notes="${NOTES:-tmp/release-notes.md}"
message="$(mktemp)"
trap 'rm -f "$message"' EXIT
if [[ "$notes" == none ]]; then
  printf '%s\n' "$tag" >"$message"
  shown="(no user-facing notes: the app's changelog will not list $tag)"
else
  [[ "$notes" == /* ]] || notes="$root/$notes"
  [[ -f "$notes" ]] || die "the notes file $notes is missing; write it (deploy/release/draft-notes.sh drafts one) or pass NOTES=none"
  shown="$(node "$here/changelog.mjs" --check "$notes")" || die "the notes file was refused; no tag was created"
  node "$here/changelog.mjs" --message "$tag" "$notes" >"$message" || die "the notes file was refused; no tag was created"
fi

[[ -z "$(git -C "$root" status --porcelain)" ]] || die "the working tree has uncommitted changes; tag a clean checkout of main"
git -C "$root" fetch --quiet --tags "$remote" "+refs/heads/main:refs/remotes/$remote/main" \
  || die "fetching main and the tags from $remote failed"
head="$(git -C "$root" rev-parse HEAD)"
main="$(git -C "$root" rev-parse "refs/remotes/$remote/main")"
[[ "$head" == "$main" ]] || die "HEAD ($head) is not $remote/main ($main); switch to main and pull first"
if git -C "$root" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then die "tag $tag already exists"; fi
remote_tag="$(git -C "$root" ls-remote --tags "$remote" "refs/tags/$tag")" || die "listing the tags of $remote failed"
[[ -z "$remote_tag" ]] || die "tag $tag already exists on $remote"
latest="$(git -C "$root" tag --list 'v*' | highest_release_tag)"
if [[ -n "$latest" ]] && ! version_gt "$tag" "$latest"; then
  die "$tag is not newer than $latest, the latest release tag"
fi

printf '%s on %s, user-facing notes:\n\n%s\n\n' "$tag" "$head" "$shown"
if [[ "${YES:-}" != 1 ]]; then
  printf 'Create and push %s? A tag cannot be edited afterwards. [y/N] ' "$tag" >&2
  answer=""
  read -r answer || true
  [[ "$answer" == y || "$answer" == Y ]] || die "not confirmed; no tag was created (YES=1 skips the question)"
fi

git -C "$root" tag -a --cleanup=verbatim -F "$message" "$tag" "$head"
if ! git -C "$root" push --quiet "$remote" "refs/tags/$tag"; then
  git -C "$root" tag -d "$tag" >/dev/null
  die "pushing $tag to $remote failed; the local tag was removed"
fi
printf 'tagged %s %s\n' "$tag" "$head"
log "pushed $tag; the release workflow builds the image and the GitHub Release (GitHub, Actions tab)"
