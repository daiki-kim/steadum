/**
 * Writes the browser and home-screen icons of src/app from ./marks.ts (the one
 * source of the mark). Run after changing the mark, look at every image, and
 * commit them:
 *
 *   npx tsx src/ui/logo/generate-icons.ts
 *
 * The PNGs are drawn by Playwright's Chromium (already a dev dependency), so
 * no image library is added; the ICO is two of those PNGs in an ICO header.
 * Not part of the build: the generated files are committed.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "@playwright/test";

import { appleIconSvg, faviconSvg, tileIconSvg } from "./marks";

const APP = join(process.cwd(), "src", "app");

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    /** `svg` rasterized at `size`×`size` pixels, transparent where it draws nothing. */
    const png = async (svg: string, size: number): Promise<Buffer> => {
      await page.setViewportSize({ width: size, height: size });
      const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
      await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${src}" width="${size}" height="${size}">`);
      await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    };

    writeFileSync(join(APP, "icon.svg"), faviconSvg());
    writeFileSync(join(APP, "icon.png"), await png(tileIconSvg(32), 32));
    writeFileSync(join(APP, "apple-icon.png"), await png(appleIconSvg(), 180));
    writeFileSync(join(APP, "favicon.ico"), ico([await png(tileIconSvg(16), 16), await png(tileIconSvg(32), 32)], [16, 32]));
  } finally {
    await browser.close();
  }
}

/** An ICO file holding PNG images (supported by every browser that reads ICO icons). */
function ico(images: Buffer[], sizes: number[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(sizes[i]!, at);
    header.writeUInt8(sizes[i]!, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(image.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

await main();
