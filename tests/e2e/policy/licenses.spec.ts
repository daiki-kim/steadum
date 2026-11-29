import { readFileSync } from "node:fs";

import { expect, test } from "../fixtures";

/**
 * STYLE-2: the app ships Inter (SIL OFL 1.1), whose license asks that the
 * copyright notice and the license travel with the font. The production
 * server serves the license text next to the font, without sign-in, and it is
 * exactly the text of the installed version; THIRD_PARTY_NOTICES.md names it.
 */
const root = new URL("../../../", import.meta.url);
const installed = readFileSync(new URL("node_modules/inter-ui/LICENSE.txt", root), "utf8");
const version = (JSON.parse(readFileSync(new URL("node_modules/inter-ui/package.json", root), "utf8")) as { version: string }).version;

test("the production server serves Inter's OFL license text, as installed, without sign-in", async ({ request }) => {
  const response = await request.get("/licenses/inter-OFL.txt");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  const text = await response.text();
  expect(text).toBe(installed);
  expect(text).toContain("Copyright (c) 2016");
  expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1");
});

test("THIRD_PARTY_NOTICES.md names the font, its installed version, its copyright and the served license", () => {
  const notices = readFileSync(new URL("THIRD_PARTY_NOTICES.md", root), "utf8");
  expect(notices).toContain("Inter");
  expect(notices).toContain(`inter-ui@${version}`);
  expect(notices).toContain(installed.split("\n")[0]!.trim());
  expect(notices).toContain("public/licenses/inter-OFL.txt");
  expect(notices).toContain("/licenses/inter-OFL.txt");
});
