#!/usr/bin/env bash
# `make shellcheck` (part of `make verify`): static analysis of every shell
# script in the repository — deploy/**/*.sh, scripts/**/*.sh and the command fakes under
# tests/unit/release/fakes. Uses a local shellcheck when installed, otherwise
# the pinned koalaman/shellcheck image.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"
image="koalaman/shellcheck:v0.10.0"

files=()
while IFS= read -r file; do
  files+=("$file")
done < <(find deploy scripts tests/unit/release/fakes -type f \( -name '*.sh' -o -path 'tests/unit/release/fakes/*' \) -not -path '*/node_modules/*' | sort)
[[ ${#files[@]} -gt 0 ]] || { echo "shellcheck: no scripts found" >&2; exit 1; }

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -x "${files[@]}"
else
  docker run --rm -v "$root:/mnt:ro" -w /mnt "$image" -x "${files[@]}"
fi
echo "shellcheck: ${#files[@]} scripts passed"
