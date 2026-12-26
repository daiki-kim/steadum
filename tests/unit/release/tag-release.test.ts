// REL-3: the tag-driven release build. deploy/release/ci-release.sh (what the
// GitHub workflow runs), release-notes.sh and tag.sh (`make tag`), driven with
// real git in temporary repositories and the fake docker and gh of
// tests/unit/release/fakes. Nothing here talks to a registry or GitHub.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const fakes = fileURLToPath(new URL("./fakes", import.meta.url));
const SHELL = { timeout: 30_000 };
const DIGEST = `sha256:${"a".repeat(64)}`;
const GHCR_IMAGE = "ghcr.io/example/steadum";

let work: string;

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(repo: string, message: string) {
  git(repo, "commit", "-q", "--allow-empty", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** Tracked (and staged) files of deploy/release only, as in release-scripts.test.ts. */
function copyTracked(from: string, dir: string, to: string) {
  const files = git(from, "ls-files", "-z", "--", dir).split("\0").filter(Boolean);
  for (const file of files) {
    const source = path.join(from, file);
    if (!existsSync(source)) continue;
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    cpSync(source, path.join(to, file));
  }
}

/** A checkout with an origin: main holds the scripts and "feat: one"; tag v1.0.0 on it. */
function makeRepo() {
  const dir = mkdtempSync(path.join(work, "case-"));
  const origin = path.join(dir, "origin.git");
  const repo = path.join(dir, "repo");
  git(dir, "init", "-q", "--bare", origin);
  git(dir, "init", "-q", repo);
  copyTracked(root, "deploy/release", repo);
  git(repo, "add", ".");
  commit(repo, "chore: initial");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  git(repo, "fetch", "-q", "origin");
  return { dir, repo, origin, log: path.join(dir, "calls.log") };
}

type Env = Record<string, string | undefined>;

function run(repo: string, log: string, script: string, args: string[], env: Env = {}) {
  if (!existsSync(log)) writeFileSync(log, "");
  const merged: Env = {
    PATH: `${fakes}:${process.env.PATH}`,
    HOME: process.env.HOME,
    FAKE_LOG: log,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    ...env,
  };
  const clean = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
  const r = spawnSync("bash", [path.join(repo, "deploy/release", script), ...args], { cwd: repo, encoding: "utf8", env: clean });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "steadum-rel3-test-"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("ci-release.sh (the release workflow's build step)", () => {
  let c: ReturnType<typeof makeRepo>;
  let sha: string;

  beforeEach(() => {
    c = makeRepo();
    commit(c.repo, "feat(ui): first feature (UI-1) (#1)");
    git(c.repo, "tag", "-a", "v1.0.0", "-m", "v1.0.0");
    commit(c.repo, "feat(meals): add meal copy (UX-1) (#2)");
    commit(c.repo, "fix(heatmap): keep the label inside (FIX-1) (#3)");
    commit(c.repo, "docs: explain the release");
    sha = commit(c.repo, "feat(api)!: drop the old endpoint (#4)");
    git(c.repo, "push", "-q", "origin", "main");
    git(c.repo, "fetch", "-q", "origin");
  });

  function ciRelease(tag: string, env: Env = {}) {
    return run(c.repo, c.log, "ci-release.sh", [tag], { GHCR_IMAGE, GITHUB_SHA: sha, ...env });
  }

  it("builds linux/amd64 once, pushes :<tag> and :<sha> with the tag baked in, then creates the GitHub Release with the digest", SHELL, () => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0");
    expect(r.status, r.stderr).toBe(0);
    const builds = r.calls.filter((call) => call.startsWith("docker buildx build"));
    expect(builds).toHaveLength(1);
    expect(builds[0]).toContain("--platform linux/amd64");
    expect(builds[0]).toContain("--push");
    expect(builds[0]).not.toContain("--load");
    expect(builds[0]).toContain(`--tag ${GHCR_IMAGE}:v1.1.0`);
    expect(builds[0]).toContain(`--tag ${GHCR_IMAGE}:${sha}`);
    expect(builds[0]).toContain("--build-arg RELEASE_TAG=v1.1.0");

    const create = r.calls.findIndex((call) => call.startsWith("gh release create"));
    expect(create).toBeGreaterThan(r.calls.indexOf(builds[0] ?? ""));
    expect(r.calls[create]).toMatch(/^gh release create v1\.1\.0 --verify-tag --title v1\.1\.0 --notes-file \S+ \S+steadum-image\.env$/);

    const asset = readFileSync(`${c.log}.asset`, "utf8");
    expect(asset).toBe(`RELEASE_TAG=v1.1.0\nRELEASE_SHA=${sha}\nSTEADUM_IMAGE=${GHCR_IMAGE}@${DIGEST}\n`);
    const notes = readFileSync(`${c.log}.notes`, "utf8");
    expect(notes).toContain(`${GHCR_IMAGE}@${DIGEST}`);
    expect(notes).toContain(`${GHCR_IMAGE}:v1.1.0`);
    expect(notes).toContain("## Changes since v1.0.0");
    expect(notes).toContain("**meals:** add meal copy (UX-1) (#2)");
    expect(notes).not.toContain("first feature");
    expect(r.stdout).toContain(`${GHCR_IMAGE}@${DIGEST}`);
  });

  it("refuses a tag whose commit is not on main, before building", SHELL, () => {
    git(c.repo, "switch", "-q", "-c", "side");
    const side = commit(c.repo, "feat: only on a branch");
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0", { GITHUB_SHA: side });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not on main/);
    expect(r.calls).toEqual([]);
  });

  it("refuses when the tag does not point at the commit the workflow checked out", SHELL, () => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0", "HEAD~1");
    const r = ciRelease("v1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/points at/);
    expect(r.calls).toEqual([]);
  });

  it.each(["v1.1", "1.1.0", "v01.1.0", "v1.1.0-rc.1", "v1.1.0;id", "legacy-v1"])("refuses the tag %s, before building", SHELL, (tag) => {
    const r = ciRelease(tag);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/vX\.Y\.Z/);
    expect(r.calls).toEqual([]);
  });

  it("refuses a tag that is not newer than an earlier release tag on main", SHELL, () => {
    git(c.repo, "tag", "-a", "v0.9.0", "-m", "v0.9.0");
    const r = ciRelease("v0.9.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/not newer than v1\.0\.0/);
    expect(r.calls).toEqual([]);
  });

  it.each([
    ["a tag", "ghcr.io/example/steadum:latest"],
    ["upper case", "ghcr.io/Example/steadum"],
    ["no registry", "steadum"],
  ])("refuses a GHCR_IMAGE with %s", SHELL, (_label, image) => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0", { GHCR_IMAGE: image });
    expect(r.status).not.toBe(0);
    expect(r.calls.some((call) => call.startsWith("docker"))).toBe(false);
  });

  it("refuses to build when the GitHub Release already exists", SHELL, () => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0", { FAKE_GH_RELEASE_EXISTS: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/already exists/);
    expect(r.calls.some((call) => call.startsWith("docker"))).toBe(false);
    expect(r.calls.some((call) => call.startsWith("gh release create"))).toBe(false);
  });

  it("creates no release when the build fails", SHELL, () => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0", { FAKE_BUILD_STATUS: "1" });
    expect(r.status).not.toBe(0);
    expect(r.calls.some((call) => call.startsWith("gh release create"))).toBe(false);
  });

  it("fails when creating the release fails", SHELL, () => {
    git(c.repo, "tag", "-a", "v1.1.0", "-m", "v1.1.0");
    const r = ciRelease("v1.1.0", { FAKE_GH_CREATE_STATUS: "1" });
    expect(r.status).not.toBe(0);
  });
});

describe("release-notes.sh", () => {
  it("groups conventional commits since the previous vX.Y.Z tag, breaking changes first, and skips merges", SHELL, () => {
    const c = makeRepo();
    commit(c.repo, "feat: before the previous release");
    git(c.repo, "tag", "v1.0.0");
    git(c.repo, "tag", "legacy-v9"); // not a release tag
    commit(c.repo, "fix(forms): send the draft version (FIX-1) (#12)");
    commit(c.repo, "feat(ui): named layouts (UI-7) (#13)");
    commit(c.repo, "refactor: tidy");
    commit(c.repo, "chore(deps)!: require Node 24");
    commit(c.repo, "feat: body change\n\nBREAKING CHANGE: the export format changed");
    commit(c.repo, "Initial public release");
    git(c.repo, "switch", "-q", "-c", "topic");
    commit(c.repo, "perf(db): faster reads");
    git(c.repo, "switch", "-q", "main");
    git(c.repo, "merge", "-q", "--no-ff", "-m", "Merge branch 'topic'", "topic");
    git(c.repo, "tag", "v1.1.0");
    const r = run(c.repo, c.log, "release-notes.sh", ["v1.1.0"]);
    expect(r.status, r.stderr).toBe(0);
    const short = (subject: string) => git(c.repo, "log", "--format=%h", `--grep=${subject}`, "-F", "-n1");
    expect(r.stdout).toBe(
      [
        "## Changes since v1.0.0",
        "",
        "### Breaking changes",
        "",
        `- body change (${short("body change")})`,
        `- **deps:** require Node 24 (${short("require Node 24")})`,
        "",
        "### Features",
        "",
        `- **ui:** named layouts (UI-7) (#13) (${short("named layouts")})`,
        "",
        "### Fixes",
        "",
        `- **forms:** send the draft version (FIX-1) (#12) (${short("send the draft")})`,
        "",
        "### Performance",
        "",
        `- **db:** faster reads (${short("faster reads")})`,
        "",
        "### Other",
        "",
        `- Initial public release (${short("Initial public release")})`,
        `- refactor: tidy (${short("tidy")})`,
        "",
      ].join("\n"),
    );
  });

  it("lists every commit for the first release", SHELL, () => {
    const c = makeRepo();
    commit(c.repo, "feat: one");
    git(c.repo, "tag", "legacy-v1");
    git(c.repo, "tag", "v0.0.1-rc.1");
    git(c.repo, "tag", "v0.1.0");
    const r = run(c.repo, c.log, "release-notes.sh", ["v0.1.0"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^## Changes\n/);
    expect(r.stdout).toContain("- one (");
    expect(r.stdout).toContain("- chore: initial (");
  });

  it("refuses a tag that does not exist", SHELL, () => {
    const c = makeRepo();
    const r = run(c.repo, c.log, "release-notes.sh", ["v9.9.9"]);
    expect(r.status).not.toBe(0);
  });
});

describe("tag.sh (make tag VERSION=...)", () => {
  let c: ReturnType<typeof makeRepo>;
  let head: string;

  beforeEach(() => {
    c = makeRepo();
    commit(c.repo, "feat: one");
    git(c.repo, "tag", "-a", "v1.0.0", "-m", "v1.0.0");
    head = commit(c.repo, "fix: two");
    git(c.repo, "push", "-q", "--tags", "origin", "main");
  });

  function tag(version: string | undefined, env: Env = {}) {
    return run(c.repo, c.log, "tag.sh", version === undefined ? [] : [version], env);
  }

  function remoteTag(name: string) {
    return spawnSync("git", ["--git-dir", c.origin, "rev-parse", "--verify", "-q", `refs/tags/${name}^{commit}`], { encoding: "utf8" }).stdout.trim();
  }

  it.each(["1.1.0", "v1.1.0"])("creates an annotated v-tag on main's HEAD and pushes only that tag (%s)", SHELL, (version) => {
    const r = tag(version);
    expect(r.status, r.stderr).toBe(0);
    expect(remoteTag("v1.1.0")).toBe(head);
    expect(git(c.repo, "cat-file", "-t", "v1.1.0")).toBe("tag");
    expect(r.stdout).toContain(`v1.1.0 ${head}`);
  });

  it.each([
    ["no VERSION", undefined, /VERSION=/],
    ["a malformed VERSION", "1.1", /X\.Y\.Z/],
    ["a pre-release VERSION", "1.1.0-rc.1", /X\.Y\.Z/],
    ["an existing tag", "1.0.0", /already exists/],
    ["a VERSION not newer than the latest release tag", "0.9.0", /not newer than v1\.0\.0/],
  ])("refuses %s", SHELL, (_label, version, message) => {
    const r = tag(version);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(message);
    expect(remoteTag("v1.1.0")).toBe("");
    expect(remoteTag("v0.9.0")).toBe("");
  });

  it("refuses with uncommitted changes", SHELL, () => {
    writeFileSync(path.join(c.repo, "dirty.txt"), "x\n");
    const r = tag("1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/uncommitted/);
    expect(remoteTag("v1.1.0")).toBe("");
  });

  it("refuses when HEAD is not origin/main (a local commit not pushed)", SHELL, () => {
    commit(c.repo, "feat: local only");
    const r = tag("1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/origin\/main/);
    expect(remoteTag("v1.1.0")).toBe("");
    expect(git(c.repo, "tag", "--list", "v1.1.0")).toBe("");
  });

  it("refuses a tag that exists only on the remote", SHELL, () => {
    const other = path.join(c.dir, "other");
    git(c.dir, "clone", "-q", c.origin, other);
    git(other, "tag", "v1.1.0", "HEAD~1");
    git(other, "push", "-q", "origin", "v1.1.0");
    const r = tag("1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/already exists/);
  });
});

describe("make tag", () => {
  it("runs tag.sh with VERSION", () => {
    const r = spawnSync("make", ["-n", "-C", root, "tag", "VERSION=1.2.3"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('deploy/release/tag.sh "1.2.3"');
  });
});

describe("the release workflow (.github/workflows/release.yml)", () => {
  let workflow = "";
  let lines: string[] = [];
  beforeAll(() => {
    const file = path.join(root, ".github/workflows/release.yml");
    workflow = existsSync(file) ? readFileSync(file, "utf8") : "";
    lines = workflow.split("\n");
  });

  it("runs only on pushed vX.Y.Z tags", () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}tags:\n {6}- "v\*\.\*\.\*"\n(?! )/m);
    expect(workflow).not.toMatch(/pull_request|workflow_dispatch|branches:|schedule:/);
  });

  it("has no default permissions and the job gets only contents and packages write", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    const granted = lines.filter((l) => /^ {6}[a-z-]+: (read|write|none)$/.test(l)).map((l) => l.trim());
    expect(granted.sort()).toEqual(["contents: write", "packages: write"]);
    expect(lines.filter((l) => /^\s*permissions:/.test(l))).toHaveLength(2);
  });

  it("pins every action by commit SHA and the BuildKit image by digest", () => {
    const uses = lines.filter((l) => /^\s*(- )?uses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d/);
    expect(workflow).toMatch(/image=moby\/buildkit:v[\d.]+@sha256:[0-9a-f]{64}/);
  });

  it("stores no secret in GitHub: only the workflow's own token is used", () => {
    expect(workflow).not.toMatch(/secrets\./);
    expect(workflow.match(/\$\{\{\s*github\.token\s*\}\}/g)?.length).toBeGreaterThan(0);
  });

  it("checks out without persisting credentials, with full history for the main and notes checks", () => {
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain("fetch-depth: 0");
  });

  it("runs the build through ci-release.sh and is never a quality gate (no verify, tests or npm)", () => {
    expect(workflow).toMatch(/deploy\/release\/ci-release\.sh "\$GITHUB_REF_NAME"/);
    expect(workflow).not.toMatch(/make |npm|npx|playwright|vitest/);
  });

  it("never runs the same tag twice at once, and never drops a tag pushed while another runs", () => {
    expect(workflow).toMatch(/^concurrency:\n {2}group: release-\$\{\{ github\.ref_name \}\}\n {2}cancel-in-progress: false$/m);
  });
});

describe("the image carries the tag", () => {
  it("the runtime stage of the Dockerfile turns the RELEASE_TAG build argument into the environment", () => {
    const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
    const runtime = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(runtime).toMatch(/^ARG RELEASE_TAG=""$/m);
    expect(runtime).toMatch(/^ENV RELEASE_TAG=\$\{RELEASE_TAG\}$/m);
  });
});
