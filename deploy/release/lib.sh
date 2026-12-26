# shellcheck shell=bash
# Shared helpers for deploy/release/*.sh. Sourced, never executed. Runs on the
# operator's machine (macOS bash 3.2) and on the production host, so it avoids
# bash 4 features (associative arrays, mapfile, ${var,,}).

# Oldest Docker Compose the host may run. Needed: `up --wait --wait-timeout`,
# top-level `name:` and the COMPOSE_* environment variables.
# shellcheck disable=SC2034 # used by the scripts that source this file
MIN_COMPOSE_VERSION="2.20.0"

log() {
  printf '%s: %s\n' "${STEADUM_LOG_TAG:-release}" "$*" >&2
}

die() {
  log "ERROR: $*"
  exit 1
}

# require_env NAME... — every NAME must be set and non-empty.
require_env() {
  local name missing=""
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || missing="$missing $name"
  done
  [[ -z "$missing" ]] || die "required environment variable(s) not set:$missing"
}

# version_ge A B — true when dotted version A >= B (a leading "v" and any
# "-suffix" are ignored).
version_ge() {
  local a="${1#v}" b="${2#v}" i p q
  a="${a%%[-+]*}"
  b="${b%%[-+]*}"
  local -a x y
  IFS=. read -r -a x <<<"$a"
  IFS=. read -r -a y <<<"$b"
  for i in 0 1 2; do
    p="${x[i]:-0}"
    q="${y[i]:-0}"
    [[ "$p" =~ ^[0-9]+$ && "$q" =~ ^[0-9]+$ ]] || return 1
    if ((10#$p > 10#$q)); then return 0; fi
    if ((10#$p < 10#$q)); then return 1; fi
  done
  return 0
}

# An image repository without tag or digest, e.g. ghcr.io/owner/steadum (or
# a local name such as steadum-release for the dry run).
is_repository() {
  [[ "$1" =~ ^([a-z0-9][a-z0-9.-]*(:[0-9]+)?/)?[a-z0-9][a-z0-9._/-]*$ ]] && [[ "$1" != *//* && "$1" != */ ]]
}

# A digest-pinned image reference: <repository>@sha256:<64 hex>.
is_pinned_image() {
  is_repository "${1%@*}" && [[ "$1" =~ @sha256:[0-9a-f]{64}$ ]]
}

is_release_sha() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]]
}

# A release tag (REL-3): vX.Y.Z, no leading zeros, no pre-release or build
# suffix. The app reports only such a tag (src/app/api/v1/version).
is_release_tag() {
  [[ "$1" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
}

# version_gt A B — true when dotted version A > B.
version_gt() {
  version_ge "$1" "$2" && ! version_ge "$2" "$1"
}

# highest_release_tag [EXCEPT] — the highest release tag (vX.Y.Z) among the
# names on stdin, EXCEPT excluded. Prints nothing when there is none.
highest_release_tag() {
  local name best=""
  while IFS= read -r name; do
    [[ "$name" != "${1:-}" ]] || continue
    is_release_tag "$name" || continue
    if [[ -z "$best" ]] || version_gt "$name" "$best"; then best="$name"; fi
  done
  printf '%s' "$best"
}

# previous_release_tag ROOT TAG — the highest release tag reachable from TAG
# in the checkout ROOT, TAG itself excluded (the base of TAG's release notes).
previous_release_tag() {
  git -C "$1" tag --merged "refs/tags/$2" --list 'v*' | highest_release_tag "$2"
}

# is_version_body BODY RELEASE — BODY is what /api/v1/version of the app built
# from commit RELEASE answers: {"release":"<sha>","tag":null} or, for an image
# built from a release tag, {"release":"<sha>","tag":"vX.Y.Z"}.
is_version_body() {
  local prefix="{\"release\":\"$2\",\"tag\":" rest tag
  [[ "$1" == "$prefix"* ]] || return 1
  rest="${1#"$prefix"}"
  [[ "$rest" != 'null}' ]] || return 0
  [[ "$rest" == '"'*'"}' ]] || return 1
  tag="${rest#'"'}"
  tag="${tag%'"}'}"
  is_release_tag "$tag"
}

# env_file_value KEY FILE — the last KEY=value in a compose .env file, with one
# pair of surrounding quotes removed. Prints nothing when absent.
env_file_value() {
  local line value
  [[ -f "$2" ]] || return 0
  line="$(grep -E "^$1=" "$2" | tail -n 1 || true)"
  [[ -n "$line" ]] || return 0
  value="${line#*=}"
  case "$value" in
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
    \'*\') value="${value#\'}"; value="${value%\'}" ;;
  esac
  printf '%s' "$value"
}

# env_file_set FILE KEY VALUE — replace (or append) KEY=VALUE, keeping the
# other lines and the file mode. A grep error (exit 2: unreadable file, ...)
# leaves FILE untouched instead of replacing it with a truncated copy.
env_file_set() {
  local file="$1" key="$2" value="$3" tmp status=0
  tmp="$(mktemp "$file.XXXXXX")"
  grep -vE "^$key=" "$file" >"$tmp" || status=$?
  if ((status > 1)); then
    rm -f "$tmp"
    die "could not read $file"
  fi
  printf '%s=%s\n' "$key" "$value" >>"$tmp"
  chmod "$(stat -c '%a' "$file" 2>/dev/null || stat -f '%Lp' "$file")" "$tmp"
  mv "$tmp" "$file"
}

# Compose project of the production stack. compose.yaml sets `name:`;
# COMPOSE_PROJECT_NAME overrides it (used by the local rehearsal).
compose_project() {
  printf '%s' "${COMPOSE_PROJECT_NAME:-steadum-production}"
}

# The app's database (DATABASE_URL in deploy/production/compose.yaml).
# Production starts on an empty one on a new db volume; nothing is imported
# from the legacy app.
# shellcheck disable=SC2034 # used by the scripts that source this file
APP_DATABASE="steadum_v1"

# container_database CONTAINER — the database named by the DATABASE_URL of a
# container ("steadum_v1" for the new app, "steadum" for the legacy one). The
# name is read after `@db:5432/` (both compose files use that host), so a
# password containing `/` does not matter. Prints only a plain identifier
# ([a-z_][a-z0-9_]*) and nothing otherwise, so no other part of the URL
# (the password) can reach a log or an error message.
container_database() {
  local name
  name="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" \
    | sed -n 's|^DATABASE_URL=.*@db:5432/\([^?]*\).*$|\1|p' | head -n 1)"
  if [[ "$name" =~ ^[a-z_][a-z0-9_]*$ ]]; then printf '%s\n' "$name"; fi
}

# database_exists DB_CONTAINER NAME — whether the Postgres in the db
# container has the database NAME. Fails (status 2) when psql fails.
database_exists() {
  local names
  names="$(docker exec "$1" psql -U steadum -d postgres -tAc \
    "SELECT datname FROM pg_database WHERE datname = '$2'")" || return 2
  grep -qx "$2" <<<"$names"
}

# service_container SERVICE [all] — container id of a compose service of the
# production project, found by label so it works whatever compose.yaml (new
# or legacy) is on disk. One-off containers (`docker compose run`) never
# count. With "all", stopped containers count too.
service_container() {
  local flag="-q"
  [[ "${2:-}" == all ]] && flag="-aq"
  docker ps "$flag" \
    --filter "label=com.docker.compose.project=$(compose_project)" \
    --filter "label=com.docker.compose.service=$1" \
    --filter "label=com.docker.compose.oneoff=False" | head -n 1
}

# acquire_deploy_lock DIR — only one deploy or rollback at a time on the
# host. The lock is a directory holding the owner's pid (mkdir is atomic and
# needs no extra tool); a lock whose pid is gone is taken over. Released on
# exit. A nested call (rollback from a deploy) inherits the held lock.
acquire_deploy_lock() {
  local lock="$1/.deploy.lock" pid
  [[ "${STEADUM_DEPLOY_LOCK_HELD:-}" == 1 ]] && return 0
  if ! mkdir "$lock" 2>/dev/null; then
    pid="$(cat "$lock/pid" 2>/dev/null || true)"
    [[ -n "$pid" ]] || die "lock $lock exists without an owner; if no deploy is running, remove it"
    if kill -0 "$pid" 2>/dev/null; then
      die "another deploy or rollback is running (pid $pid, lock $lock)"
    fi
    log "taking over the stale lock $lock (pid $pid is gone)"
    rm -rf "$lock"
    mkdir "$lock" || die "could not take the lock $lock"
  fi
  printf '%s\n' "$$" >"$lock/pid"
  STEADUM_DEPLOY_LOCK_HELD=1
  export STEADUM_DEPLOY_LOCK_HELD
  # shellcheck disable=SC2064 # expand the path now
  trap "rm -rf '$lock'" EXIT
}

# Backend network of deploy/production/compose.yaml (the rehearsal rewrites
# these together with the compose files so it never overlaps production's
# or prod-local's subnet on one machine).
# shellcheck disable=SC2034 # used by the scripts that source this file
BACKEND_SUBNET="172.30.0.0/24"
BACKEND_IP_RANGE="172.30.0.128/25"

# ensure_backend_ip_range FILE — the backend network must keep dynamic
# addresses off Caddy's fixed .2 address (B-070: without ip_range, db/app
# started first take it and Caddy fails with "Address already in use").
# compose files from before the rebuild lack the ip_range; add it under the
# backend subnet. Fails when the subnet line is not found. Only the rehearsal
# uses it, to start the pre-rebuild stack that production runs today.
ensure_backend_ip_range() {
  local file="$1" tmp
  awk -v range="$BACKEND_IP_RANGE" '
    { line = $0; gsub(/^[ \t]+|[ \t]+$/, "", line) }
    line == "ip_range: " range { found = 1 }
    END { exit found ? 0 : 1 }
  ' "$file" && return 0
  tmp="$(mktemp "$file.XXXXXX")"
  if ! awk -v subnet="$BACKEND_SUBNET" -v range="$BACKEND_IP_RANGE" '
    { print; line = $0; gsub(/^[ \t]+|[ \t]+$/, "", line) }
    line == "- subnet: " subnet {
      match($0, /^[ \t]*/)
      print substr($0, 1, RLENGTH) "  ip_range: " range
      found = 1
    }
    END { exit found ? 0 : 1 }
  ' "$file" >"$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  mv "$tmp" "$file"
}

# release_bundle_files ROOT — the files release.sh and deploy-tag.sh copy to
# the host as one release bundle (also staged by the rehearsal).
release_bundle_files() {
  local root="$1"
  printf '%s\n' \
    "$root/deploy/production/compose.yaml" \
    "$root/deploy/caddy/Caddyfile" \
    "$root/deploy/production/steadum-backup.service" \
    "$root/deploy/production/steadum-backup.timer" \
    "$root/deploy/release/lib.sh" \
    "$root/deploy/release/remote-deploy.sh" \
    "$root/deploy/release/backup-production.sh" \
    "$root/deploy/release/restore-backup.sh" \
    "$root/deploy/release/rollback-production.sh"
}

# deploy_release REFERENCE SHA RELEASE_TAG FILE... — the operator side of
# `make release` and `make deploy`: copy the release bundle FILE... to
# <PRODUCTION_DIR>/releases/<SHA>/ over scp, then run its remote-deploy.sh over
# ssh with the digest-pinned REFERENCE (backup, replace, health checks,
# rollback on failure). RELEASE_TAG (empty for `make release`) is the tag the
# app must report. Reads PRODUCTION_HOST, PRODUCTION_USER, PRODUCTION_DIR,
# SSH_CMD, SCP_CMD and STEADUM_DEPLOY_WITHOUT_APP_DATABASE (release.sh). Dies
# on failure; returns once the release is live.
deploy_release() {
  local reference="$1" sha="$2" release_tag="$3" target remote_dir bundle remote_env status=0
  shift 3
  local -a ssh scp
  read -r -a ssh <<<"${SSH_CMD:-ssh}"
  read -r -a scp <<<"${SCP_CMD:-scp}"
  target="${PRODUCTION_USER:-ubuntu}@$PRODUCTION_HOST"
  remote_dir="${PRODUCTION_DIR:-/opt/steadum}"
  bundle="$remote_dir/releases/$sha"

  "${ssh[@]}" "$target" "mkdir -p $(printf '%q' "$bundle")" || die "cannot reach $target"
  "${scp[@]}" "$@" "$target:$bundle/" || die "copying the release bundle failed"

  log "deploying $sha on $PRODUCTION_HOST"
  remote_env="STEADUM_DIR=$(printf '%q' "$remote_dir")"
  if [[ "${STEADUM_DEPLOY_WITHOUT_APP_DATABASE:-}" == 1 ]]; then
    remote_env+=" STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1"
  fi
  if [[ -n "$release_tag" ]]; then
    remote_env+=" STEADUM_RELEASE_TAG=$(printf '%q' "$release_tag")"
  fi
  "${ssh[@]}" "$target" "$remote_env bash $(printf '%q' "$bundle/remote-deploy.sh") $(printf '%q' "$reference") $sha" \
    || status=$?
  case "$status" in
    0) ;;
    3) die "release $sha is live, but installing the backup timer failed (see the output above)" ;;
    *) die "deploy of $sha failed (exit $status); see the output above for whether it was rolled back" ;;
  esac
}
