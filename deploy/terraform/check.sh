#!/usr/bin/env bash
# `make infra-check`: static checks for deploy/terraform. Never contacts AWS and
# never plans: only `terraform fmt`, `terraform init -backend=false` (links
# the pinned provider into deploy/terraform/.terraform, git-ignored),
# `terraform validate` and `terraform console` on locals that do not depend on
# any resource.
#
# State: `terraform init -backend=false` and `terraform console` both read the
# local backend's terraform.tfstate in their working directory (console also
# takes its lock) -- and the operator's main checkout holds the real
# Production state there. So init, validate and console run in a throwaway
# copy of the configuration that has no state file, keeping the downloaded
# provider in deploy/terraform/.terraform via TF_DATA_DIR; only `fmt` runs on
# deploy/terraform itself. The real state is never opened, locked or written.
# init uses -lockfile=readonly, so a stale .terraform.lock.hcl fails the check.
#
# Provider cache: `make infra-check` exports TF_PLUGIN_CACHE_DIR (default
# ~/.terraform.d/plugin-cache) so every worktree links the ~790MB provider from
# one copy. Terraform does not lock the cache, so init runs under a mkdir lock
# in the cache directory: with an empty cache, parallel worktrees would
# otherwise all download into it at once. Once the cache holds the locked
# provider, init reads it with -plugin-dir and needs no network
# (scripts/terraform-init.sh, FIX-38), so the check gives the same result
# offline.
#
# Besides fmt/validate it pins the parts of the configuration that the
# production compose stack (deploy/production/compose.yaml) relies on:
#   - the Lightsail firewall opens exactly 22/tcp, 80/tcp, 443/tcp, 443/udp
#     (Caddy is the only published service; the old 8080 must not come back);
#     80/443 are open to 0.0.0.0/0, 22 takes only var.operator_cidrs plus the
#     "lightsail-connect" alias, no port has IPv6 CIDRs, and the instance is
#     IPv4-only (ip_address_type = "ipv4")
#   - var.operator_cidrs has no default and rejects 0.0.0.0/0, prefixes
#     shorter than /16, non-network addresses, IPv6 and an empty list
#   - every statement of the backup IAM policy carries the aws:SourceIp
#     condition on the static IP, and the backup lifecycle rule aborts
#     incomplete multipart uploads and keeps noncurrent versions for 1 day
#     (deleted data stays at most backup_retention_days + 1, SEC-7)
#   - the rendered user-data is valid sh, installs Docker + Compose v2 and the
#     AWS CLI, prepares /opt/steadum for the ubuntu user, installs the backup
#     service/timer from deploy/production verbatim and enables the timer, and
#     no longer installs Node.js on the host
#   - user-data writes the sshd drop-in (no passwords, no root login) and
#     installs the AWS CLI only after gpg verified its signature against the
#     embedded key, whose fingerprint this script recomputes
#   - lifecycle guards: the instance keeps ignore_changes = [user_data] (so a
#     user-data edit never replaces the host) and prevent_destroy, as do the
#     static IP, the backup bucket and the steadum.com zone
# A missing terraform binary, or an unreachable registry while the cache lacks
# the locked provider, fails the check; it is never skipped (see B-073).
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$dir/../.." && pwd)"
production="$(cd "$dir/../production" && pwd)"
failures=0

fail() {
  printf 'infra-check: FAIL: %s\n' "$1" >&2
  failures=$((failures + 1))
}

command -v terraform >/dev/null 2>&1 || {
  echo 'infra-check: terraform is required (https://developer.hashicorp.com/terraform/install)' >&2
  exit 1
}

# No update check against checkpoint-api.hashicorp.com (offline runs, FIX-38).
export CHECKPOINT_DISABLE=1

tf() { terraform -chdir="$dir" "$@"; }
# Runs terraform in the stateless copy (see "State" above).
tfcopy() { TF_DATA_DIR="$dir/.terraform" terraform -chdir="$work/terraform" "$@"; }

work="$(mktemp -d)"
lock=""
cleanup() {
  [ -z "$lock" ] || rm -f "$lock/pid"
  [ -z "$lock" ] || rmdir "$lock" 2>/dev/null || true
  rm -f "$work"/terraform/* "$work"/terraform/.terraform.lock.hcl "$work"/production/* "$work"/user-data.sh "$work"/key.bin
  rmdir "$work"/terraform "$work"/production "$work" 2>/dev/null || true
}
trap cleanup EXIT

# Serializes `terraform init` across worktrees sharing TF_PLUGIN_CACHE_DIR.
# A lock whose owner process is gone (killed run) is taken over.
acquire_cache_lock() {
  [ -n "${TF_PLUGIN_CACHE_DIR:-}" ] || return 0
  mkdir -p "$TF_PLUGIN_CACHE_DIR"
  local candidate="$TF_PLUGIN_CACHE_DIR/.steadum-init.lock" waited=0 owner
  until mkdir "$candidate" 2>/dev/null; do
    owner="$(cat "$candidate/pid" 2>/dev/null || true)"
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      echo "infra-check: removing stale provider cache lock (pid $owner)" >&2
      rm -f "$candidate/pid"
      rmdir "$candidate" 2>/dev/null || true
      continue
    fi
    if [ "$waited" -ge 900 ]; then
      echo "infra-check: timed out waiting for $candidate (remove it if no terraform init is running)" >&2
      exit 1
    fi
    sleep 1
    waited=$((waited + 1))
  done
  lock="$candidate"
  echo $$ >"$lock/pid"
}

release_cache_lock() {
  [ -n "$lock" ] || return 0
  rm -f "$lock/pid"
  rmdir "$lock"
  lock=""
}

# Copy of the configuration with no state file, for `terraform console`.
mkdir "$work/terraform" "$work/production"
cp "$dir"/*.tf "$dir"/*.tftpl "$dir/.terraform.lock.hcl" "$work/terraform/"
cp "$production/steadum-backup.service" "$production/steadum-backup.timer" "$work/production/"

# Stand-in for the operator's terraform.tfvars: two documentation-range
# networks (RFC 5737), so the check sees the whole list reach port 22.
test_operator_cidrs='["198.51.100.7/32","203.0.113.0/24"]'

# Evaluates one string expression against the configuration (no state, no
# provider calls) and prints the raw result. `console` prints strings
# HCL-quoted (and escapes `${`), so the value travels base64-encoded.
console() {
  local out
  out="$(printf 'base64encode(%s)\n' "$1" | tfcopy console -var "operator_cidrs=$test_operator_cidrs" 2>&1)" || {
    printf '%s\n' "$out" >&2
    return 1
  }
  out="${out#\"}"
  printf '%s' "${out%\"}" | base64 -d
}

echo 'infra-check: terraform fmt -check'
tf fmt -check -recursive -diff || fail 'terraform fmt -check reported unformatted files'

acquire_cache_lock
TF_DATA_DIR="$dir/.terraform" "$repo/scripts/terraform-init.sh" "$work/terraform"
release_cache_lock

echo 'infra-check: terraform validate'
validate="$(tfcopy validate -json -no-color)" || true
if [ "$(printf '%s' "$validate" | jq -r '.valid')" != "true" ]; then
  printf '%s\n' "$validate" >&2
  fail 'terraform validate did not report a valid configuration'
fi

echo 'infra-check: public ports'
# Each entry reads <ports>/<protocol>:<IPv4 CIDRs>|<IPv6 CIDRs>|<aliases>.
# shellcheck disable=SC2016 # Terraform expression; ${...} must reach terraform console unexpanded
ports="$(console 'jsonencode(sort([for p in local.public_ports : "${p.from_port}-${p.to_port}/${p.protocol}:${join(",", p.cidrs)}|${join(",", p.ipv6_cidrs)}|${join(",", p.cidr_list_aliases)}"]))')" ||
  fail 'could not evaluate local.public_ports'
expected='["22-22/tcp:198.51.100.7/32,203.0.113.0/24||lightsail-connect","443-443/tcp:0.0.0.0/0||","443-443/udp:0.0.0.0/0||","80-80/tcp:0.0.0.0/0||"]'
if [ "${ports:-}" != "$expected" ]; then
  fail "public ports are ${ports:-<none>}, expected $expected"
fi
if ! grep -Eq 'for_each[[:space:]]*=[[:space:]]*local\.public_ports' "$dir/main.tf"; then
  fail 'aws_lightsail_instance_public_ports does not take its port_info from local.public_ports'
fi
for attribute in cidrs ipv6_cidrs cidr_list_aliases; do
  grep -Eq "^[[:space:]]*${attribute}[[:space:]]*=[[:space:]]*port_info\.value\.$attribute$" "$dir/main.tf" ||
    fail "port_info does not set $attribute from local.public_ports"
done

echo 'infra-check: operator_cidrs validation'
# `terraform console` reports a failed variable validation as an error
# diagnostic but still exits 0, so the outcome is read from its output.
operator_cidrs_with() {
  printf 'var.operator_cidrs\n' | tfcopy console -var "operator_cidrs=$1" 2>&1 || true
}
for rejected in '["0.0.0.0/0"]' '["198.51.100.7/32","0.0.0.0/0"]' '["10.0.0.0/8"]' '[]' \
  '["198.51.100.7"]' '["198.51.100.7/24"]' '["2001:db8::/64"]' '["::/0"]'; do
  operator_cidrs_with "$rejected" | grep -q 'Invalid value for variable' ||
    fail "operator_cidrs accepted $rejected"
done
for accepted in '["198.51.100.7/32"]' '["203.0.113.0/24","198.51.0.0/16"]'; do
  out="$(operator_cidrs_with "$accepted")"
  if printf '%s\n' "$out" | grep -q 'Error'; then
    printf '%s\n' "$out" >&2
    fail "operator_cidrs rejected $accepted"
  fi
done
# With no value and no default, console shows the variable as unknown; a
# default would print it instead.
out="$(printf 'var.operator_cidrs\n' | tfcopy console 2>&1 || true)"
if [ "$out" != '(known after apply)' ]; then
  printf '%s\n' "$out" >&2
  fail 'var.operator_cidrs must have no default (set it only in terraform.tfvars)'
fi

echo 'infra-check: lifecycle guards'
# Prints the body of `resource "<type>" "<name>" {` up to its closing `}` at
# column 0 (terraform fmt keeps top-level blocks that way).
resource_block() {
  awk -v header="resource \"$1\" \"$2\" {" '
    $0 == header { inside = 1; next }
    inside && $0 == "}" { exit }
    inside { print }
  ' "$dir/main.tf"
}
for resource in aws_lightsail_instance.steadum aws_lightsail_static_ip.steadum aws_s3_bucket.backups aws_route53_zone.steadum; do
  block="$(resource_block "${resource%%.*}" "${resource#*.}")"
  if [ -z "$block" ]; then
    fail "resource $resource not found in main.tf"
  elif ! printf '%s\n' "$block" | grep -Eq '^[[:space:]]*prevent_destroy[[:space:]]*=[[:space:]]*true[[:space:]]*$'; then
    fail "$resource must keep lifecycle { prevent_destroy = true }"
  fi
done
if ! resource_block aws_lightsail_instance steadum |
  grep -Eq '^[[:space:]]*ignore_changes[[:space:]]*=[[:space:]]*\[[[:space:]]*user_data[[:space:]]*\][[:space:]]*$'; then
  fail 'aws_lightsail_instance.steadum must keep ignore_changes = [user_data] (a user-data change would otherwise replace the host)'
fi
# Without an IPv6 address no port rule can expose the host over IPv6; an empty
# ipv6_cidrs alone is not visible in a plan (Optional+Computed).
if ! resource_block aws_lightsail_instance steadum |
  grep -Eq '^[[:space:]]*ip_address_type[[:space:]]*=[[:space:]]*"ipv4"[[:space:]]*$'; then
  fail 'aws_lightsail_instance.steadum must set ip_address_type = "ipv4"'
fi

echo 'infra-check: backup IAM policy and bucket lifecycle'
if ! grep -Eq '^[[:space:]]*backup_source_ip[[:space:]]*=[[:space:]]*\["\$\{aws_lightsail_static_ip\.steadum\.ip_address\}/32"\]$' "$dir/main.tf"; then
  # shellcheck disable=SC2016 # literal Terraform interpolation in the message
  fail 'local.backup_source_ip must be ["${aws_lightsail_static_ip.steadum.ip_address}/32"]'
fi
policy="$(resource_block aws_iam_user_policy backup)"
statements="$(printf '%s\n' "$policy" | grep -Ec '^[[:space:]]*Sid[[:space:]]*=' || true)"
conditioned="$(printf '%s\n' "$policy" | grep -Ec '^[[:space:]]*IpAddress[[:space:]]*=[[:space:]]*\{[[:space:]]*"aws:SourceIp"[[:space:]]*=[[:space:]]*local\.backup_source_ip[[:space:]]*\}$' || true)"
if [ "$statements" -eq 0 ] || [ "$statements" != "$conditioned" ]; then
  fail "aws_iam_user_policy.backup has $statements statement(s) but $conditioned aws:SourceIp condition(s); every statement needs one"
fi
resource_block aws_s3_bucket_lifecycle_configuration backups |
  awk '/abort_incomplete_multipart_upload[[:space:]]*\{/ { inside = 1; next } inside && /days_after_initiation[[:space:]]*=[[:space:]]*[1-9]/ { found = 1 } inside && /\}/ { inside = 0 } END { exit !found }' ||
  fail 'the backup lifecycle rule must abort incomplete multipart uploads'
resource_block aws_s3_bucket_lifecycle_configuration backups |
  awk '/noncurrent_version_expiration[[:space:]]*\{/ { inside = 1; next } inside && /noncurrent_days[[:space:]]*=[[:space:]]*1[[:space:]]*$/ { found = 1 } inside && /\}/ { inside = 0 } END { exit !found }' ||
  fail 'the backup lifecycle rule must expire noncurrent versions after 1 day (the withdrawal copy promises about 5 weeks)'
if grep -Eiq 'oidc|github actions' "$dir"/*.tf; then
  fail 'deploy/terraform still mentions OIDC or GitHub Actions, which this configuration no longer uses'
fi

# Prints the 40-hex-digit v4 fingerprint of the first (primary) key packet in
# an ASCII-armored OpenPGP public key read from stdin: SHA-1 over 0x99, the
# two-byte body length and the packet body (RFC 4880 section 12.2). Only the
# old-format header with a two-byte length (0x99, which AWS's RSA-4096 key
# uses) is supported; anything else returns 1 and fails the check.
openpgp_fingerprint() {
  local binary tag length
  binary="$work/key.bin"
  sed -e '1,/^$/d' -e '/^=/,$d' | base64 -d >"$binary"
  tag="$(od -An -tu1 -N1 "$binary" | tr -d ' ')"
  if [ "$tag" != 153 ]; then
    rm -f "$binary"
    return 1
  fi
  length="$(od -An -tu1 -j1 -N2 "$binary" | awk 'NF { print $1 * 256 + $2 }')"
  { printf '\231'; head -c 3 "$binary" | tail -c 2; head -c $((3 + length)) "$binary" | tail -c "$length"; } |
    shasum -a 1 | awk '{ print toupper($1) }'
  rm -f "$binary"
}

echo 'infra-check: user-data'
user_data_file="$work/user-data.sh"
if console 'local.user_data' >"$user_data_file"; then
  if ! grep -Eq 'user_data[[:space:]]*=[[:space:]]*local\.user_data' "$dir/main.tf"; then
    fail 'aws_lightsail_instance.steadum does not use local.user_data'
  fi
  sh -n "$user_data_file" || fail 'rendered user-data is not valid sh'
  [ "$(head -n 1 "$user_data_file")" = '#!/bin/sh' ] || fail 'user-data must start with #!/bin/sh'
  grep -qx 'set -eu' "$user_data_file" || fail 'user-data must run with set -eu'

  install_line="$(grep -E '^apt-get install ' "$user_data_file" || true)"
  for pkg in docker.io docker-compose-v2 ca-certificates curl unzip; do
    printf '%s\n' "$install_line" | grep -Eq "(^| )$pkg( |$)" || fail "user-data does not install $pkg"
  done
  if printf '%s\n' "$install_line" | grep -Eq '(^| )(nodejs|npm)( |$)'; then
    fail 'user-data installs Node.js; the app runs in the container and host scripts must not need it'
  fi
  grep -q '/tmp/aws/install' "$user_data_file" || fail 'user-data does not install the AWS CLI (backups upload to S3)'
  printf '%s\n' "$install_line" | grep -Eq '(^| )gnupg( |$)' || fail 'user-data does not install gnupg (it verifies the AWS CLI signature)'

  # sshd drop-in: exactly these three settings, in a file that sorts before
  # 50-cloud-init.conf (sshd keeps the first value it reads), syntax-checked
  # and applied before anything else runs.
  dropin="$(awk '
    $0 == "cat > /etc/ssh/sshd_config.d/00-steadum.conf <<'"'"'SSHD'"'"'" { inside = 1; next }
    inside && $0 == "SSHD" { exit }
    inside { print }
  ' "$user_data_file")"
  expected_dropin="$(printf '%s\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin no')"
  [ "$dropin" = "$expected_dropin" ] ||
    fail "user-data must write /etc/ssh/sshd_config.d/00-steadum.conf with exactly: $(printf '%s' "$expected_dropin" | tr '\n' ';')"
  sshd_test_line="$(grep -nx 'sshd -t' "$user_data_file" | head -n 1 | cut -d: -f1 || true)"
  run_sshd_line="$(grep -nx 'install -d -m 0755 /run/sshd' "$user_data_file" | head -n 1 | cut -d: -f1 || true)"
  if [ -z "$sshd_test_line" ]; then
    fail 'user-data must check the sshd configuration (sshd -t)'
  elif [ -z "$run_sshd_line" ] || [ "$run_sshd_line" -ge "$sshd_test_line" ]; then
    # sshd -t fails without /run/sshd, which a socket-activated sshd has not created yet.
    fail 'user-data must create /run/sshd (install -d -m 0755 /run/sshd) before sshd -t'
  fi
  grep -qx 'systemctl try-reload-or-restart ssh.service' "$user_data_file" || fail 'user-data must reload sshd after writing the drop-in'

  # AWS CLI: the zip and its .sig are downloaded, gpg verifies them against
  # the embedded key with the pinned fingerprint, and only then is it installed.
  aws_cli_fingerprint='FB5DB77FD5C118B80511ADA8A6310ACC4672475C'
  grep -qx "aws_cli_fingerprint=$aws_cli_fingerprint" "$user_data_file" || fail "user-data must pin the AWS CLI key fingerprint $aws_cli_fingerprint"
  embedded_key="$(awk '
    $0 == "cat > /tmp/aws-cli-public-key.asc <<'"'"'KEY'"'"'" { inside = 1; next }
    inside && $0 == "KEY" { exit }
    inside { print }
  ' "$user_data_file")"
  embedded_fingerprint="$(printf '%s\n' "$embedded_key" | openpgp_fingerprint || true)"
  [ "$embedded_fingerprint" = "$aws_cli_fingerprint" ] ||
    fail "the AWS CLI key embedded in user-data has fingerprint ${embedded_fingerprint:-<unreadable>}, expected $aws_cli_fingerprint"
  # shellcheck disable=SC2016 # literal shell expansion in the rendered user-data
  grep -q 'awscli-exe-${aws_arch}.zip.sig' "$user_data_file" || fail 'user-data does not download the AWS CLI signature'
  verify_line="$(grep -n -- '--status-fd 1 --verify /tmp/awscliv2.zip.sig /tmp/awscliv2.zip' "$user_data_file" | head -n 1 | cut -d: -f1 || true)"
  # shellcheck disable=SC2016 # literal shell expansion in the rendered user-data
  validsig_line="$(grep -n 'VALIDSIG .*\$aws_cli_fingerprint' "$user_data_file" | head -n 1 | cut -d: -f1 || true)"
  unzip_line="$(grep -n '^unzip -q /tmp/awscliv2.zip' "$user_data_file" | head -n 1 | cut -d: -f1 || true)"
  if [ -z "$verify_line" ] || [ -z "$validsig_line" ] || [ -z "$unzip_line" ] ||
    [ "$verify_line" -ge "$unzip_line" ] || [ "$validsig_line" -ge "$unzip_line" ]; then
    fail 'user-data must verify the AWS CLI signature (gpg --verify and a VALIDSIG match on the pinned fingerprint) before unzipping it'
  fi

  grep -Eq '^install -d -m 0750 -o ubuntu -g ubuntu /opt/steadum /opt/steadum/releases /opt/steadum/backups$' "$user_data_file" ||
    fail '/opt/steadum and its releases/backups directories must be created owned by ubuntu (mode 0750)'

  # The unit files are embedded from deploy/production, byte for byte.
  for unit in steadum-backup.service steadum-backup.timer; do
    embedded="$(awk -v target="/etc/systemd/system/$unit" '
      $0 ~ "^cat > " target " <<.UNIT.$" { inside = 1; next }
      inside && $0 == "UNIT" { inside = 0; exit }
      inside { print }
    ' "$user_data_file")"
    if [ "$embedded" != "$(cat "$production/$unit")" ]; then
      fail "user-data does not install $unit identical to deploy/production/$unit"
    fi
  done
  grep -qx 'systemctl daemon-reload' "$user_data_file" || fail 'user-data does not reload systemd after installing units'
  grep -qx 'systemctl enable --now steadum-backup.timer' "$user_data_file" || fail 'user-data does not enable the backup timer'
  grep -qx 'systemctl enable --now docker' "$user_data_file" || fail 'user-data does not enable docker'
  grep -qx 'usermod -aG docker ubuntu' "$user_data_file" || fail 'user-data does not add ubuntu to the docker group'
else
  fail 'could not evaluate local.user_data'
fi

echo 'infra-check: .gitignore'
# Skipped only outside a git checkout (e.g. an exported copy of deploy/).
if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  for path in deploy/terraform/.terraform.tfstate.lock.info deploy/terraform/terraform.tfstate \
    deploy/terraform/terraform.tfstate.backup deploy/terraform/terraform.tfvars deploy/terraform/production.tfplan \
    deploy/terraform/override.tf deploy/terraform/override.tf.json deploy/terraform/ports_override.tf \
    deploy/terraform/ports_override.tf.json operator.pem deploy/operator.key; do
    git -C "$dir/../.." check-ignore -q --no-index "$path" || fail ".gitignore does not ignore $path"
  done
else
  echo 'infra-check: not a git checkout; .gitignore check skipped'
fi

if [ "$failures" -ne 0 ]; then
  printf 'infra-check: %d check(s) failed\n' "$failures" >&2
  exit 1
fi
echo 'infra-check: all checks passed'
