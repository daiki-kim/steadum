import { safeError } from "../../src/server/http/safe-error";

import { bootstrap, startupProblems } from "./bootstrap";

// Entry point bundled to bootstrap.mjs by build-bootstrap.mjs. Production
// configuration comes from the environment only (no .env files). A bad
// setting stops the container here, before the database is touched
// (startupProblems: SESSION_SECRET from SEC-6, both database URLs from SEC-3).
//   BOOTSTRAP_DATABASE_URL  superuser URL for create / migrate / seed and for
//                           managing the app role (production compose.yaml)
//   DATABASE_URL            the app's URL; with BOOTSTRAP_DATABASE_URL set,
//                           its role becomes the DML-only app role (SEC-3).
//                           Without it, DATABASE_URL is used for everything
//                           and no app role is managed.
const problems = startupProblems(process.env);
if (problems.length > 0) {
  for (const problem of problems) console.error(`bootstrap: ${problem}`);
  process.exit(1);
}
const appUrl = process.env.DATABASE_URL!;
const adminUrl = process.env.BOOTSTRAP_DATABASE_URL;

(adminUrl ? bootstrap(adminUrl, appUrl) : bootstrap(appUrl)).then(
  () => {
    console.log("bootstrap: database ready");
  },
  (error: unknown) => {
    // A failed migration or seed statement is a DrizzleQueryError whose
    // message carries the bound values; safeError() keeps the SQL and SQLSTATE.
    console.error("bootstrap: failed", safeError(error));
    process.exit(1);
  },
);
