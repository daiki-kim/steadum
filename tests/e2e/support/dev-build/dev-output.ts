import fs from "node:fs";
import path from "node:path";

/**
 * HARNESS-6: `next dev` keeps its output in `<root>/.next/dev`. With output
 * left there by an earlier `next dev` (after `make verify` in the main
 * checkout), the development-build E2E recompiled routes until all five tests
 * timed out, and passed once `.next/dev` was removed. The run therefore starts
 * from an empty `.next/dev`. The production build (`.next` outside `dev/`) is
 * left alone.
 *
 * A `next dev` that is still running (for example `make up` in this checkout)
 * holds `.next/dev/lock`, which records its pid. That output is never removed:
 * the run stops with a message instead, so the PO's dev server is not broken.
 */
export function clearStaleDevOutput(root: string, isAlive: (pid: number) => boolean = processIsAlive): void {
  const devDir = path.join(root, ".next", "dev");
  const pid = lockOwnerPid(path.join(devDir, "lock"));
  if (pid !== undefined && isAlive(pid)) {
    throw new Error(
      `a next dev server (pid ${pid}) is using ${devDir}; stop it (for example \`make up\`) before running the development-build E2E`,
    );
  }
  fs.rmSync(devDir, { recursive: true, force: true });
}

function lockOwnerPid(lockPath: string): number | undefined {
  let content: string;
  try {
    content = fs.readFileSync(lockPath, "utf8");
  } catch {
    return undefined;
  }
  try {
    const pid = (JSON.parse(content) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
