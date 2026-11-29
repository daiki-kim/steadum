import { notFound } from "next/navigation";
import { connection } from "next/server";

import { UiFixtures } from "./ui-fixtures";

/**
 * Every src/ui part on one page, for the E2E suite to check in a real browser
 * (dialog Escape and focus, tap-target sizes). Only served when the server is
 * started with UI_FIXTURES=1 (tests/e2e/global-setup.ts); 404 otherwise.
 */
export default async function UiFixturesPage() {
  await connection();
  if (process.env.UI_FIXTURES !== "1") notFound();
  return <UiFixtures />;
}
