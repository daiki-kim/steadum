import type { Page } from "@playwright/test";

export const GIS = "https://accounts.google.com/gsi/client";

/**
 * Replaces Google's script with a fake that builds what the real one builds after
 * its button frame has reported its size (see account-deletion-google-button.spec.ts):
 * a frame 20px wider than the pill and 44px high, with -2px / -10px margins.
 */
export async function fakeGoogleFrame(page: Page) {
  await page.route(GIS, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { id: {
        initialize(options) { window.__gisCallback = options.callback; },
        renderButton(host, options) {
          const wrapper = document.createElement("div");
          wrapper.style.position = "relative";
          const frame = document.createElement("div");
          frame.setAttribute("data-testid", "gis-frame");
          Object.assign(frame.style, { display: "block", position: "relative", top: "0", left: "0", width: options.width + 20 + "px", height: "44px", margin: "-2px -10px", padding: "2px 10px" });
          const pill = document.createElement("button");
          pill.type = "button";
          pill.textContent = "Fake Google";
          pill.onclick = () => window.__gisCallback({ credential: "header.payload.signature" });
          Object.assign(pill.style, { display: "block", width: options.width + "px", height: "40px", margin: "0", padding: "0", border: "0", borderRadius: "20px", boxSizing: "border-box" });
          frame.append(pill);
          wrapper.append(frame);
          host.append(wrapper);
        },
      } } };`,
    }),
  );
}
