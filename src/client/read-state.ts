/** The parts of a TanStack Query result that tell whether a read can show anything. */
export type ReadState = { data: unknown; isError: boolean; fetchStatus: "fetching" | "paused" | "idle" };

/**
 * A read with nothing to show that will not get it by waiting: it failed, or
 * it has never loaded and TanStack Query paused it because the browser is
 * offline (it would stay "Loading" until the connection returns, QA-4). The
 * screen shows `Unavailable` with a retry instead; a paused read resumes on
 * its own once online.
 */
export function readUnavailable(query: ReadState): boolean {
  return query.data === undefined && (query.isError || query.fetchStatus === "paused");
}
