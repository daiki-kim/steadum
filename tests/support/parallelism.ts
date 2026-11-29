import os from "node:os";

/**
 * Worker counts for the test runners (HARNESS-4).
 *
 * Several worktrees run `make verify` on one machine at the same time (load
 * average 20-50 on 10 cores). Starting as many workers as there are cores then
 * only makes every worker slower and runs tests into their timeouts, so the
 * count follows the 1-minute load average sampled when the config loads.
 */

export type Machine = { cpus: number; load1: number };

export function currentMachine(): Machine {
  return { cpus: os.availableParallelism(), load1: os.loadavg()[0] ?? 0 };
}

type Policy = {
  /** Environment variable that overrides the computed count. */
  envName: string;
  /** Upper bound on an idle machine. */
  max: (cpus: number) => number;
  /** Idle cores each worker is given under load. */
  coresPerWorker: number;
};

/**
 * `<envName>` (a positive integer, or `1%`-`100%` of the CPUs) wins; an empty
 * value counts as unset and anything else is an error. Otherwise
 * floor((cpus - load) / coresPerWorker), clamped to [min(2, max), max].
 */
export function resolveWorkers(
  env: Readonly<Record<string, string | undefined>>,
  machine: Machine,
  policy: Policy,
): number | string {
  const raw = env[policy.envName]?.trim();
  if (raw) {
    if (/^[1-9]\d*$/.test(raw)) return Number(raw);
    const percent = /^([1-9]\d*)%$/.exec(raw);
    if (percent && Number(percent[1]) <= 100) return raw;
    throw new Error(`${policy.envName} must be a positive integer or 1%-100%, got "${env[policy.envName]}"`);
  }
  const max = Math.max(1, policy.max(machine.cpus));
  const min = Math.min(2, max);
  const byLoad = Math.floor((machine.cpus - machine.load1) / policy.coresPerWorker);
  return Math.min(max, Math.max(min, byLoad));
}
