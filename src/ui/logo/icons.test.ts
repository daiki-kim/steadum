import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { appleIconSvg, faviconSvg, tileIconSvg } from "./marks";

const APP = join(process.cwd(), "src", "app");

/** Width and height of a PNG (the IHDR chunk). */
function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe("browser and home-screen icons (App Router file conventions)", () => {
  it("icon.svg is the 32px drawing from the one source, with the light-background pair under prefers-color-scheme: light", () => {
    const svg = readFileSync(join(APP, "icon.svg"), "utf8");
    expect(svg).toBe(faviconSvg());
    expect(svg).toContain('d="M18 32C22 32 22 13 25.5 13C29 13 29 32 33 32"');
    expect(svg).toMatch(/@media \(prefers-color-scheme: light\)\s*\{\s*\.line\s*\{\s*stroke:\s*#15181b;?\s*\}\s*\.peak\s*\{\s*stroke:\s*#3f8f69;?\s*\}\s*\}/);
  });

  it("the sources of the PNG and ICO icons are the committed drawings of the one source", () => {
    // generate-icons.ts renders these SVGs; the PNGs below are its output.
    expect(tileIconSvg(32)).toContain('stroke-width="5.5"');
    expect(tileIconSvg(16)).toContain('stroke-width="7"');
    expect(appleIconSvg()).toContain('stroke-width="4"');
    expect(appleIconSvg()).toContain('fill="#171a1d"');
  });

  it("icon.png is 32×32 and apple-icon.png is 180×180", () => {
    expect(pngSize(readFileSync(join(APP, "icon.png")))).toEqual([32, 32]);
    expect(pngSize(readFileSync(join(APP, "apple-icon.png")))).toEqual([180, 180]);
  });

  it("favicon.ico carries a 16×16 and a 32×32 PNG", () => {
    const ico = readFileSync(join(APP, "favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    const entries = [0, 1].map((i) => {
      const at = 6 + i * 16;
      const size = ico.readUInt32LE(at + 8);
      const offset = ico.readUInt32LE(at + 12);
      return { w: ico[at]!, h: ico[at + 1]!, png: pngSize(ico.subarray(offset, offset + size)) };
    });
    expect(entries).toEqual([
      { w: 16, h: 16, png: [16, 16] },
      { w: 32, h: 32, png: [32, 32] },
    ]);
  });

  it("no web manifest beside them (spec 3.1-4)", () => {
    for (const name of ["manifest.json", "manifest.webmanifest", "manifest.ts"]) expect(existsSync(join(APP, name)), name).toBe(false);
  });
});
