import { pingDatabase } from "@/server/db/client";

// Readiness: the database answers. 503 otherwise, without leaking driver errors.
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const ok = await pingDatabase();
  return Response.json(
    { status: ok ? "ready" : "not_ready" },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
