// The release identifier of the running build, read at request time.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const release = process.env.RELEASE || "local";
  return Response.json({ release }, { headers: { "Cache-Control": "no-store" } });
}
