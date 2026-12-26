// Release / rollback / backup scripts (deploy/release) driven end to end with
// fake docker, ssh, scp, aws, curl and sudo (tests/unit/release/fakes). The
// "production host" is a temporary directory on this machine; nothing here
// talks to a registry, a daemon or a remote host.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const fakes = fileURLToPath(new URL("./fakes", import.meta.url));

const NEW_DIGEST = `sha256:${"a".repeat(64)}`;
const PREV_IMAGE = `ghcr.io/example/steadum@sha256:${"b".repeat(64)}`;
const PREV_RELEASE = "c".repeat(40);
const GHCR_IMAGE = "ghcr.io/example/steadum";
const NEW_IMAGE = `${GHCR_IMAGE}@${NEW_DIGEST}`;

// Every test spawns bash (and the fakes spawn more). Under the parallel load of
// `make verify` that can take longer than the default 5 s, so each test and the
// hooks that shell out get their own generous timeout.
const SHELL = { timeout: 30_000 };

// The networks block of the compose.yaml from before the rebuild
// (legacy-v1:deploy/production/compose.yaml): backend has no ip_range.
const LEGACY_COMPOSE = [
  "# legacy compose",
  "networks:",
  "  edge:",
  "  backend:",
  "    internal: true",
  "    ipam:",
  "      config:",
  "        - subnet: 172.30.0.0/24",
  "",
].join("\n");
const LEGACY_COMPOSE_WITH_RANGE = LEGACY_COMPOSE.replace(
  "        - subnet: 172.30.0.0/24\n",
  "        - subnet: 172.30.0.0/24\n          ip_range: 172.30.0.128/25\n",
);
// The compose.yaml of the previous release of the new app (already has ip_range).
const PREV_COMPOSE = LEGACY_COMPOSE_WITH_RANGE.replace("# legacy compose", "# previous compose");

let work: string;
let repo: string;
let sha: string;

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Copies the git-tracked files under `dir` of the checkout at `from` into `to`,
 * as they are in the working tree (uncommitted edits to tracked files included).
 * Ignored and untracked files are left behind: a real checkout's deploy/ holds
 * `.terraform` (hundreds of MB), the production state, tfvars and plans.
 */
function copyTracked(from: string, dir: string, to: string) {
  const files = git(from, "ls-files", "-z", "--", dir).split("\0").filter(Boolean);
  for (const file of files) {
    const source = path.join(from, file);
    if (!existsSync(source)) continue; // deleted in the working tree, not yet committed
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    cpSync(source, path.join(to, file));
  }
}

// A clean git checkout holding this worktree's tracked deploy/ files, so
// release.sh sees a committed tree regardless of the worktree's state.
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "steadum-release-test-"));
  repo = path.join(work, "repo");
  mkdirSync(repo);
  copyTracked(root, "deploy", repo);
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
  sha = git(repo, "rev-parse", "HEAD");
}, SHELL.timeout);

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("the fixture checkout", () => {
  it("copies only tracked deploy/ files, never ignored ones such as .terraform or the state", () => {
    const source = mkdtempSync(path.join(work, "source-"));
    git(source, "init", "-q");
    mkdirSync(path.join(source, "deploy", "terraform", ".terraform"), { recursive: true });
    writeFileSync(path.join(source, ".gitignore"), "deploy/terraform/.terraform/\ndeploy/terraform/terraform.tfstate\n");
    writeFileSync(path.join(source, "deploy", "terraform", "main.tf"), "# committed\n");
    git(source, "add", ".");
    git(source, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "source");
    writeFileSync(path.join(source, "deploy", "terraform", "main.tf"), "# edited, not committed\n");
    writeFileSync(path.join(source, "deploy", "terraform", ".terraform", "x"), "provider\n");
    writeFileSync(path.join(source, "deploy", "terraform", "terraform.tfstate"), "{}\n");
    writeFileSync(path.join(source, "deploy", "untracked.txt"), "not added\n");

    const target = path.join(source, "..", `${path.basename(source)}-copy`);
    copyTracked(source, "deploy", target);

    expect(existsSync(path.join(target, "deploy", "terraform", ".terraform"))).toBe(false);
    expect(existsSync(path.join(target, "deploy", "terraform", "terraform.tfstate"))).toBe(false);
    expect(existsSync(path.join(target, "deploy", "untracked.txt"))).toBe(false);
    expect(readFileSync(path.join(target, "deploy", "terraform", "main.tf"), "utf8")).toBe("# edited, not committed\n");
  }, SHELL.timeout);

  it("holds this checkout's tracked deploy/ files and nothing else", () => {
    const tracked = git(root, "ls-files", "--", "deploy").split("\n").filter((file) => existsSync(path.join(root, file)));
    const copied = git(repo, "ls-files", "--", "deploy").split("\n");
    expect(copied.sort()).toEqual(tracked.sort());
  }, SHELL.timeout);
});

let host: string;
let log: string;

beforeEach(() => {
  const dir = mkdtempSync(path.join(work, "case-"));
  host = path.join(dir, "host");
  log = path.join(dir, "calls.log");
  mkdirSync(host);
  writeFileSync(log, "");
  writeFileSync(path.join(host, "compose.yaml"), PREV_COMPOSE);
  writeFileSync(path.join(host, "Caddyfile"), "# previous Caddyfile\n");
  writeFileSync(
    path.join(host, ".env"),
    [
      'STEADUM_DOMAIN="steadum.example.com, steadum.example.net"',
      "AWS_S3_BUCKET=steadum-backups",
      "POSTGRES_PASSWORD=pw",
      `STEADUM_IMAGE=${PREV_IMAGE}`,
      `RELEASE_SHA=${PREV_RELEASE}`,
      "",
    ].join("\n"),
  );
});

type Env = Record<string, string | undefined>;

function run(script: string, args: string[], env: Env = {}) {
  const base: Env = {
    PATH: `${fakes}:${process.env.PATH}`,
    HOME: process.env.HOME,
    FAKE_LOG: log,
    FAKE_RUNNING: "caddy app db",
    FAKE_PREV_IMAGE: PREV_IMAGE,
    FAKE_PREV_RELEASE: PREV_RELEASE,
  };
  const merged = { ...base, ...env };
  const clean = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
  const r = spawnSync("bash", [script, ...args], { encoding: "utf8", env: clean });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

const releaseEnv: Env = {
  PRODUCTION_HOST: "prod.invalid",
  GHCR_IMAGE,
  PRODUCTION_DIR: "", // set per call
  FAKE_SSH_EXEC: "1",
};

function release(env: Env = {}, args: string[] = []) {
  return run(path.join(repo, "deploy/release/release.sh"), args, { ...releaseEnv, PRODUCTION_DIR: host, ...env });
}

function indexOf(calls: string[], pattern: RegExp) {
  return calls.findIndex((c) => pattern.test(c));
}

function envFile() {
  return readFileSync(path.join(host, ".env"), "utf8");
}

describe("release.sh: required inputs", () => {
  for (const name of ["PRODUCTION_HOST", "GHCR_IMAGE"]) {
    it(`fails before building when ${name} is missing`, SHELL, () => {
      const r = release({ [name]: undefined });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(name);
      expect(r.calls).toEqual([]);
    });
  }

  it("rejects a GHCR_IMAGE that already carries a tag or digest", SHELL, () => {
    const r = release({ GHCR_IMAGE: `${GHCR_IMAGE}:latest` });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/GHCR_IMAGE/);
    expect(r.calls).toEqual([]);
  });

  it("refuses to release an uncommitted tree", SHELL, () => {
    const dirty = path.join(repo, "dirty.txt");
    writeFileSync(dirty, "x");
    try {
      const r = release();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/uncommitted/);
      expect(r.calls).toEqual([]);
    } finally {
      rmSync(dirty);
    }
  });
});

describe("release.sh --dry-run", () => {
  it("builds linux/amd64 locally, prints tag and digest, and never pushes or connects", SHELL, () => {
    const r = run(path.join(repo, "deploy/release/release.sh"), ["--dry-run"], { FAKE_SSH_EXEC: "1" });
    expect(r.status).toBe(0);
    const build = r.calls.filter((c) => c.startsWith("docker buildx build"));
    expect(build).toHaveLength(1);
    expect(build[0]).toContain("--platform linux/amd64");
    expect(build[0]).toContain("--load");
    expect(build[0]).not.toContain("--push");
    // REL-3: the same build as the release workflow, with no release tag baked in.
    expect(build[0]).toContain("--build-arg RELEASE_TAG= ");
    expect(build[0]?.match(/--tag /g)).toHaveLength(1);
    expect(r.calls.some((c) => /^(ssh|scp) /.test(c))).toBe(false);
    expect(r.stdout).toContain(`tag:    steadum-release:${sha}`);
    expect(r.stdout).toContain(`digest: ${NEW_DIGEST}`);
  });

  it("fails when the build fails", SHELL, () => {
    const r = run(path.join(repo, "deploy/release/release.sh"), ["--dry-run"], { FAKE_BUILD_STATUS: "1" });
    expect(r.status).not.toBe(0);
  });
});

describe("release.sh: push, transfer and deploy", () => {
  it("pushes the image, copies the bundle over scp, then runs the deploy over ssh with the digest-pinned reference", SHELL, () => {
    const r = release({ FAKE_SSH_EXEC: "0" });
    expect(r.status).toBe(0);
    const push = indexOf(r.calls, /^docker buildx build .*--platform linux\/amd64.*--push/);
    const scp = indexOf(r.calls, /^scp /);
    const deploy = indexOf(r.calls, /^ssh ubuntu@prod\.invalid .*remote-deploy\.sh/);
    expect(push).toBeGreaterThanOrEqual(0);
    expect(r.calls[push]).toContain(`--tag ${GHCR_IMAGE}:${sha}`);
    expect(scp).toBeGreaterThan(push);
    expect(deploy).toBeGreaterThan(scp);
    expect(r.calls[deploy]).toContain(NEW_IMAGE);
    expect(r.calls[deploy]).toContain(sha);
    expect(r.calls.filter((c) => c.startsWith("ssh ")).every((c) => c.startsWith("ssh ubuntu@prod.invalid "))).toBe(true);
  });

  it("uses SSH_CMD for every remote command", SHELL, () => {
    const r = release({ FAKE_SSH_EXEC: "0", SSH_CMD: "ssh -o BatchMode=yes" });
    expect(r.status).toBe(0);
    const ssh = r.calls.filter((c) => c.startsWith("ssh "));
    expect(ssh.length).toBeGreaterThanOrEqual(2);
    expect(ssh.every((c) => c.startsWith("ssh -o BatchMode=yes"))).toBe(true);
  });
});

describe("remote deploy (through release.sh on a local fake host)", () => {
  it("checks compose, validates, pulls, backs up, then replaces the stack and records the release", SHELL, () => {
    const r = release();
    expect(r.status, r.stderr).toBe(0);
    const order = [
      /^docker compose version --short/,
      /^docker compose .*config --quiet/,
      new RegExp(`^docker pull ${NEW_IMAGE.replace(/[.]/g, "\\.")}`),
      /^docker exec cid-db pg_dump .*steadum_v1/,
      /^aws s3 cp /,
      /^docker compose up -d --wait/,
      /^docker compose exec -T app /,
      /^curl /,
    ].map((p) => indexOf(r.calls, p));
    expect(order.every((i) => i >= 0), JSON.stringify({ order, calls: r.calls })).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const up = r.calls[order[5]!];
    expect(up).toContain(`image=${NEW_IMAGE}`);
    expect(up).toContain(`release=${sha}`);

    // New files installed; .env points at the new release (backup timer and
    // manual compose commands see the same image).
    expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(readFileSync(path.join(root, "deploy/production/compose.yaml"), "utf8"));
    expect(readFileSync(path.join(host, "Caddyfile"), "utf8")).toBe(readFileSync(path.join(root, "deploy/caddy/Caddyfile"), "utf8"));
    expect(envFile()).toContain(`\nSTEADUM_IMAGE=${NEW_IMAGE}\n`);
    expect(envFile()).toContain(`\nRELEASE_SHA=${sha}\n`);
    expect(envFile().match(/^STEADUM_IMAGE=/gm)).toHaveLength(1);
    expect(envFile()).toContain("AWS_S3_BUCKET=steadum-backups");

    // Rollback snapshot is the state that was running before.
    expect(readFileSync(path.join(host, "rollback/compose.yaml"), "utf8")).toBe(PREV_COMPOSE);
    expect(readFileSync(path.join(host, "rollback/release.env"), "utf8")).toBe(`STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);

    // Caddy check goes to the first configured hostname on this host.
    const curl = r.calls[order[7]!];
    expect(curl).toContain("--resolve steadum.example.com:443:127.0.0.1");
    expect(curl).toContain("https://steadum.example.com:443/api/v1/health/ready");

    // Backup timer and stable script copies installed after success.
    expect(r.calls.some((c) => c === "sudo systemctl enable --now steadum-backup.timer")).toBe(true);
    expect(existsSync(path.join(host, "releases/backup-production.sh"))).toBe(true);
    expect(existsSync(path.join(host, "releases/rollback-production.sh"))).toBe(true);
    expect(readFileSync(path.join(host, "current-release"), "utf8")).toBe(`STEADUM_IMAGE=${NEW_IMAGE}\nRELEASE_SHA=${sha}\n`);
    // Without a network change nothing is stopped first.
    expect(indexOf(r.calls, /^docker compose down/)).toBe(-1);
  });

  it("accepts an app that reports the release tag it was built with (REL-3)", SHELL, () => {
    const r = release({ FAKE_APP_TAG: '"v1.4.0"' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toMatch(/rolled back/);
    expect(readFileSync(path.join(host, "current-release"), "utf8")).toContain(`STEADUM_IMAGE=${NEW_IMAGE}`);
  });

  it("stops before backup and deploy when Docker Compose is older than 2.20.0", SHELL, () => {
    const r = release({ FAKE_COMPOSE_VERSION: "2.19.1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Docker Compose 2\.19\.1 .*2\.20\.0/);
    expect(indexOf(r.calls, /pg_dump|^docker pull|compose up|compose down/)).toBe(-1);
    expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
  });

  it("stops before backup when compose.yaml does not validate against the host .env", SHELL, () => {
    const r = release({ FAKE_CONFIG_STATUS: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/\.env/);
    expect(indexOf(r.calls, /pg_dump|compose up/)).toBe(-1);
  });

  it("does not touch the running stack when the backup fails", SHELL, () => {
    const r = release({ FAKE_DUMP_FAIL: "steadum_v1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/backup/i);
    expect(indexOf(r.calls, /compose up|compose down/)).toBe(-1);
    expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(PREV_COMPOSE);
    expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
  });

  it("refuses to deploy without a backup when the db is stopped but its volume exists", SHELL, () => {
    const r = release({ FAKE_RUNNING: "caddy app", FAKE_STOPPED: "db", FAKE_VOLUMES: "steadum-production_postgres-data" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not running/);
    expect(indexOf(r.calls, /compose up/)).toBe(-1);
  });

  it("backs up and deploys when the db runs with steadum_v1 but there is no app container (no rollback target)", SHELL, () => {
    const r = release({ FAKE_RUNNING: "caddy db", FAKE_DBS: "steadum_v1" });
    expect(r.status, r.stderr).toBe(0);
    const backup = indexOf(r.calls, /^docker exec cid-db pg_dump .*steadum_v1/);
    const up = indexOf(r.calls, /^docker compose up/);
    expect(backup).toBeGreaterThan(indexOf(r.calls, /^docker pull/));
    expect(up).toBeGreaterThan(backup);
    expect(existsSync(path.join(host, "rollback"))).toBe(false);
    expect(envFile()).toContain(`STEADUM_IMAGE=${NEW_IMAGE}`);
  });

  it("deploys a fresh host (no containers, no data) without a backup or rollback target", SHELL, () => {
    const r = release({ FAKE_RUNNING: "", FAKE_NETWORKS: "" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/fresh host/);
    expect(indexOf(r.calls, /pg_dump/)).toBe(-1);
    expect(indexOf(r.calls, /compose up/)).toBeGreaterThanOrEqual(0);
    expect(existsSync(path.join(host, "rollback"))).toBe(false);
  });

  for (const [label, env] of [
    ["the backend network has no ip_range", { FAKE_BACKEND_IPRANGE: "" }],
    ["the egress network does not exist", { FAKE_NETWORKS: "backend" }],
  ] as const) {
    it(`stops all services (keeping volumes) after the backup when ${label}`, SHELL, () => {
      const r = release(env);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/network definition changed/);
      const backup = indexOf(r.calls, /pg_dump/);
      const down = indexOf(r.calls, /^docker compose down/);
      const up = indexOf(r.calls, /^docker compose up/);
      expect(backup).toBeGreaterThanOrEqual(0);
      expect(down).toBeGreaterThan(backup);
      expect(up).toBeGreaterThan(down);
      expect(r.calls[down]).not.toMatch(/ -v\b|--volumes/);
    });
  }

  for (const [label, env] of [
    ["the stack does not become healthy", { FAKE_BAD_IMAGE: NEW_IMAGE }],
    ["the app reports another release", { FAKE_APP_RELEASE: "d".repeat(40) }],
    // REL-3: the version body must be exactly {"release":<sha>,"tag":null|"vX.Y.Z"}.
    ["the app reports no tag field (an image older than REL-3)", { FAKE_APP_VERSION_BODY: '{"release":"@RELEASE@"}' }],
    ["the app reports a tag that is not vX.Y.Z", { FAKE_APP_TAG: '"v1.2"' }],
    ["the app reports a tag that is not a string", { FAKE_APP_TAG: "1" }],
    ["the app reports more after the tag", { FAKE_APP_VERSION_BODY: '{"release":"@RELEASE@","tag":null,"x":1}' }],
    ["Caddy does not answer ready", { FAKE_CURL_STATUS: "22" }],
  ] as const) {
    it(`rolls back to the previous image and files when ${label}`, SHELL, () => {
      const r = release(env);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/rolled back/);
      const ups = r.calls.filter((c) => c.startsWith("docker compose up"));
      expect(ups.at(-1)).toContain(`image=${PREV_IMAGE}`);
      expect(ups.at(-1)).toContain(`release=${PREV_RELEASE}`);
      const down = indexOf(r.calls, /^docker compose down/);
      expect(down).toBeGreaterThan(indexOf(r.calls, /^docker compose up/));
      expect(r.calls.filter((c) => c.startsWith("docker compose down")).every((c) => !/ -v\b|--volumes/.test(c))).toBe(true);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(PREV_COMPOSE);
      expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
      expect(envFile()).not.toContain(NEW_IMAGE);
      expect(existsSync(path.join(host, "current-release"))).toBe(false);
      expect(r.calls.some((c) => c.startsWith("sudo "))).toBe(false);
    });
  }

  // REL-2: the cutover from the pre-rebuild stack stops it and removes its db
  // volume by hand (the legacy data is deleted, nothing is carried over), so
  // `make release` finds a host with no containers and no volume, and
  // creates an empty steadum_v1. The legacy app is never a rollback target.
  describe("cutover from the pre-rebuild stack (stack stopped, db volume removed)", () => {
    beforeEach(() => {
      // The pre-rebuild files stay on the host after `docker compose down`.
      writeFileSync(path.join(host, "compose.yaml"), LEGACY_COMPOSE);
    });

    for (const [label, env] of [
      ["the pre-rebuild app is still running", {}],
      ["the pre-rebuild app runs from a tag", { FAKE_PREV_IMAGE: "ghcr.io/example/steadum:latest" }],
      ["only the pre-rebuild app's container is left (stopped)", { FAKE_RUNNING: "", FAKE_STOPPED: "app" }],
    ] as const) {
      it(`refuses, changing nothing, while ${label} (its DATABASE_URL names the legacy database)`, SHELL, () => {
        const r = release({ FAKE_PREV_DATABASE: "steadum", FAKE_DBS: "steadum", FAKE_BACKEND_IPRANGE: "", ...env });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toMatch(/the app container uses the database steadum, not steadum_v1/);
        expect(r.stderr).toMatch(/stop the stack and remove the db volume first/);
        expect(indexOf(r.calls, /^docker pull|pg_dump|compose up|compose down|volume rm/)).toBe(-1);
        expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(LEGACY_COMPOSE);
        expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
        expect(existsSync(path.join(host, "rollback"))).toBe(false);
      });
    }

    it("does not print the app container's DATABASE_URL (its password) when it refuses", SHELL, () => {
      const r = release({ FAKE_PREV_DATABASE_URL: "postgres://steadum:se/cr/et@other:5432/steadum?sslmode=disable" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/the app container uses the database \(unknown\), not steadum_v1/);
      expect(r.stderr + r.stdout).not.toContain("se/cr/et");
    });

    // REL-2 review: a volume the new db container initialised always has
    // steadum_v1 (POSTGRES_DB), so a running db without it and no installed
    // release is the pre-rebuild volume; deploying would put steadum_v1 next
    // to the legacy data.
    for (const [label, env] of [
      ["caddy and db run (the legacy app container was removed)", { FAKE_RUNNING: "caddy db", FAKE_DBS: "steadum" }],
      ["only the db runs", { FAKE_RUNNING: "db", FAKE_DBS: "steadum" }],
      ["the db runs with no application database at all", { FAKE_RUNNING: "db", FAKE_DBS: "" }],
    ] as const) {
      it(`refuses, changing nothing, when ${label} and steadum_v1 is missing without an installed release`, SHELL, () => {
        const r = release({ FAKE_VOLUMES: "steadum-production_postgres-data", ...env });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toMatch(/the db is running without steadum_v1 and no release is installed.*remove the db volume first/);
        expect(indexOf(r.calls, /^docker pull|pg_dump|compose up|compose down/)).toBe(-1);
        expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(LEGACY_COMPOSE);
        expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
      });
    }

    it("refuses, changing nothing, when an app container exists without any db container or db volume", SHELL, () => {
      const r = release({ FAKE_RUNNING: "app", FAKE_VOLUMES: "" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/an app container exists but there is no db container and no db volume/);
      expect(indexOf(r.calls, /^docker pull|pg_dump|compose up|compose down/)).toBe(-1);
    });

    const wiped: Env = { FAKE_RUNNING: "", FAKE_VOLUMES: "", FAKE_NETWORKS: "" };

    it("deploys the wiped host as a fresh host: no backup, no rollback target, the new files installed", SHELL, () => {
      const r = release(wiped);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/fresh host \(no db container, no db volume\): no backup to take/);
      expect(r.stderr).toMatch(/no app container: there is no rollback target/);
      expect(indexOf(r.calls, /pg_dump|compose down/)).toBe(-1);
      expect(indexOf(r.calls, /^docker compose up/)).toBeGreaterThanOrEqual(0);
      expect(existsSync(path.join(host, "rollback"))).toBe(false);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(readFileSync(path.join(root, "deploy/production/compose.yaml"), "utf8"));
      expect(envFile()).toContain(`STEADUM_IMAGE=${NEW_IMAGE}`);
    });

    it("refuses, changing nothing, when the containers are gone but the db volume was not removed", SHELL, () => {
      const r = release({ ...wiped, FAKE_VOLUMES: "steadum-production_postgres-data" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/the db is not running but its container or volume exists.*remove the db volume/);
      expect(indexOf(r.calls, /pg_dump|compose up|compose down/)).toBe(-1);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(LEGACY_COMPOSE);
    });

    it("removes a stale rollback snapshot so no manual rollback can bring the legacy stack back", SHELL, () => {
      mkdirSync(path.join(host, "rollback"));
      writeFileSync(path.join(host, "rollback/compose.yaml"), LEGACY_COMPOSE);
      writeFileSync(path.join(host, "rollback/release.env"), `STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);
      const r = release(wiped);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/removed the stale rollback snapshot/);
      expect(existsSync(path.join(host, "rollback"))).toBe(false);
    });

    it("does not roll back to the legacy stack when the new stack fails", SHELL, () => {
      mkdirSync(path.join(host, "rollback"));
      writeFileSync(path.join(host, "rollback/compose.yaml"), LEGACY_COMPOSE);
      writeFileSync(path.join(host, "rollback/release.env"), `STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);
      const r = release({ ...wiped, FAKE_BAD_IMAGE: NEW_IMAGE });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/no previous release to roll back to/);
      expect(r.stderr).not.toMatch(/rolled back to/);
      const ups = r.calls.filter((c) => c.startsWith("docker compose up"));
      expect(ups).toHaveLength(1);
      expect(ups[0]).toContain(`image=${NEW_IMAGE}`);
      expect(existsSync(path.join(host, "rollback"))).toBe(false);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).not.toBe(LEGACY_COMPOSE);
    });
  });

  describe("the app database of an installed release", () => {
    it("refuses, changing nothing, when a new-app release is installed but steadum_v1 is missing", SHELL, () => {
      // e.g. while backup-restore.md §5 has renamed the database.
      const compose = readFileSync(path.join(host, "compose.yaml"), "utf8");
      const r = release({ FAKE_DBS: "steadum_v1_broken_x" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/release of the new app is installed but steadum_v1 does not exist/);
      expect(r.stderr).toMatch(/STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1/);
      expect(indexOf(r.calls, /^docker pull|pg_dump|compose up|compose down/)).toBe(-1);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(compose);
      expect(envFile()).toContain(`STEADUM_IMAGE=${PREV_IMAGE}`);
      expect(existsSync(path.join(host, "rollback"))).toBe(false);
    });

    it("deploys without the database when STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1 is passed through release.sh", SHELL, () => {
      const r = release({ FAKE_DBS: "", STEADUM_DEPLOY_WITHOUT_APP_DATABASE: "1" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.calls.some((c) => /^ssh .*STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1 bash .*remote-deploy\.sh/.test(c))).toBe(true);
      expect(r.stderr).toMatch(/STEADUM_DEPLOY_WITHOUT_APP_DATABASE=1: deploying without steadum_v1/);
      expect(indexOf(r.calls, /pg_dump/)).toBe(-1);
      expect(indexOf(r.calls, /^docker compose up/)).toBeGreaterThanOrEqual(0);
      // The installed release stays the rollback target.
      expect(readFileSync(path.join(host, "rollback/release.env"), "utf8")).toBe(`STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);
    });

    it("keeps the previous release of the new app as the rollback target on the next release", SHELL, () => {
      const r = release({ FAKE_DBS: "steadum_v1" });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(path.join(host, "rollback/release.env"), "utf8")).toBe(`STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);
      expect(r.calls.filter((c) => c.includes("pg_dump"))).toHaveLength(1);
    });
  });

  it("refuses to deploy when the running app image is not digest-pinned (no reliable rollback)", SHELL, () => {
    const r = release({ FAKE_PREV_IMAGE: "ghcr.io/example/steadum:latest" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/digest/);
    expect(indexOf(r.calls, /compose up|pg_dump/)).toBe(-1);
  });
});

describe("remote deploy: after the release is live", () => {
  it("reports a failed backup timer install as live-but-incomplete (exit 3), without rolling back", SHELL, () => {
    const r = release({ FAKE_SUDO_STATUS: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/release [0-9a-f]{40} is live, but installing the backup/);
    expect(r.stderr).not.toMatch(/rolled back/);
    expect(indexOf(r.calls, /^docker compose down/)).toBe(-1);
    expect(readFileSync(path.join(host, "current-release"), "utf8")).toContain(NEW_IMAGE);
    expect(envFile()).toContain(`STEADUM_IMAGE=${NEW_IMAGE}`);
  });
});

describe("remote deploy: one at a time", () => {
  const lock = () => path.join(host, ".deploy.lock");

  it("refuses while another deploy holds the lock", SHELL, () => {
    mkdirSync(lock());
    writeFileSync(path.join(lock(), "pid"), `${process.pid}\n`);
    const r = release();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/another deploy or rollback is running/);
    expect(indexOf(r.calls, /pg_dump|compose up|compose down|^docker pull/)).toBe(-1);
    expect(existsSync(lock())).toBe(true);
  });

  it("refuses a lock without an owner", SHELL, () => {
    mkdirSync(lock());
    const r = release();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/without an owner/);
    expect(indexOf(r.calls, /compose up/)).toBe(-1);
  });

  it("takes over a stale lock and releases it when done", SHELL, () => {
    mkdirSync(lock());
    writeFileSync(path.join(lock(), "pid"), "999999\n");
    const r = release();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/stale lock/);
    expect(existsSync(lock())).toBe(false);
  });

  it("releases the lock after a rolled-back deploy", SHELL, () => {
    const r = release({ FAKE_BAD_IMAGE: NEW_IMAGE });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/rolled back/);
    expect(existsSync(lock())).toBe(false);
  });
});

describe("lib.sh helpers", () => {
  it.each([
    ['{"release":"@R@","tag":null}', true],
    ['{"release":"@R@","tag":"v0.1.0"}', true],
    ['{"release":"@R@","tag":"v10.20.30"}', true],
    ['{"release":"@R@"}', false],
    ['{"release":"@R@","tag":"v1.2"}', false],
    ['{"release":"@R@","tag":"v1.2.3-rc.1"}', false],
    ['{"release":"@R@","tag":""}', false],
    ['{"release":"@R@","tag":"v1.2.3","x":1}', false],
    ['{"release":"@R@","tag":null} ', false],
    ['{"release":"other","tag":null}', false],
  ])("is_version_body %s -> %s (REL-3)", SHELL, (body, ok) => {
    const r = spawnSync("bash", ["-c", '. "$1"; is_version_body "$2" "$3"', "x", path.join(root, "deploy/release/lib.sh"), body.replace("@R@", PREV_RELEASE), PREV_RELEASE]);
    expect(r.status === 0).toBe(ok);
  });

  const lib = path.join(root, "deploy/release/lib.sh");
  const sh = (script: string, ...args: string[]) =>
    spawnSync("bash", ["-c", `. '${lib}'; ${script}`, "lib", ...args], { encoding: "utf8" });

  it("adds the backend ip_range to a pre-rebuild compose.yaml, once", SHELL, () => {
    const file = path.join(host, "legacy.yaml");
    writeFileSync(file, LEGACY_COMPOSE);
    expect(sh('ensure_backend_ip_range "$1"', file).status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(LEGACY_COMPOSE_WITH_RANGE);
    expect(sh('ensure_backend_ip_range "$1"', file).status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(LEGACY_COMPOSE_WITH_RANGE);
  });

  it("leaves the current compose.yaml (already with ip_range) unchanged", SHELL, () => {
    const file = path.join(host, "current.yaml");
    const current = readFileSync(path.join(root, "deploy/production/compose.yaml"), "utf8");
    writeFileSync(file, current);
    expect(sh('ensure_backend_ip_range "$1"', file).status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(current);
  });

  it("fails without changing a file that has no backend subnet", SHELL, () => {
    const file = path.join(host, "other.yaml");
    writeFileSync(file, "networks:\n  backend:\n");
    expect(sh('ensure_backend_ip_range "$1"', file).status).not.toBe(0);
    expect(readFileSync(file, "utf8")).toBe("networks:\n  backend:\n");
  });

  const containerDatabase = (url: string) =>
    spawnSync("bash", ["-c", `. '${lib}'; container_database cid-app`], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${fakes}:${process.env.PATH}`, FAKE_LOG: log, FAKE_PREV_DATABASE_URL: url },
    });

  it("container_database reads the name after @db:5432/, even when the password contains '/'", SHELL, () => {
    for (const [url, name] of [
      ["postgres://steadum:pw@db:5432/steadum_v1?sslmode=disable", "steadum_v1"],
      ["postgres://steadum:se/cr/et@db:5432/steadum_v1?sslmode=disable", "steadum_v1"],
      ["postgres://steadum:a/b@db:5432/steadum?sslmode=disable", "steadum"],
    ] as const) {
      const r = containerDatabase(url);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(`${name}\n`);
    }
  });

  it("container_database prints nothing (no part of the URL) when there is no plain database name", SHELL, () => {
    for (const url of ["postgres://steadum:se/cr/et@other:5432/steadum_v1", "postgres://steadum:se/cr/et@db:5432/Bad-Name", "not a url se/cr/et"]) {
      const r = containerDatabase(url);
      expect(r.stdout).toBe("");
      expect(r.stdout + r.stderr).not.toContain("se/cr/et");
    }
  });

  it("env_file_set leaves the file untouched when it cannot be read", SHELL, () => {
    const file = path.join(host, ".env");
    const before = envFile();
    chmodSync(file, 0o000);
    try {
      const r = sh('env_file_set "$1" STEADUM_IMAGE x', file);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/could not read/);
    } finally {
      chmodSync(file, 0o600);
    }
    expect(envFile()).toBe(before);
    expect(readdirSync(host).filter((n) => n.startsWith(".env."))).toEqual([]);
  });

  it("env_file_set replaces the key and keeps the other lines and the mode", SHELL, () => {
    const file = path.join(host, ".env");
    chmodSync(file, 0o600);
    expect(sh('env_file_set "$1" RELEASE_SHA abc', file).status).toBe(0);
    expect(envFile().match(/^RELEASE_SHA=/gm)).toEqual(["RELEASE_SHA="]);
    expect(envFile()).toContain("\nRELEASE_SHA=abc\n");
    expect(envFile()).toContain("AWS_S3_BUCKET=steadum-backups");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("remote-deploy.sh arguments", () => {
  it("rejects an image reference that is not digest-pinned", SHELL, () => {
    const bundle = path.join(repo, "deploy/release/remote-deploy.sh");
    const r = run(bundle, [`${GHCR_IMAGE}:${sha}`, sha], { STEADUM_DIR: host });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/digest/);
    expect(r.calls).toEqual([]);
  });
});

describe("backup-production.sh", () => {
  const backup = () => path.join(repo, "deploy/release/backup-production.sh");
  const files = () => (existsSync(path.join(host, "backups")) ? readdirSync(path.join(host, "backups")).sort() : []);

  it("dumps steadum_v1 only (never another database on the cluster) and uploads it with its checksum", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_DBS: "steadum_v1\nsteadum_v1_broken_x" });
    expect(r.status, r.stderr).toBe(0);
    const names = files();
    expect(names.filter((n) => /^steadum_v1-\d{8}T\d{6}Z\.sql\.gz$/.test(n))).toHaveLength(1);
    expect(names.filter((n) => !n.startsWith("steadum_v1-"))).toEqual([]);
    expect(names.filter((n) => n.endsWith(".sha256"))).toHaveLength(1);
    expect(names.some((n) => n.endsWith(".partial"))).toBe(false);
    const dumps = r.calls.filter((c) => c.includes(" pg_dump "));
    expect(dumps).toHaveLength(1);
    expect(dumps[0]).toMatch(/--dbname steadum_v1 /);
    const uploads = r.calls.filter((c) => c.startsWith("aws s3 cp"));
    expect(uploads).toHaveLength(2);
    expect(uploads.every((c) => c.includes("s3://steadum-backups/postgres/") && c.includes("--sse AES256"))).toBe(true);
    const sum = spawnSync("sha256sum", ["-c", names.find((n) => n.startsWith("steadum_v1") && n.endsWith(".sha256"))!], {
      cwd: path.join(host, "backups"),
      encoding: "utf8",
    });
    expect(sum.status).toBe(0);
    const dump = spawnSync("gzip", ["-dc", path.join(host, "backups", names.find((n) => /^steadum_v1.*gz$/.test(n))!)], { encoding: "utf8" });
    expect(dump.stdout).toContain("-- dump of steadum_v1");
  });

  for (const dbs of ["steadum", ""]) {
    it(`fails without dumping or uploading when steadum_v1 does not exist (databases: '${dbs}')`, SHELL, () => {
      const r = run(backup(), [], { STEADUM_DIR: host, FAKE_DBS: dbs });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/steadum_v1 does not exist/);
      expect(r.calls.some((c) => c.includes("pg_dump"))).toBe(false);
      expect(r.calls.some((c) => c.startsWith("aws "))).toBe(false);
    });
  }

  it("fails without uploading or leaving partial files when pg_dump fails", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_DUMP_FAIL: "steadum_v1" });
    expect(r.status).not.toBe(0);
    expect(r.calls.some((c) => c.startsWith("aws "))).toBe(false);
    expect(files()).toEqual([]);
  });

  it("fails when the dump does not end with pg_dump's completion marker", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_DUMP_INCOMPLETE: "steadum_v1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/incomplete/);
    expect(files().filter((n) => n.endsWith(".sql.gz"))).toEqual([]);
    expect(r.calls.some((c) => c.startsWith("aws "))).toBe(false);
  });

  it("ignores one-off containers of the db service", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_ONEOFF: "db" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.calls.filter((c) => c.includes("pg_dump")).every((c) => c.startsWith("docker exec cid-db "))).toBe(true);
  });

  it("fails when the db container is not running", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_RUNNING: "app" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/db container/);
  });

  it("requires AWS_S3_BUCKET (from the environment or the host .env)", SHELL, () => {
    writeFileSync(path.join(host, ".env"), "POSTGRES_PASSWORD=pw\n");
    const r = run(backup(), [], { STEADUM_DIR: host });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("AWS_S3_BUCKET");
    expect(r.calls.some((c) => /pg_dump/.test(c))).toBe(false);
  });

  it("fails when the upload fails", SHELL, () => {
    const r = run(backup(), [], { STEADUM_DIR: host, FAKE_AWS_STATUS: "1" });
    expect(r.status).not.toBe(0);
  });
});

describe("host scripts installed by a release", () => {
  const scripts = ["backup-production.sh", "lib.sh", "restore-backup.sh", "rollback-production.sh"];

  it("are exactly the backup, restore and rollback scripts and lib.sh (REL-2: no legacy-database script)", SHELL, () => {
    const r = release();
    expect(r.status, r.stderr).toBe(0);
    const installed = readdirSync(path.join(host, "releases"), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
    expect(installed).toEqual(scripts);
    const bundle = readdirSync(path.join(host, "releases", sha)).sort();
    expect(bundle.filter((name) => name.endsWith(".sh"))).toEqual([...scripts, "remote-deploy.sh"].sort());
    expect(existsSync(path.join(repo, "deploy/release/drop-legacy-database.sh"))).toBe(false);
  });
});

describe("restore-backup.sh guards", () => {
  const restore = () => path.join(repo, "deploy/release/restore-backup.sh");
  let dump: string;

  beforeEach(() => {
    dump = path.join(host, "steadum_v1-20261128T000000Z.sql.gz");
    spawnSync("bash", ["-c", `printf 'select 1;\\n' | gzip > '${dump}' && cd '${host}' && sha256sum '${path.basename(dump)}' > '${path.basename(dump)}.sha256'`]);
  }, SHELL.timeout);

  const target = "postgres://steadum:pw@127.0.0.1:5432/steadum_restore_check";

  it("requires the rehearsal confirmation", SHELL, () => {
    const r = run(restore(), [], { BACKUP_FILE: dump, RESTORE_TARGET_DATABASE_URL: target, PSQL: "false" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("STEADUM_RESTORE_REHEARSAL");
  });

  for (const url of [
    "postgres://steadum:pw@db:5432/steadum_restore_check",
    "postgres://steadum:pw@127.0.0.1:5432/steadum_v1",
  ]) {
    it(`refuses a target that is not a local disposable database (${url})`, SHELL, () => {
      const r = run(restore(), [], { BACKUP_FILE: dump, RESTORE_TARGET_DATABASE_URL: url, STEADUM_RESTORE_REHEARSAL: "1", PSQL: "false" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/disposable/);
    });
  }

  it("refuses a backup whose checksum does not match or is missing", SHELL, () => {
    writeFileSync(`${dump}.sha256`, `${"0".repeat(64)}  ${path.basename(dump)}\n`);
    const bad = run(restore(), [], { BACKUP_FILE: dump, RESTORE_TARGET_DATABASE_URL: target, STEADUM_RESTORE_REHEARSAL: "1", PSQL: "false" });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/checksum/);
    rmSync(`${dump}.sha256`);
    const missing = run(restore(), [], { BACKUP_FILE: dump, RESTORE_TARGET_DATABASE_URL: target, STEADUM_RESTORE_REHEARSAL: "1", PSQL: "false" });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toMatch(/checksum/);
  });
});
