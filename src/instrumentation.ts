/**
 * Runs once when the server starts (Next.js instrumentation). Only the Node.js
 * server checks its settings; the edge runtime would repeat the warning.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { warnInvalidPolicyConfig } = await import("./server/config/policy");
  warnInvalidPolicyConfig();
}
