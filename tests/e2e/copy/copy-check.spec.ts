import { expect, test } from "../fixtures";
import { multiSentenceLines } from "../support/copy";

/**
 * The screen words check itself (tests/e2e/support/copy.ts): it must find two
 * sentences that the markup splits across elements, as they read on screen,
 * and must not join separate blocks or count text for screen readers only.
 * A real browser lays the blocks out, so this runs in Playwright.
 */
test("finds two sentences across inline elements, and keeps blocks and screen-reader text apart", async ({ page }) => {
  await page.setContent(`
    <style>.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
      .button { display: inline-flex; }</style>
    <main>
      <p id="link">記録済みです。<a href="#">体組成を記録する</a></p>
      <p id="button">記録済みです。<a class="button" href="#">記録する</a></p>
      <p id="spans"><span>保存しました。</span><span>再試行してください。</span></p>
      <p id="en">Saved. <a href="#">Open it</a></p>
      <p>1 文だけです。</p>
      <ul><li><p>一行目です。</p><p>二行目です。</p></li></ul>
      <div><p>見出しの下の文です。</p><a class="button" href="#">開く</a></div>
      <p>表示する文です。<span class="sr-only">読み上げだけの文です。</span></p>
      <p hidden>隠れた文です。隠れた文です。</p>
    </main>
  `);
  expect(await multiSentenceLines(page.locator("main"))).toEqual([
    "記録済みです。 体組成を記録する",
    "記録済みです。 記録する",
    "保存しました。 再試行してください。",
    "Saved. Open it",
  ]);
});
