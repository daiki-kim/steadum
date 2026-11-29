import { describe, expect, it } from "vitest";

import { contentDisposition, exportFileName } from "@/server/export/service";

describe("export download name", () => {
  it("is steadum-export-<local date>.json", () => {
    expect(exportFileName("2026-11-28")).toBe("steadum-export-2026-11-28.json");
  });

  it("is an RFC 6266 attachment with a quoted ASCII fallback and filename*=UTF-8''", () => {
    expect(contentDisposition("steadum-export-2026-11-28.json")).toBe(
      `attachment; filename="steadum-export-2026-11-28.json"; filename*=UTF-8''steadum-export-2026-11-28.json`,
    );
  });

  it("stays ASCII for any name: non-ASCII is percent-encoded and replaced in the fallback", () => {
    const header = contentDisposition(`記録 "a"'(1).json`);
    expect(header).toMatch(/^[\x20-\x7e]+$/);
    expect(header).toBe(
      `attachment; filename="__ _a_'(1).json"; filename*=UTF-8''%E8%A8%98%E9%8C%B2%20%22a%22%27%281%29.json`,
    );
    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
  });
});
