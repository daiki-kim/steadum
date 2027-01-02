import { expect, test } from "../../fixtures";
import { ownerToday } from "../../meals/support";
import { activeSession, addRice, COPY, completeSession, entryRows, mark, sessionRow, signedIn } from "../first-record";

/**
 * MOTION-3 in the development build, where React StrictMode renders and runs effects twice: the session mark the
 * completion hands over is still shown on the day it opens (taken once, not lost to the second effect run), and a
 * first meal's mark shows under its row.
 */

test.use({ timezoneId: "Asia/Tokyo" });

test("the first-record marks survive StrictMode's double render and effects", async ({ page }) => {
  const me = await signedIn(page, "ja");
  await completeSession(page, "ja", await activeSession(me.userId, "M3 strict"));
  await expect(mark(sessionRow(page, "M3 strict"))).toHaveText(COPY.ja.session);

  await page.goto(`/meals/${await ownerToday(page)}`);
  await addRice(page, "ja");
  await expect(mark(entryRows(page, "ja").first())).toHaveText(COPY.ja.meal);
});
