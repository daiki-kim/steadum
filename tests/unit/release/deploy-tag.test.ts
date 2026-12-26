// REL-4: `make deploy TAG=vX.Y.Z` (deploy/release/deploy-tag.sh) deploys a
// tagged release by the digest its GitHub Release recorded (REL-3's
// steadum-image.env), with the remote steps of `make release` and no build.
// Driven with real git (a temporary checkout with a bare origin) and the fake
// gh, docker, ssh, scp, aws, curl and sudo of tests/unit/release/fakes; the
// "production host" is a temporary directory. Nothing here talks to GitHub, a
// registry or a remote host.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const fakes = fileURLToPath(new URL("./fakes", import.meta.url));
const SHELL = { timeout: 30_000 };

const GHCR_IMAGE = "ghcr.io/example/steadum";
const IMAGE = `${GHCR_IMAGE}@sha256:${"d".repeat(64)}`;
const PREV_IMAGE = `${GHCR_IMAGE}@sha256:${"b".repeat(64)}`;
const PREV_RELEASE = "c".repeat(40);
const TAG = "v1.4.0";
const PREV_COMPOSE = [
  "# previous compose",
  "networks:",
  "  backend:",
  "    ipam:",
  "      config:",
  "        - subnet: 172.30.0.0/24",
  "          ip_range: 172.30.0.128/25",
  "",
].join("\n");

let work: string;
let repo: string;
let tagged: string; // the commit of TAG
let taggedCompose: string; // deploy/production/compose.yaml at TAG

function git(cwd: string, ...args: string[]) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
    },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Tracked (and staged) files under dir of the checkout at from, as in release-scripts.test.ts. */
function copyTracked(from: string, dir: string, to: string) {
  const files = git(from, "ls-files", "-z", "--", dir)
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    const source = path.join(from, file);
    if (!existsSync(source)) continue;
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    cpSync(source, path.join(to, file));
  }
}

// A checkout of this worktree's deploy/ with an origin. TAG is on origin only
// (each test starts without the local tag), and main has moved on after it:
// the working tree's compose.yaml is not the tagged one.
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "steadum-rel4-test-"));
  const origin = path.join(work, "origin.git");
  repo = path.join(work, "repo");
  git(work, "init", "-q", "--bare", origin);
  git(work, "init", "-q", repo);
  copyTracked(root, "deploy", repo);
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "feat: the tagged release");
  tagged = git(repo, "rev-parse", "HEAD");
  taggedCompose = readFileSync(
    path.join(repo, "deploy/production/compose.yaml"),
    "utf8",
  );
  git(repo, "tag", "-a", TAG, "-m", TAG);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main", `refs/tags/${TAG}`);
  writeFileSync(
    path.join(repo, "deploy/production/compose.yaml"),
    `${taggedCompose}# changed on main after ${TAG}\n`,
  );
  git(repo, "commit", "-qam", "chore: after the tag");
}, SHELL.timeout);

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

let host: string;
let log: string;
let asset: string;

function writeAsset(lines: string[]) {
  writeFileSync(asset, lines.map((line) => `${line}\n`).join(""));
}

beforeEach(() => {
  const dir = mkdtempSync(path.join(work, "case-"));
  host = path.join(dir, "host");
  log = path.join(dir, "calls.log");
  asset = path.join(dir, "steadum-image.env");
  mkdirSync(host);
  writeFileSync(log, "");
  writeAsset([
    `RELEASE_TAG=${TAG}`,
    `RELEASE_SHA=${tagged}`,
    `STEADUM_IMAGE=${IMAGE}`,
  ]);
  writeFileSync(path.join(host, "compose.yaml"), PREV_COMPOSE);
  writeFileSync(path.join(host, "Caddyfile"), "# previous Caddyfile\n");
  writeFileSync(
    path.join(host, ".env"),
    [
      "STEADUM_DOMAIN=steadum.example.com",
      "AWS_S3_BUCKET=steadum-backups",
      "POSTGRES_PASSWORD=pw",
      `STEADUM_IMAGE=${PREV_IMAGE}`,
      `RELEASE_SHA=${PREV_RELEASE}`,
      "",
    ].join("\n"),
  );
  spawnSync("git", ["-C", repo, "tag", "-d", TAG], { encoding: "utf8" });
});

type Env = Record<string, string | undefined>;

function deploy(args: string[] = [TAG], env: Env = {}) {
  const merged: Env = {
    PATH: `${fakes}:${process.env.PATH}`,
    HOME: process.env.HOME,
    GIT_CONFIG_GLOBAL: "/dev/null",
    FAKE_LOG: log,
    FAKE_GH_ASSET: asset,
    FAKE_RUNNING: "caddy app db",
    FAKE_PREV_IMAGE: PREV_IMAGE,
    FAKE_PREV_RELEASE: PREV_RELEASE,
    FAKE_APP_TAG: `"${TAG}"`,
    FAKE_SSH_EXEC: "1",
    PRODUCTION_HOST: "prod.invalid",
    PRODUCTION_DIR: host,
    GHCR_IMAGE,
    ...env,
  };
  const clean = Object.fromEntries(
    Object.entries(merged).filter(([, v]) => v !== undefined),
  ) as NodeJS.ProcessEnv;
  const r = spawnSync(
    "bash",
    [path.join(repo, "deploy/release/deploy-tag.sh"), ...args],
    { cwd: repo, encoding: "utf8", env: clean },
  );
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

function indexOf(calls: string[], pattern: RegExp) {
  return calls.findIndex((c) => pattern.test(c));
}

const remote = (calls: string[]) => calls.filter((c) => /^(ssh|scp) /.test(c));
const envFile = () => readFileSync(path.join(host, ".env"), "utf8");

describe("deploy-tag.sh: deploys the released tag by its recorded digest", () => {
  it(
    "resolves the tag to its digest, builds nothing, copies the tagged bundle and runs the remote deploy of make release",
    SHELL,
    () => {
      const r = deploy();
      expect(r.status, r.stderr).toBe(0);

      const download = indexOf(
        r.calls,
        /^gh release download v1\.4\.0 --pattern steadum-image\.env --dir \S+$/,
      );
      const inspect = indexOf(
        r.calls,
        new RegExp(
          `^docker buildx imagetools inspect --format \\S+ ${IMAGE.replace(/[.]/g, "\\.")} `,
        ),
      );
      const scp = indexOf(r.calls, /^scp /);
      const remoteDeploy = indexOf(
        r.calls,
        /^ssh ubuntu@prod\.invalid .*remote-deploy\.sh/,
      );
      expect(
        [download, inspect, scp, remoteDeploy].every((i) => i >= 0),
        r.calls.join("\n"),
      ).toBe(true);
      expect(download).toBeLessThan(inspect);
      expect(inspect).toBeLessThan(scp);
      expect(scp).toBeLessThan(remoteDeploy);
      expect(r.calls[scp]).toContain(
        `prod.invalid:${host}/releases/${tagged}/`,
      );
      expect(r.calls[remoteDeploy]).toContain(`${IMAGE} ${tagged}`);

      // No build, no push, no pull of a tag: only the digest is used.
      expect(r.calls.some((c) => c.startsWith("docker buildx build"))).toBe(
        false,
      );
      expect(
        r.calls
          .filter((c) => c.startsWith("docker pull "))
          .every((c) => c.startsWith(`docker pull ${IMAGE} `)),
      ).toBe(true);

      // The remote steps of make release: backup before replace, health checks.
      const backup = indexOf(
        r.calls,
        /^docker exec cid-db pg_dump .*steadum_v1/,
      );
      const up = indexOf(r.calls, /^docker compose up -d --wait/);
      const health = indexOf(r.calls, /^docker compose exec -T app /);
      const caddy = indexOf(r.calls, /^curl /);
      expect(backup).toBeGreaterThan(remoteDeploy);
      expect(up).toBeGreaterThan(backup);
      expect(health).toBeGreaterThan(up);
      expect(caddy).toBeGreaterThan(health);

      // The bundle is the tagged commit's, not the working tree's.
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(
        taggedCompose,
      );
      expect(envFile()).toContain(`\nSTEADUM_IMAGE=${IMAGE}\n`);
      expect(envFile()).toContain(`\nRELEASE_SHA=${tagged}\n`);
      expect(readFileSync(path.join(host, "current-release"), "utf8")).toBe(
        `STEADUM_IMAGE=${IMAGE}\nRELEASE_SHA=${tagged}\n`,
      );
      expect(
        readFileSync(path.join(host, "rollback/release.env"), "utf8"),
      ).toBe(`STEADUM_IMAGE=${PREV_IMAGE}\nRELEASE_SHA=${PREV_RELEASE}\n`);
      expect(r.stderr).toContain(`deployed ${TAG}`);
    },
  );

  it(
    "rolls back to the previous release when the tagged image does not become healthy",
    SHELL,
    () => {
      const r = deploy([TAG], { FAKE_BAD_IMAGE: IMAGE });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/rolled back/);
      expect(envFile()).toContain(`\nSTEADUM_IMAGE=${PREV_IMAGE}\n`);
      expect(readFileSync(path.join(host, "compose.yaml"), "utf8")).toBe(
        PREV_COMPOSE,
      );
    },
  );

  it("rolls back when the app does not report the deployed tag", SHELL, () => {
    const r = deploy([TAG], { FAKE_APP_TAG: "null" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/expected release .*v1\.4\.0/);
    expect(envFile()).toContain(`\nSTEADUM_IMAGE=${PREV_IMAGE}\n`);
  });

  it("uses SSH_CMD for every remote command", SHELL, () => {
    const r = deploy([TAG], {
      FAKE_SSH_EXEC: "0",
      SSH_CMD: "ssh -o BatchMode=yes",
    });
    expect(r.status, r.stderr).toBe(0);
    const ssh = r.calls.filter((c) => c.startsWith("ssh "));
    expect(ssh.length).toBeGreaterThanOrEqual(2);
    expect(ssh.every((c) => c.startsWith("ssh -o BatchMode=yes"))).toBe(true);
  });
});

describe("deploy-tag.sh: refuses before contacting the host", () => {
  for (const name of ["PRODUCTION_HOST", "GHCR_IMAGE"]) {
    it(`when ${name} is missing`, SHELL, () => {
      const r = deploy([TAG], { [name]: undefined });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(name);
      expect(r.calls).toEqual([]);
    });
  }

  it.each([
    [[]],
    [["1.4.0"]],
    [["v1.4"]],
    [["v1.4.0-rc.1"]],
    [["v1.4.0;id"]],
    [["v1.4.0", "v1.5.0"]],
  ])("for the arguments %j", SHELL, (args) => {
    const r = deploy(args);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/TAG=vX\.Y\.Z/);
    expect(r.calls).toEqual([]);
  });

  it(
    "when the GitHub Release (or its asset) cannot be downloaded",
    SHELL,
    () => {
      const r = deploy([TAG], { FAKE_GH_DOWNLOAD_STATUS: "1" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/steadum-image\.env/);
      expect(r.calls.filter((c) => !c.startsWith("gh "))).toEqual([]);
    },
  );

  it.each([
    [
      "records another tag",
      [`RELEASE_TAG=v1.3.0`, "RELEASE_SHA=@SHA@", `STEADUM_IMAGE=${IMAGE}`],
      /RELEASE_TAG/,
    ],
    [
      "records an image that is not digest-pinned",
      [
        `RELEASE_TAG=${TAG}`,
        "RELEASE_SHA=@SHA@",
        `STEADUM_IMAGE=${GHCR_IMAGE}:${TAG}`,
      ],
      /digest-pinned/,
    ],
    [
      "records an image of another repository",
      [
        `RELEASE_TAG=${TAG}`,
        "RELEASE_SHA=@SHA@",
        `STEADUM_IMAGE=ghcr.io/other/steadum@sha256:${"d".repeat(64)}`,
      ],
      /GHCR_IMAGE/,
    ],
    [
      "records a commit the tag does not point at",
      [
        `RELEASE_TAG=${TAG}`,
        `RELEASE_SHA=${"e".repeat(40)}`,
        `STEADUM_IMAGE=${IMAGE}`,
      ],
      /points at/,
    ],
    [
      "records a malformed commit",
      [`RELEASE_TAG=${TAG}`, "RELEASE_SHA=main", `STEADUM_IMAGE=${IMAGE}`],
      /RELEASE_SHA/,
    ],
    [
      "lacks a key",
      [`RELEASE_TAG=${TAG}`, `STEADUM_IMAGE=${IMAGE}`],
      /RELEASE_SHA/,
    ],
    [
      "has a line it does not know",
      [
        `RELEASE_TAG=${TAG}`,
        "RELEASE_SHA=@SHA@",
        `STEADUM_IMAGE=${IMAGE}`,
        "PATH=/tmp",
      ],
      /unexpected/,
    ],
    [
      "repeats a key",
      [
        `RELEASE_TAG=${TAG}`,
        "RELEASE_SHA=@SHA@",
        `STEADUM_IMAGE=${IMAGE}`,
        `STEADUM_IMAGE=${PREV_IMAGE}`,
      ],
      /more than once/,
    ],
  ])("when the asset %s", SHELL, (_label, lines, message) => {
    writeAsset(lines.map((line) => line.replace("@SHA@", tagged)));
    const r = deploy();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(message);
    expect(remote(r.calls)).toEqual([]);
    expect(r.calls.some((c) => c.startsWith("docker "))).toBe(false);
  });

  it("when the tag is not on origin", SHELL, () => {
    writeAsset([
      "RELEASE_TAG=v9.9.9",
      `RELEASE_SHA=${tagged}`,
      `STEADUM_IMAGE=${IMAGE}`,
    ]);
    const r = deploy(["v9.9.9"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/v9\.9\.9/);
    expect(remote(r.calls)).toEqual([]);
  });

  it("when a local tag of that name differs from origin's", SHELL, () => {
    git(repo, "tag", TAG, "HEAD");
    try {
      const r = deploy();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/origin/);
      expect(remote(r.calls)).toEqual([]);
    } finally {
      git(repo, "tag", "-d", TAG);
    }
  });

  it(
    "when the registry answers another digest for the pinned reference",
    SHELL,
    () => {
      const r = deploy([TAG], {
        FAKE_IMAGETOOLS_DIGEST: `sha256:${"f".repeat(64)}`,
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/answered digest/);
      expect(remote(r.calls)).toEqual([]);
    },
  );

  it("when the digest does not resolve in the registry", SHELL, () => {
    const r = deploy([TAG], { FAKE_IMAGETOOLS_STATUS: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/does not resolve/);
    expect(remote(r.calls)).toEqual([]);
  });
});

describe("make deploy", () => {
  it("runs deploy-tag.sh with TAG and builds nothing first", SHELL, () => {
    const r = spawnSync("make", ["-n", "-C", root, "deploy", "TAG=v1.4.0"], {
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('deploy/release/deploy-tag.sh "v1.4.0"');
  });
});
