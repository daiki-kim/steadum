#!/usr/bin/env bash
# draft-notes.sh [FILE] — draft the user-facing notes for `make tag`
# (CHANGELOG-1): write FILE (default tmp/release-notes.md in the repository,
# git-ignored) with a [ja] block listing the feat and fix commit subjects since
# the last release tag reachable from HEAD (every commit for the first
# release), merges left out. Developer subjects are not user-facing: rewrite
# the draft in user terms (add an [en] block if wanted) before tagging. Never
# overwrites an existing file.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=draft-notes

[[ $# -le 1 ]] || die "usage: draft-notes.sh [FILE]"
root="$(git -C "$here" rev-parse --show-toplevel)"
out="${1:-$root/tmp/release-notes.md}"
[[ ! -e "$out" ]] || die "$out exists; edit it, or remove it to draft again"

latest="$(git -C "$root" tag --merged HEAD --list 'v*' | highest_release_tag)"
range=HEAD
if [[ -n "$latest" ]]; then range="refs/tags/$latest..HEAD"; fi

lines=""
conventional='^(feat|fix)(\([^)]*\))?!?: (.+)$'
while IFS= read -r subject; do
  if [[ "$subject" =~ $conventional ]]; then lines+="- ${BASH_REMATCH[3]}"$'\n'; fi
done < <(git -C "$root" log --no-merges --format=%s "$range")

mkdir -p "$(dirname "$out")"
printf '[ja]\n%s' "$lines" >"$out"
log "wrote $out (since ${latest:-the first commit}); rewrite it in user terms, then: make tag VERSION=X.Y.Z"
