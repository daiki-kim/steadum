import { notFound, versionConflict } from "./errors";

/**
 * Optimistic locking for resources with a `version` column.
 *
 * `update` must be a single `UPDATE ... SET ..., version = version + 1
 * WHERE <owned by user> AND version = <expected> RETURNING *` and return the
 * row, or `undefined` when nothing matched. `load` reads the row owned by the
 * user. When the update matched nothing, `load` tells "not yours / unknown"
 * (404) from "stale version" (409 `version_conflict` with `represent(latest)`).
 */
export async function updateVersioned<Row>(steps: {
  update: () => Promise<Row | undefined>;
  load: () => Promise<Row | undefined>;
  represent: (row: Row) => unknown;
}): Promise<Row> {
  const updated = await steps.update();
  if (updated !== undefined) return updated;
  const latest = await steps.load();
  if (latest === undefined) throw notFound();
  throw versionConflict(steps.represent(latest));
}
