#!/usr/bin/env bash
# release-notes.sh TAG — Markdown release notes for the release tag TAG
# (REL-3): the commits since the previous release tag reachable from TAG (all
# commits for the first release), merges left out, grouped by conventional
# commit type. Breaking changes (`type!:` or a `BREAKING CHANGE:` footer)
# come first, then feat, fix and perf; everything else, conventional or not,
# is listed as written under "Other". Run inside the repository.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/release/lib.sh
. "$here/lib.sh"
STEADUM_LOG_TAG=release-notes

tag="${1:-}"
[[ $# == 1 ]] || die "usage: release-notes.sh vX.Y.Z"
root="$(git -C "$here" rev-parse --show-toplevel)"
commit="$(git -C "$root" rev-parse -q --verify "refs/tags/$tag^{commit}")" || die "tag $tag does not exist"
previous="$(previous_release_tag "$root" "$tag")"
range="$commit"
if [[ -n "$previous" ]]; then range="refs/tags/$previous..$commit"; fi

breaking="" features="" fixes="" performance="" other=""
conventional='^([a-z]+)(\(([^)]*)\))?(!)?: (.+)$'
while IFS=' ' read -r short subject; do
  [[ -n "$short" ]] || continue
  if [[ "$subject" =~ $conventional ]]; then
    type="${BASH_REMATCH[1]}"
    scope="${BASH_REMATCH[3]}"
    bang="${BASH_REMATCH[4]}"
    entry="${BASH_REMATCH[5]}"
    if [[ -n "$scope" ]]; then entry="**$scope:** $entry"; fi
    entry="- $entry ($short)"
    body="$(git -C "$root" log -1 --format=%b "$short")"
    if [[ -n "$bang" ]] || grep -Eq '^BREAKING[ -]CHANGE:' <<<"$body"; then
      breaking+="$entry"$'\n'
      continue
    fi
    case "$type" in
      feat) features+="$entry"$'\n' ;;
      fix) fixes+="$entry"$'\n' ;;
      perf) performance+="$entry"$'\n' ;;
      *) other+="- $subject ($short)"$'\n' ;;
    esac
  else
    other+="- $subject ($short)"$'\n'
  fi
done < <(git -C "$root" log --no-merges --topo-order --format='%h %s' "$range")

notes="## Changes"
if [[ -n "$previous" ]]; then notes+=" since $previous"; fi
notes+=$'\n'
section() {
  [[ -n "$2" ]] || return 0
  notes+=$'\n'"### $1"$'\n\n'"$2"
}
section "Breaking changes" "$breaking"
section "Features" "$features"
section "Fixes" "$fixes"
section "Performance" "$performance"
section "Other" "$other"
if [[ -z "$breaking$features$fixes$performance$other" ]]; then notes+=$'\nNo changes.\n'; fi
printf '%s' "$notes"
