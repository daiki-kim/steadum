#!/usr/bin/env bash
# `terraform init -backend=false` for `make infra-check` (deploy/terraform/check.sh)
# that needs no network once the providers are cached (FIX-38).
#
# Usage: scripts/terraform-init.sh <configuration dir>
#   (TF_DATA_DIR and TF_PLUGIN_CACHE_DIR are read from the environment)
#
# A plain init with TF_PLUGIN_CACHE_DIR still asks registry.terraform.io for
# each provider's versions, so it fails offline and hangs on a slow network
# even with the provider cached. When the cache holds every provider of
# .terraform.lock.hcl at its locked version for this platform, init runs with
# -plugin-dir on the cache instead: no registry access at all, and the
# provider is still linked from the cache (not copied). Otherwise it fetches
# from the registry (which fills the cache), and fails with a message naming
# what is missing when that cannot be reached. Never skipped (B-073): offline
# with an empty cache is a failure, not a pass.
set -euo pipefail

config="${1:?usage: scripts/terraform-init.sh <configuration dir>}"
lockfile="$config/.terraform.lock.hcl"
cache="${TF_PLUGIN_CACHE_DIR:-}"
# No update check against checkpoint-api.hashicorp.com.
export CHECKPOINT_DISABLE=1

[ -f "$lockfile" ] || {
  echo "infra-check: FAIL: $lockfile not found" >&2
  exit 1
}

platform="$(terraform version -json | sed -n 's/.*"platform"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
[ -n "$platform" ] || {
  echo 'infra-check: FAIL: could not read the platform from terraform version -json' >&2
  exit 1
}

# "<source> <version>" for each provider block of the lock file.
locked="$(awk '
  /^provider "/ { source = $2; gsub(/"/, "", source); next }
  source != "" && /^[[:space:]]*version[[:space:]]*=/ { v = $0; sub(/^[^"]*"/, "", v); sub(/".*$/, "", v); print source " " v; source = "" }
' "$lockfile")"
[ -n "$locked" ] || {
  echo "infra-check: FAIL: no provider versions in $lockfile" >&2
  exit 1
}

missing=""
while read -r source version; do
  found=""
  if [ -n "$cache" ]; then
    for binary in "$cache/$source/$version/$platform"/terraform-provider-*; do
      [ -f "$binary" ] && found=1
    done
  fi
  [ -n "$found" ] || missing="${missing:+$missing, }$source $version ($platform)"
done <<<"$locked"

args=(init -backend=false -input=false -lockfile=readonly -no-color)
if [ -z "$missing" ]; then
  echo "infra-check: terraform init -backend=false (providers from $cache, no registry access)"
  if ! out="$(terraform -chdir="$config" "${args[@]}" -plugin-dir="$cache" 2>&1)"; then
    printf '%s\n' "$out" >&2
    echo "infra-check: FAIL: terraform init could not use the cached providers in $cache (see above; a checksum mismatch with .terraform.lock.hcl means the cached copy is damaged: remove that version directory and run 'make infra-check' once online)" >&2
    exit 1
  fi
else
  echo "infra-check: terraform init -backend=false (fetching from the registry: $missing)"
  if ! out="$(terraform -chdir="$config" "${args[@]}" 2>&1)"; then
    printf '%s\n' "$out" >&2
    echo "infra-check: FAIL: terraform init could not fetch $missing from the registry (offline?). Run 'make infra-check' once with network access to fill the provider cache (${cache:-TF_PLUGIN_CACHE_DIR is not set}); later runs then need no network." >&2
    exit 1
  fi
fi
