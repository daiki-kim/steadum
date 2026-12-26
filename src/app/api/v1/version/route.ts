// The release identifier of the running build, read at request time: the
// commit (RELEASE) and, for an image built by the release workflow, its
// release tag (RELEASE_TAG, REL-3). The deploy scripts match this exact body.
export const dynamic = "force-dynamic";

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function GET(): Response {
  const release = process.env.RELEASE || "local";
  const raw = process.env.RELEASE_TAG ?? "";
  const tag = RELEASE_TAG.test(raw) ? raw : null;
  return Response.json({ release, tag }, { headers: { "Cache-Control": "no-store" } });
}
