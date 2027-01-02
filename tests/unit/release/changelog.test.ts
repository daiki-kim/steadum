// CHANGELOG-1: the user-facing release notes. deploy/release/changelog.mjs
// (the one parser of the notes file and of tag messages), tag.sh (make tag
// NOTES=... YES=...), draft-notes.sh, build-image.sh (the changelog baked
// into the image) and ci-release.sh (the GitHub Release's in-app section),
// driven with real git in temporary repositories whose "origin" is a local
// bare repository, and the fake docker and gh of tests/unit/release/fakes.
// GIT_ALLOW_PROTOCOL=file refuses every network remote, so nothing here can
// reach GitHub or a registry.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const fakes = fileURLToPath(new URL("./fakes", import.meta.url));
const SHELL = { timeout: 60_000 };
const GHCR_IMAGE = "ghcr.io/example/steadum";
const FENCE3 = "```";

let work: string;

type Env = Record<string, string | undefined>;

const GIT_ENV: Env = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function clean(env: Env) {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
}

function git(cwd: string, args: string[], env: Env = {}) {
  const r = spawnSync("git", ["-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
    env: clean({ PATH: process.env.PATH, HOME: process.env.HOME, ...GIT_ENV, ...env }),
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(repo: string, message: string) {
  git(repo, ["commit", "-q", "--allow-empty", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

/** An annotated tag whose tagger date is DATE (ISO). */
function annotated(repo: string, name: string, message: string, date: string, target = "HEAD") {
  git(repo, ["tag", "-a", "--cleanup=verbatim", name, "-m", message, target], { GIT_COMMITTER_DATE: date });
}

/** Tracked (and staged) files of deploy/release only, as in release-scripts.test.ts. */
function copyTracked(from: string, dir: string, to: string) {
  const files = git(from, ["ls-files", "-z", "--", dir]).split("\0").filter(Boolean);
  for (const file of files) {
    const source = path.join(from, file);
    if (!existsSync(source)) continue;
    mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    cpSync(source, path.join(to, file));
  }
}

/** A checkout with a local bare "origin": main holds the scripts and a .gitignore with tmp/. */
function makeRepo() {
  const dir = mkdtempSync(path.join(work, "case-"));
  const origin = path.join(dir, "origin.git");
  const repo = path.join(dir, "repo");
  git(dir, ["init", "-q", "--bare", origin]);
  git(dir, ["init", "-q", repo]);
  copyTracked(root, "deploy/release", repo);
  writeFileSync(path.join(repo, ".gitignore"), "tmp/\n");
  git(repo, ["add", "."]);
  commit(repo, "chore: initial");
  git(repo, ["remote", "add", "origin", origin]);
  git(repo, ["push", "-q", "origin", "main"]);
  git(repo, ["fetch", "-q", "origin"]);
  return { dir, repo, origin, log: path.join(dir, "calls.log") };
}

function run(repo: string, log: string, command: string[], env: Env = {}, input?: string) {
  if (!existsSync(log)) writeFileSync(log, "");
  const r = spawnSync(command[0] ?? "", command.slice(1), {
    cwd: repo,
    encoding: "utf8",
    input,
    env: clean({ PATH: `${fakes}:${process.env.PATH}`, HOME: process.env.HOME, FAKE_LOG: log, ...GIT_ENV, ...env }),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

const script = (repo: string, name: string) => path.join(repo, "deploy/release", name);

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "steadum-changelog1-test-"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const JA = "- 食品の検索で読み方でも見つかるようにしました\n- よく食べる食品に目安量を追加しました";
const EN = "- Food search finds foods by reading\n- Everyday foods have natural portions";

describe("changelog.mjs --check (the notes file, as tag.sh reads it)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(work, "notes-"));
  });

  function check(content: string | Buffer) {
    const file = path.join(dir, "notes.md");
    writeFileSync(file, content);
    return spawnSync("node", [path.join(root, "deploy/release/changelog.mjs"), "--check", file], { encoding: "utf8" });
  }

  it("accepts [ja] with an optional [en] and prints both blocks as the app shows them", () => {
    const r = check(`[ja]\n${JA}\n\n[en]\n${EN}\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`[ja]\n${JA}\n\n[en]\n${EN}\n`);
  });

  it("trims blank lines around a block and trailing spaces, and says ja is shown when there is no [en]", () => {
    const r = check(`\n[ja]\n\n- 一つ目  \n- 二つ目\n\n\n`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("[ja]\n- 一つ目\n- 二つ目\n\n[en]\n(none: English readers see the Japanese text)\n");
  });

  it("keeps text that only looks like markup when it is no HTML tag (a < before a digit or a space)", () => {
    const r = check("[ja]\n- 1 < 2 のときの表示を直しました\n- <3 は文字のままです\n");
    expect(r.status, r.stderr).toBe(0);
  });

  it("accepts exactly 2000 characters (counted as code points) in a block", () => {
    const r = check(`[ja]\n${"食".repeat(1999)}😀\n`);
    expect(r.status, r.stderr).toBe(0);
  });

  it.each([
    ["an unknown block", "[ja]\n- a\n\n[fr]\n- b\n", /unknown block \[fr\]/],
    ["a block written twice", "[ja]\n- a\n\n[ja]\n- b\n", /\[ja\] appears twice/],
    ["no [ja] block", "[en]\n- a\n", /\[ja\] is missing/],
    ["an empty [ja]", "[ja]\n\n\n[en]\n- a\n", /\[ja\] is empty/],
    ["an empty [en]", "[ja]\n- a\n\n[en]\n\n", /\[en\] is empty/],
    ["text before the first block", "notes\n[ja]\n- a\n", /before the first block/],
    ["an HTML tag", "[ja]\n- <b>太字</b>にしました\n", /HTML/],
    ["an HTML closing tag", "[ja]\n- a </p>\n", /HTML/],
    ["an HTML comment", "[ja]\n- a <!-- x -->\n", /HTML/],
    ["a CR", "[ja]\r\n- a\r\n", /CR/],
    ["a NUL byte", "[ja]\n- a\0\n", /NUL/],
    ["a control character", "[ja]\n- a\x1b[31m\n", /control character/],
    ["more than 2000 characters in [ja]", `[ja]\n${"あ".repeat(2001)}\n`, /\[ja\] has 2001 characters \(at most 2000\)/],
    ["more than 2000 characters in [en]", `[ja]\n- a\n\n[en]\n${"a".repeat(2001)}\n`, /\[en\] has 2001 characters/],
  ])("refuses %s", (_label, content, message) => {
    const r = check(content);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(message);
  });

  it("refuses a file that is not UTF-8", () => {
    const r = check(Buffer.from([0x5b, 0x6a, 0x61, 0x5d, 0x0a, 0x2d, 0x20, 0x82, 0xa0, 0x0a]));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/UTF-8/);
  });
});

describe("tag.sh with the notes file (make tag VERSION=... NOTES=... YES=...)", () => {
  let c: ReturnType<typeof makeRepo>;
  let head: string;

  beforeEach(() => {
    c = makeRepo();
    commit(c.repo, "feat: one");
    annotated(c.repo, "v1.0.0", "v1.0.0", "2026-12-01T10:00:00Z");
    head = commit(c.repo, "fix: two");
    git(c.repo, ["push", "-q", "--tags", "origin", "main"]);
  });

  function notes(content: string | Buffer, name = "tmp/release-notes.md") {
    const file = path.join(c.repo, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  }

  function tag(env: Env = {}, input?: string) {
    return run(c.repo, c.log, ["bash", script(c.repo, "tag.sh"), "1.1.0"], { YES: "1", ...env }, input);
  }

  const remoteTag = () =>
    spawnSync("git", ["--git-dir", c.origin, "rev-parse", "--verify", "-q", "refs/tags/v1.1.0"], { encoding: "utf8" }).stdout.trim();
  const localTag = () => git(c.repo, ["tag", "--list", "v1.1.0"]);
  /** The tag object's message (after its header). */
  const message = () => {
    const object = spawnSync("git", ["-C", c.repo, "cat-file", "tag", "v1.1.0"], { encoding: "utf8" }).stdout;
    return object.slice(object.indexOf("\n\n") + 2);
  };

  it("reads tmp/release-notes.md by default; the message is the version, a blank line, then the blocks", SHELL, () => {
    notes(`[ja]\n${JA}\n\n[en]\n${EN}\n`);
    const r = tag();
    expect(r.status, r.stderr).toBe(0);
    expect(git(c.repo, ["cat-file", "-t", "v1.1.0"])).toBe("tag");
    expect(remoteTag()).not.toBe("");
    expect(message()).toBe(`v1.1.0\n\n[ja]\n${JA}\n\n[en]\n${EN}\n`);
    expect(git(c.repo, ["tag", "-n1", "--list", "v1.1.0"])).toMatch(/^v1\.1\.0 +v1\.1\.0$/);
    expect(r.stdout).toContain(JA);
    expect(r.stdout).toContain(`v1.1.0 ${head}`);
  });

  it("keeps lines starting with # (no comment stripping)", SHELL, () => {
    notes("[ja]\n# 1月の更新\n- 体重の入力を直しました\n");
    const r = tag();
    expect(r.status, r.stderr).toBe(0);
    expect(message()).toBe("v1.1.0\n\n[ja]\n# 1月の更新\n- 体重の入力を直しました\n");
  });

  it("takes an absolute NOTES path", SHELL, () => {
    const outside = path.join(c.dir, "outside.md");
    writeFileSync(outside, "[ja]\n- a\n");
    const r = tag({ NOTES: outside });
    expect(r.status, r.stderr).toBe(0);
    expect(message()).toBe("v1.1.0\n\n[ja]\n- a\n");
  });

  it("NOTES=none tags a release without user-facing notes: the message is the version alone", SHELL, () => {
    const r = tag({ NOTES: "none" });
    expect(r.status, r.stderr).toBe(0);
    expect(message()).toBe("v1.1.0\n");
  });

  it.each([
    ["a missing file", undefined, /release-notes\.md is missing/],
    ["an unknown block", "[ja]\n- a\n[de]\n- b\n", /unknown block \[de\]/],
    ["an empty [ja]", "[ja]\n\n[en]\n- a\n", /\[ja\] is empty/],
    ["<b>", "[ja]\n- <b>a</b>\n", /HTML/],
    ["a CR", "[ja]\r\n- a\r\n", /CR/],
    ["more than 2000 characters", `[ja]\n${"a".repeat(2001)}\n`, /2001 characters/],
  ])("refuses %s, creating and pushing no tag", SHELL, (_label, content, expected) => {
    if (content !== undefined) notes(content);
    const r = tag();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(expected);
    expect(localTag()).toBe("");
    expect(remoteTag()).toBe("");
  });

  it.each([
    ["no answer (stdin closed)", undefined],
    ["n", "n\n"],
    ["an answer other than y", "yes please\n"],
  ])("without YES=1 shows the notes, asks, and %s creates no tag", SHELL, (_label, input) => {
    notes("[ja]\n- a\n");
    const r = tag({ YES: undefined }, input);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain("[ja]\n- a\n");
    expect(r.stderr).toMatch(/cannot be edited/);
    expect(localTag()).toBe("");
    expect(remoteTag()).toBe("");
  });

  it("without YES=1 creates the tag after a y at the prompt", SHELL, () => {
    notes("[ja]\n- a\n");
    const r = tag({ YES: undefined }, "y\n");
    expect(r.status, r.stderr).toBe(0);
    expect(remoteTag()).not.toBe("");
  });

  it("asks when YES is anything but 1", SHELL, () => {
    notes("[ja]\n- a\n");
    const r = tag({ YES: "true" });
    expect(r.status).not.toBe(0);
    expect(localTag()).toBe("");
  });
});

describe("make tag", () => {
  it("passes VERSION, NOTES (default tmp/release-notes.md) and YES to tag.sh", () => {
    const d = spawnSync("make", ["-n", "-C", root, "tag", "VERSION=1.2.3"], { encoding: "utf8" });
    expect(d.status, d.stderr).toBe(0);
    expect(d.stdout.trim()).toBe('NOTES="tmp/release-notes.md" YES="" deploy/release/tag.sh "1.2.3"');
    const r = spawnSync("make", ["-n", "-C", root, "tag", "VERSION=1.2.3", "NOTES=none", "YES=1"], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe('NOTES="none" YES="1" deploy/release/tag.sh "1.2.3"');
  });
});

describe("changelog.mjs --repo --out (the file baked into the image)", () => {
  let c: ReturnType<typeof makeRepo>;
  beforeEach(() => {
    c = makeRepo();
  });

  function bake() {
    const out = path.join(c.dir, "out", "changelog.json");
    mkdirSync(path.dirname(out), { recursive: true });
    const r = spawnSync("node", [script(c.repo, "changelog.mjs"), "--repo", c.repo, "--out", out], {
      encoding: "utf8",
      env: clean({ PATH: process.env.PATH, HOME: process.env.HOME, ...GIT_ENV }),
    });
    return { ...r, json: existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as unknown) : undefined };
  }

  it("lists only annotated, noted, merged vX.Y.Z tags, newest version first, with the tagger date", SHELL, () => {
    commit(c.repo, "feat: a");
    git(c.repo, ["tag", "v0.1.0"]); // lightweight (like v0.1.0..v0.1.3 today)
    annotated(c.repo, "v0.1.1", "v0.1.1", "2026-12-10T00:00:00Z"); // annotated, bare message
    commit(c.repo, "feat: b");
    annotated(c.repo, "v0.2.0", "v0.2.0\n\n[ja]\n- 二つ目\n", "2026-12-20T09:30:00+09:00");
    annotated(c.repo, "legacy-v9", "legacy-v9\n\n[ja]\n- 旧版\n", "2026-12-21T00:00:00Z"); // not a release tag
    annotated(c.repo, "v0.2.1-rc.1", "v0.2.1-rc.1\n\n[ja]\n- 候補\n", "2026-12-22T00:00:00Z"); // not a release tag
    commit(c.repo, "feat: c");
    // Tagged later in time but a lower version: the order follows the version.
    annotated(c.repo, "v0.10.0", `v0.10.0\n\n[ja]\n${JA}\n\n[en]\n${EN}\n`, "2026-12-30T00:00:00Z");
    annotated(c.repo, "v0.9.0", "v0.9.0\n\n[ja]\n- 九\n", "2027-01-01T00:00:00Z");
    git(c.repo, ["switch", "-q", "-c", "side"]);
    commit(c.repo, "feat: off main");
    annotated(c.repo, "v0.11.0", "v0.11.0\n\n[ja]\n- 未マージ\n", "2027-01-02T00:00:00Z"); // not merged into HEAD
    git(c.repo, ["switch", "-q", "main"]);

    const r = bake();
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toEqual([
      { version: "v0.10.0", date: "2026-12-30T00:00:00.000Z", ja: JA, en: EN },
      { version: "v0.9.0", date: "2027-01-01T00:00:00.000Z", ja: "- 九", en: null },
      { version: "v0.2.0", date: "2026-12-20T00:30:00.000Z", ja: "- 二つ目", en: null },
    ]);
  });

  it("writes [] when the release tags carry no notes (today's v0.1.0..v0.1.3), and succeeds", SHELL, () => {
    commit(c.repo, "feat: a");
    git(c.repo, ["tag", "v0.1.0"]);
    git(c.repo, ["tag", "v0.1.1"]);
    annotated(c.repo, "v0.1.2", "v0.1.2", "2026-12-10T00:00:00Z");
    annotated(c.repo, "v0.1.3", "v0.1.3", "2026-12-11T00:00:00Z");
    const r = bake();
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toEqual([]);
  });

  it("writes [] for a repository with no tag at all", SHELL, () => {
    const r = bake();
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toEqual([]);
  });

  it("leaves out, with a warning and without failing, a tag whose notes are invalid or whose subject is not its name", SHELL, () => {
    commit(c.repo, "feat: a");
    annotated(c.repo, "v1.0.0", "v1.0.0\n\n[ja]\n- <b>a</b>\n", "2026-12-10T00:00:00Z");
    annotated(c.repo, "v1.1.0", "v1.0.9\n\n[ja]\n- 名前違い\n", "2026-12-11T00:00:00Z");
    annotated(c.repo, "v1.2.0", "v1.2.0\n\n[ja]\n- 正しい\n", "2026-12-12T00:00:00Z");
    const r = bake();
    expect(r.status, r.stderr).toBe(0);
    expect(r.json).toEqual([{ version: "v1.2.0", date: "2026-12-12T00:00:00.000Z", ja: "- 正しい", en: null }]);
    expect(r.stderr).toMatch(/v1\.0\.0.*HTML/);
    expect(r.stderr).toMatch(/v1\.1\.0.*subject/);
  });

  it("keeps at most the newest 100 versions", SHELL, () => {
    commit(c.repo, "feat: a");
    for (let i = 0; i < 101; i++) annotated(c.repo, `v1.${i}.0`, `v1.${i}.0\n\n[ja]\n- ${i}\n`, "2026-12-12T00:00:00Z");
    const r = bake();
    expect(r.status, r.stderr).toBe(0);
    const list = r.json as { version: string }[];
    expect(list).toHaveLength(100);
    expect(list[0]?.version).toBe("v1.100.0");
    expect(list[99]?.version).toBe("v1.1.0");
  });
});

describe("build-image.sh bakes the changelog (make release, make release-dry-run, the workflow)", () => {
  it("passes a changelog build context holding the noted tags merged into HEAD, and removes it afterwards", SHELL, () => {
    const c = makeRepo();
    commit(c.repo, "feat: a");
    git(c.repo, ["tag", "v0.1.0"]);
    annotated(c.repo, "v0.2.0", "v0.2.0\n\n[ja]\n- 二つ目\n", "2026-12-20T00:00:00Z");
    const r = run(c.repo, c.log, ["bash", script(c.repo, "release.sh"), "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    const builds = r.calls.filter((call) => call.startsWith("docker buildx build"));
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatch(/ --build-context changelog=\S+ /);
    expect(JSON.parse(readFileSync(`${c.log}.changelog`, "utf8"))).toEqual([
      { version: "v0.2.0", date: "2026-12-20T00:00:00.000Z", ja: "- 二つ目", en: null },
    ]);
    const context = /--build-context changelog=(\S+)/.exec(builds[0] ?? "")?.[1] ?? "";
    expect(context).not.toBe("");
    expect(existsSync(context)).toBe(false);
  });
});

describe("the Dockerfile and prod-local.sh", () => {
  const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
  const runtime = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));

  it("copies changelog.json from the changelog build context into /app after the RELEASE_TAG layers", () => {
    const copy = runtime.search(/^COPY --from=changelog --chown=root:root changelog\.json \/app\/changelog\.json$/m);
    expect(copy).toBeGreaterThan(0);
    expect(copy).toBeGreaterThan(runtime.search(/^ENV RELEASE_TAG=/m));
    expect(copy).toBeLessThan(runtime.search(/^USER node$/m));
    // No stage named changelog: without the build context the COPY cannot fall back to an empty stage.
    expect(dockerfile).not.toMatch(/ AS changelog\s*$/im);
  });

  it("prod-local.sh builds with a changelog context holding []", () => {
    const prodLocal = readFileSync(path.join(root, "deploy/container/prod-local.sh"), "utf8");
    expect(prodLocal).toMatch(/printf '\[\]\\n' >"\$changelog_context\/changelog\.json"/);
    expect(prodLocal).toMatch(/^docker build --build-context "changelog=\$changelog_context" -t "\$image" "\$root"$/m);
  });
});

describe("draft-notes.sh", () => {
  it("drafts [ja] from the feat and fix subjects since the last release tag reachable from HEAD", SHELL, () => {
    const c = makeRepo();
    commit(c.repo, "feat: before the release");
    annotated(c.repo, "v1.0.0", "v1.0.0", "2026-12-10T00:00:00Z");
    commit(c.repo, "feat(foods): natural portions (FOOD-14) (#94)");
    commit(c.repo, "docs: explain");
    commit(c.repo, "fix!: keep the draft");
    commit(c.repo, "refactor(ui): tidy");
    git(c.repo, ["switch", "-q", "-c", "topic"]);
    commit(c.repo, "fix(meals): copy the right day");
    git(c.repo, ["switch", "-q", "main"]);
    git(c.repo, ["merge", "-q", "--no-ff", "-m", "Merge branch 'topic'", "topic"]);
    const r = run(c.repo, c.log, ["bash", script(c.repo, "draft-notes.sh")]);
    expect(r.status, r.stderr).toBe(0);
    const draft = readFileSync(path.join(c.repo, "tmp/release-notes.md"), "utf8");
    expect(draft.split("\n")[0]).toBe("[ja]");
    expect(draft.split("\n").slice(1).filter(Boolean).sort()).toEqual(
      ["- copy the right day", "- keep the draft", "- natural portions (FOOD-14) (#94)"].sort(),
    );
    expect(draft).not.toMatch(/before the release|explain|tidy|Merge/);
    expect(git(c.repo, ["status", "--porcelain"])).toBe("");
  });

  it("never overwrites an existing notes file", SHELL, () => {
    const c = makeRepo();
    mkdirSync(path.join(c.repo, "tmp"));
    writeFileSync(path.join(c.repo, "tmp/release-notes.md"), "[ja]\n- mine\n");
    const r = run(c.repo, c.log, ["bash", script(c.repo, "draft-notes.sh")]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/exists/);
    expect(readFileSync(path.join(c.repo, "tmp/release-notes.md"), "utf8")).toBe("[ja]\n- mine\n");
  });
});

describe("ci-release.sh: annotated tags and the in-app section of the GitHub Release", () => {
  let c: ReturnType<typeof makeRepo>;
  let sha: string;

  beforeEach(() => {
    c = makeRepo();
    commit(c.repo, "feat(ui): first feature (#1)");
    annotated(c.repo, "v1.0.0", "v1.0.0", "2026-12-10T00:00:00Z");
    commit(c.repo, "feat(meals): add meal copy (#2)");
    sha = commit(c.repo, "fix(heatmap): keep the label inside (#3)");
    git(c.repo, ["push", "-q", "origin", "main"]);
  });

  function ciRelease(tag: string) {
    return run(c.repo, c.log, ["bash", script(c.repo, "ci-release.sh"), tag], { GHCR_IMAGE, GITHUB_SHA: sha });
  }

  function developerNotes(tag: string) {
    return run(c.repo, c.log, ["bash", script(c.repo, "release-notes.sh"), tag]).stdout;
  }

  it("starts the notes with ## In-app changelog (the blocks in a fence) and keeps the developer sections unchanged", SHELL, () => {
    annotated(c.repo, "v1.1.0", `v1.1.0\n\n[ja]\n- 食事のコピー\n- ${FENCE3} を含む行\n\n[en]\n- Meal copy\n`, "2026-12-20T00:00:00Z");
    git(c.repo, ["push", "-q", "origin", "v1.1.0"]);
    const r = ciRelease("v1.1.0");
    expect(r.status, r.stderr).toBe(0);
    const notes = readFileSync(`${c.log}.notes`, "utf8");
    // The fence is longer than any run of backquotes in the notes.
    const fence = FENCE3 + "`";
    const inApp = ["## In-app changelog", "", fence + "text", "[ja]", "- 食事のコピー", `- ${FENCE3} を含む行`, "", "[en]", "- Meal copy", fence, "", ""].join("\n");
    expect(notes.startsWith(inApp + "## Image\n")).toBe(true);
    expect(notes.endsWith(developerNotes("v1.1.0"))).toBe(true);
    expect(notes).toContain(`${GHCR_IMAGE}:v1.1.0`);
    expect(JSON.parse(readFileSync(`${c.log}.changelog`, "utf8"))).toEqual([
      { version: "v1.1.0", date: "2026-12-20T00:00:00.000Z", ja: `- 食事のコピー\n- ${FENCE3} を含む行`, en: "- Meal copy" },
    ]);
  });

  it("says so in the in-app section when the tag carries no notes (NOTES=none)", SHELL, () => {
    annotated(c.repo, "v1.1.0", "v1.1.0", "2026-12-20T00:00:00Z");
    git(c.repo, ["push", "-q", "origin", "v1.1.0"]);
    const r = ciRelease("v1.1.0");
    expect(r.status, r.stderr).toBe(0);
    const notes = readFileSync(`${c.log}.notes`, "utf8");
    expect(notes.startsWith("## In-app changelog\n\nNo user-facing notes.\n\n## Image\n")).toBe(true);
  });

  it("refuses a pushed lightweight tag before building or releasing", SHELL, () => {
    git(c.repo, ["tag", "v1.1.0"]);
    git(c.repo, ["push", "-q", "origin", "v1.1.0"]);
    const r = ciRelease("v1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("refs/tags/v1.1.0 is a 'commit' object");
    expect(r.stderr).toMatch(/v1\.1\.0 is not an annotated tag .*delete it and tag again/);
    expect(r.calls.some((call) => call.startsWith("docker"))).toBe(false);
    expect(r.calls.some((call) => call.startsWith("gh release create"))).toBe(false);
  });

  it("refetches the tags: a checkout holding the pushed annotated tag as a lightweight ref still releases its notes", SHELL, () => {
    annotated(c.repo, "v1.1.0", "v1.1.0\n\n[ja]\n- 注記\n", "2026-12-20T00:00:00Z");
    git(c.repo, ["push", "-q", "origin", "v1.1.0"]);
    git(c.repo, ["tag", "-d", "v1.1.0"]);
    git(c.repo, ["tag", "v1.1.0", sha]); // what a tag checkout may store
    const r = ciRelease("v1.1.0");
    expect(r.status, r.stderr).toBe(0);
    expect(git(c.repo, ["cat-file", "-t", "refs/tags/v1.1.0"])).toBe("tag");
    expect(readFileSync(`${c.log}.notes`, "utf8")).toContain("- 注記");
  });

  it("refuses a pushed tag whose notes are invalid (the in-app changelog would silently drop them)", SHELL, () => {
    annotated(c.repo, "v1.1.0", "v1.1.0\n\n[ja]\n- <b>a</b>\n", "2026-12-20T00:00:00Z");
    git(c.repo, ["push", "-q", "origin", "v1.1.0"]);
    const r = ciRelease("v1.1.0");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/HTML/);
    expect(r.calls.some((call) => call.startsWith("docker"))).toBe(false);
  });
});
