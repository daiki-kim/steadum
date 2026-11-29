import { notFound } from "next/navigation";
import { connection } from "next/server";

import { SaveFixture } from "./save-fixture";

/**
 * A screen inside the app shell that saves real records through the mutation
 * queue (src/client), for the E2E suite to check the save states, the unsent
 * notice across navigation and reload, and duplicate-free retries. Served only
 * with UI_FIXTURES=1 (tests/e2e/global-setup.ts); 404 otherwise.
 */
export default async function SaveFixturePage() {
  await connection();
  if (process.env.UI_FIXTURES !== "1") notFound();
  return <SaveFixture />;
}
