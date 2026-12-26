import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/**
 * Finds the private working repository (HARNESS-7).
 *
 * It is checked out at <repo>/private (git-ignored) in the main checkout only.
 * A worktree at <repo>/.worktrees/<ID> has no private/ of its own, so the
 * directory next to the shared git directory (`git rev-parse --git-common-dir`,
 * i.e. <repo>/.git) is tried as well. STEADUM_PRIVATE_DIR (absolute) overrides
 * both. A public clone without the private repo finds nothing.
 */
export type PrivateDir =
  | { found: true; dir: string; via: "STEADUM_PRIVATE_DIR" | "checkout" | "git-common-dir" }
  | { found: false; looked: string[] };

export type PrivateDirDeps = {
  env: Record<string, string | undefined>;
  /** The checkout the tests run from (worktree or main). */
  root: string;
  exists: (path: string) => boolean;
  /** Absolute path of the shared git directory, or undefined outside git. */
  gitCommonDir: () => string | undefined;
};

export function resolvePrivateDir({ env, root, exists, gitCommonDir }: PrivateDirDeps): PrivateDir {
  const override = env.STEADUM_PRIVATE_DIR;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) throw new Error(`STEADUM_PRIVATE_DIR must be an absolute path, got ${override}`);
    // A wrong override is a mistake to report, not a public clone to skip.
    if (!exists(override)) throw new Error(`STEADUM_PRIVATE_DIR points at ${override}, which does not exist`);
    return { found: true, dir: override, via: "STEADUM_PRIVATE_DIR" };
  }
  const inCheckout = join(root, "private");
  if (exists(inCheckout)) return { found: true, dir: inCheckout, via: "checkout" };
  const looked = [inCheckout];
  const common = gitCommonDir();
  if (common !== undefined) {
    const beside = join(dirname(common), "private");
    if (beside !== inCheckout) {
      looked.push(beside);
      if (exists(beside)) return { found: true, dir: beside, via: "git-common-dir" };
    }
  }
  return { found: false, looked };
}

/** `git rev-parse --git-common-dir` of root as an absolute path; undefined when git or the repository is missing. */
export function gitCommonDirOf(root: string): string | undefined {
  try {
    const out = execFileSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? undefined : out;
  } catch {
    return undefined;
  }
}

/** The one line `make test` prints, so a skip is never silent (Vitest hides console output of passing files). */
export function describePrivateDir(result: PrivateDir): string {
  if (result.found) return `spec-coverage: checking ${join(result.dir, "docs", "spec-coverage.md")} (private repo found via ${result.via})`;
  return `spec-coverage: SKIPPED, no private repo (looked at ${result.looked.join(", ")}); expected only in a public clone, else set STEADUM_PRIVATE_DIR to its absolute path`;
}

export function findPrivateDir(root: string, env: Record<string, string | undefined> = process.env): PrivateDir {
  return resolvePrivateDir({ env, root, exists: existsSync, gitCommonDir: () => gitCommonDirOf(root) });
}
