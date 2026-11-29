/**
 * Decides whether a `drizzle-kit generate` run against a throwaway copy of
 * db/migrations shows that the schema and the migrations agree.
 *
 * Pass only on positive evidence: drizzle-kit must say "No schema changes".
 * A rename makes drizzle-kit ask an interactive question; without a TTY it
 * prints an Error and still exits 0 without writing anything, so "exit 0 and
 * no new files" alone is not proof.
 */
export type GenerateRun = {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Files that appeared in the copy during the run. */
  addedFiles: string[];
};

export type Verdict = { ok: true } | { ok: false; reason: string };

export const NO_CHANGES_MARKER = "No schema changes";

export function judgeGenerateRun(run: GenerateRun): Verdict {
  if (run.status !== 0) return { ok: false, reason: `drizzle-kit generate exited with ${run.status}` };
  if (/\bError\b/.test(run.stdout) || /\bError\b/.test(run.stderr)) {
    const line = `${run.stderr}\n${run.stdout}`.split("\n").find((text) => /\bError\b/.test(text))?.trim();
    return {
      ok: false,
      reason: `drizzle-kit generate reported an error (a rename needs an interactive answer; run \`npm run db:generate\` in a terminal): ${line}`,
    };
  }
  if (run.addedFiles.length > 0) {
    return { ok: false, reason: `schema.ts differs from db/migrations (would generate: ${run.addedFiles.join(", ")})` };
  }
  if (!run.stdout.includes(NO_CHANGES_MARKER)) {
    return { ok: false, reason: `drizzle-kit generate did not confirm "${NO_CHANGES_MARKER}"` };
  }
  return { ok: true };
}
