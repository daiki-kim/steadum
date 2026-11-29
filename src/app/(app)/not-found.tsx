import { NotFoundContent } from "../not-found";

/**
 * `notFound()` from a page of the five areas (an impossible date such as
 * `/workouts/2026-02-30`): the same screen as the root one, kept inside the
 * app frame so the navigation stays one tap away (QA-2).
 */
export default function AppNotFound() {
  return <NotFoundContent />;
}
