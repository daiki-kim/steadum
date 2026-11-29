"use client";

import { useRefusedChanges } from "@/client/use-save-field";
import { PageError } from "@/ui/save";

/**
 * Body composition changes the server refused for a reason no field can show (404 when
 * the record was deleted meanwhile, 403, …), as page errors at the top of the
 * screen (spec 13), each with a discard button. Every screen that uses
 * `BodyRecordForm` or `BodyRecordList` renders this once.
 */
export function BodyRefusedChanges() {
  const refused = useRefusedChanges("body-");
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}
