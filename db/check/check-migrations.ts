// Fails when src/server/db/schema.ts has changes that db/migrations does not
// contain, i.e. someone edited the schema and forgot `npm run db:generate`.
//
// Runs drizzle-kit generate against a throwaway copy of db/migrations and
// requires it to confirm there is nothing to generate (see ./verdict.ts).
// db/migrations itself is never touched.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";

import { judgeGenerateRun } from "./verdict";

const root = process.cwd();
const source = path.join(root, "db/migrations");
// drizzle-kit needs a path relative to the working directory; tmp/ is gitignored.
const tmpDir = path.join(root, "tmp");
const PREFIX = "migration-check-";
const relativeCopy = path.join("tmp", `${PREFIX}${process.pid}`);
const copy = path.join(root, relativeCopy);

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Removes copies left behind by runs that were killed before cleaning up. */
function sweepStaleCopies(): void {
  let entries: string[];
  try {
    entries = readdirSync(tmpDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.startsWith(PREFIX)) continue;
    const pid = Number(name.slice(PREFIX.length));
    if (!Number.isInteger(pid) || pid === process.pid || !isPidAlive(pid)) {
      rmSync(path.join(tmpDir, name), { recursive: true, force: true });
    }
  }
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

sweepStaleCopies();
rmSync(copy, { recursive: true, force: true });
mkdirSync(copy, { recursive: true });
let ok = false;
try {
  cpSync(source, copy, { recursive: true });
  const before = listFiles(copy);
  const result = spawnSync(
    "npx",
    ["drizzle-kit", "generate", "--dialect", "postgresql", "--schema", "./src/server/db/schema.ts", "--out", relativeCopy],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const verdict = judgeGenerateRun({
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: `${result.stderr ?? ""}${result.error ? `\nError: ${result.error.message}` : ""}`,
    addedFiles: listFiles(copy).filter((file) => !before.includes(file)),
  });
  if (verdict.ok) {
    console.log("check-migrations: db/migrations matches schema.ts");
    ok = true;
  } else {
    console.error(`check-migrations: ${verdict.reason}`);
    console.error("Run `npm run db:generate -- --name <change>` in a terminal and commit the result.");
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
  try {
    rmdirSync(tmpDir); // only succeeds when empty
  } catch {
    // tmp/ holds other things; leave it.
  }
}
process.exit(ok ? 0 : 1);
