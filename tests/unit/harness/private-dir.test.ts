import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { afterAll, describe, expect, it } from "vitest";

import { describePrivateDir, findPrivateDir, gitCommonDirOf, resolvePrivateDir } from "./private-dir";

// HARNESS-7: main's make verify failed after 9 merges because the coverage
// table named renamed tests, while every worktree verify had skipped the check
// (no private/ in a worktree). The private repo must be found from a worktree.
const REPO = "/r/steadum";
const deps = (present: string[], common: string | undefined = `${REPO}/.git`, env: Record<string, string | undefined> = {}) => ({
  env,
  exists: (path: string) => present.includes(path),
  gitCommonDir: () => common,
});

describe("resolvePrivateDir", () => {
  it("finds <repo>/private from a worktree through the git common dir", () => {
    expect(resolvePrivateDir({ root: `${REPO}/.worktrees/HARNESS-7`, ...deps([`${REPO}/private`]) })).toEqual({
      found: true,
      dir: `${REPO}/private`,
      via: "git-common-dir",
    });
  });

  it("uses private/ of the checkout itself in the main checkout", () => {
    expect(resolvePrivateDir({ root: REPO, ...deps([`${REPO}/private`]) })).toEqual({
      found: true,
      dir: `${REPO}/private`,
      via: "checkout",
    });
  });

  it("prefers STEADUM_PRIVATE_DIR, and refuses a relative or missing one", () => {
    const env = { STEADUM_PRIVATE_DIR: "/elsewhere/private" };
    expect(resolvePrivateDir({ root: REPO, ...deps(["/elsewhere/private", `${REPO}/private`], undefined, env) })).toEqual({
      found: true,
      dir: "/elsewhere/private",
      via: "STEADUM_PRIVATE_DIR",
    });
    expect(() => resolvePrivateDir({ root: REPO, ...deps([], undefined, { STEADUM_PRIVATE_DIR: "private" }) })).toThrow(
      /must be an absolute path/,
    );
    expect(() => resolvePrivateDir({ root: REPO, ...deps([], undefined, env) })).toThrow(/does not exist/);
  });

  it("ignores an empty STEADUM_PRIVATE_DIR", () => {
    expect(resolvePrivateDir({ root: REPO, ...deps([`${REPO}/private`], undefined, { STEADUM_PRIVATE_DIR: "" }) })).toMatchObject({
      found: true,
      via: "checkout",
    });
  });

  it("reports where it looked when there is no private repo (public clone, worktree of one, no git)", () => {
    expect(resolvePrivateDir({ root: REPO, ...deps([]) })).toEqual({ found: false, looked: [`${REPO}/private`] });
    expect(resolvePrivateDir({ root: `${REPO}/.worktrees/X`, ...deps([]) })).toEqual({
      found: false,
      looked: [`${REPO}/.worktrees/X/private`, `${REPO}/private`],
    });
    expect(resolvePrivateDir({ root: REPO, ...deps([], undefined) })).toEqual({ found: false, looked: [`${REPO}/private`] });
  });
});

describe("describePrivateDir", () => {
  it("names the file it checks, or says SKIPPED with every place it looked", () => {
    expect(describePrivateDir({ found: true, dir: `${REPO}/private`, via: "git-common-dir" })).toBe(
      `spec-coverage: checking ${REPO}/private/docs/spec-coverage.md (private repo found via git-common-dir)`,
    );
    expect(describePrivateDir({ found: false, looked: ["/a/private", "/b/private"] })).toBe(
      "spec-coverage: SKIPPED, no private repo (looked at /a/private, /b/private); expected only in a public clone, else set STEADUM_PRIVATE_DIR to its absolute path",
    );
  });
});

// The same resolution against real git repositories: a main checkout with a
// private/ directory and a linked worktree of it.
describe("findPrivateDir with git", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "HARNESS-7-private-dir-")));
  afterAll(() => rmSync(base, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
  const repo = join(base, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  git(repo, "worktree", "add", "-q", join(repo, ".worktrees", "T-1"));
  const worktree = join(repo, ".worktrees", "T-1");

  it("skips (found: false) before the private repo is checked out", () => {
    expect(findPrivateDir(worktree, {})).toEqual({ found: false, looked: [join(worktree, "private"), join(repo, "private")] });
  });

  it("finds it from the worktree once it is there, also as a symlink", () => {
    const real = join(base, "private-repo");
    mkdirSync(real);
    symlinkSync(real, join(repo, "private"));
    expect(gitCommonDirOf(worktree)).toBe(join(repo, ".git"));
    expect(findPrivateDir(worktree, {})).toEqual({ found: true, dir: join(repo, "private"), via: "git-common-dir" });
    expect(findPrivateDir(repo, {})).toEqual({ found: true, dir: join(repo, "private"), via: "checkout" });
  });

  it("finds nothing outside git", () => {
    const plain = join(base, "plain");
    mkdirSync(plain);
    expect(gitCommonDirOf(plain)).toBeUndefined();
    expect(findPrivateDir(plain, {})).toEqual({ found: false, looked: [join(plain, "private")] });
  });
});
