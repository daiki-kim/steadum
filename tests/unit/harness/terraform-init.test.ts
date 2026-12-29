import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * scripts/terraform-init.sh (FIX-38): `make infra-check` gives the same
 * result offline once the locked providers are cached. A plain init asks the
 * registry even with a full cache, so the cached case must use -plugin-dir;
 * an empty cache offline must fail with a message that says what to do.
 * Terraform is a fake on PATH that logs every call.
 */

const SCRIPT = path.resolve(import.meta.dirname, "../../../scripts/terraform-init.sh");

const LOCK = `# This file is maintained automatically by "terraform init".
provider "registry.terraform.io/hashicorp/aws" {
  version     = "6.62.0"
  constraints = "~> 6.0"
  hashes = [
    "h1:AAAA=",
  ]
}

provider "registry.terraform.io/hashicorp/random" {
  version = "3.7.2"
  hashes = [
    "h1:BBBB=",
  ]
}
`;

const FAKE_TERRAFORM = `#!/usr/bin/env bash
printf '%s\\n' "CHECKPOINT_DISABLE=\${CHECKPOINT_DISABLE:-} $*" >>"$FAKE_LOG"
for arg in "$@"; do
  case "$arg" in
    version) printf '{\\n  "terraform_version": "1.12.1",\\n  "platform": "linux_amd64",\\n  "provider_selections": {}\\n}\\n'; exit 0 ;;
    init) echo "fake init output"; exit "\${FAKE_INIT_EXIT:-0}" ;;
  esac
done
exit 0
`;

let root: string;
let config: string;
let cache: string;
let log: string;

function cacheProvider(source: string, version: string, platform = "linux_amd64") {
  const dir = path.join(cache, source, version, platform);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `terraform-provider-${source.split("/").pop()}_v${version}_x5`), "");
}

function run(env: Record<string, string> = {}) {
  try {
    const stdout = execFileSync("bash", [SCRIPT, config], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { NODE_ENV: "test", PATH: `${path.join(root, "bin")}:/usr/bin:/bin`, FAKE_LOG: log, TF_PLUGIN_CACHE_DIR: cache, ...env },
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const e = error as { status: number; stdout: string; stderr: string };
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
}

const inits = () =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.includes(" init "));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "FIX-38-terraform-init-"));
  config = path.join(root, "config");
  cache = path.join(root, "cache");
  log = path.join(root, "terraform.log");
  mkdirSync(config);
  mkdirSync(path.join(root, "bin"));
  writeFileSync(path.join(config, ".terraform.lock.hcl"), LOCK);
  writeFileSync(path.join(root, "bin", "terraform"), FAKE_TERRAFORM);
  chmodSync(path.join(root, "bin", "terraform"), 0o755);
  writeFileSync(log, "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scripts/terraform-init.sh", () => {
  it("uses only the cache (-plugin-dir) when it holds every locked provider for this platform", () => {
    cacheProvider("registry.terraform.io/hashicorp/aws", "6.62.0");
    cacheProvider("registry.terraform.io/hashicorp/random", "3.7.2");
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`providers from ${cache}, no registry access`);
    expect(inits()).toEqual([`CHECKPOINT_DISABLE=1 -chdir=${config} init -backend=false -input=false -lockfile=readonly -no-color -plugin-dir=${cache}`]);
  });

  it.each([
    ["one locked provider is not cached", () => cacheProvider("registry.terraform.io/hashicorp/aws", "6.62.0"), "registry.terraform.io/hashicorp/random 3.7.2 (linux_amd64)"],
    [
      "the cached version is not the locked one",
      () => {
        cacheProvider("registry.terraform.io/hashicorp/aws", "6.61.0");
        cacheProvider("registry.terraform.io/hashicorp/random", "3.7.2");
      },
      "registry.terraform.io/hashicorp/aws 6.62.0 (linux_amd64)",
    ],
    [
      "the cache holds the provider for another platform only",
      () => {
        cacheProvider("registry.terraform.io/hashicorp/aws", "6.62.0", "darwin_arm64");
        cacheProvider("registry.terraform.io/hashicorp/random", "3.7.2");
      },
      "registry.terraform.io/hashicorp/aws 6.62.0 (linux_amd64)",
    ],
  ])("fetches from the registry when %s", (_, fill, missing) => {
    fill();
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`fetching from the registry: ${missing}`);
    expect(inits()).toEqual([`CHECKPOINT_DISABLE=1 -chdir=${config} init -backend=false -input=false -lockfile=readonly -no-color`]);
  });

  it("fails offline with an empty cache, naming what is missing and how to fill the cache", () => {
    const result = run({ FAKE_INIT_EXIT: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fake init output");
    expect(result.stderr).toContain(
      `infra-check: FAIL: terraform init could not fetch registry.terraform.io/hashicorp/aws 6.62.0 (linux_amd64), registry.terraform.io/hashicorp/random 3.7.2 (linux_amd64) from the registry (offline?). Run 'make infra-check' once with network access to fill the provider cache (${cache}); later runs then need no network.`,
    );
  });

  it("fails, never skips, when the cached providers are refused", () => {
    cacheProvider("registry.terraform.io/hashicorp/aws", "6.62.0");
    cacheProvider("registry.terraform.io/hashicorp/random", "3.7.2");
    const result = run({ FAKE_INIT_EXIT: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`infra-check: FAIL: terraform init could not use the cached providers in ${cache}`);
  });

  it("fetches from the registry when no cache directory is configured", () => {
    const result = run({ TF_PLUGIN_CACHE_DIR: "" });
    expect(result.status).toBe(0);
    expect(inits()).toEqual([`CHECKPOINT_DISABLE=1 -chdir=${config} init -backend=false -input=false -lockfile=readonly -no-color`]);
  });
});
