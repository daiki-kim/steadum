import { describe, expect, it } from "vitest";

import { databaseNameFromUrl, maintenanceUrl } from "../../deploy/container/bootstrap";

describe("container bootstrap URL handling", () => {
  it("reads the target database name from DATABASE_URL", () => {
    expect(databaseNameFromUrl("postgres://u:p@db:5432/steadum_v2?sslmode=disable")).toBe("steadum_v2");
  });

  it("rejects a URL without a database name", () => {
    expect(() => databaseNameFromUrl("postgres://u:p@db:5432/")).toThrow(/database name/);
  });

  it("rejects database names that are not plain identifiers", () => {
    expect(() => databaseNameFromUrl('postgres://u:p@db:5432/a%22b')).toThrow(/database name/);
  });

  it("points the maintenance connection at the postgres database on the same server", () => {
    const url = new URL(maintenanceUrl("postgres://u:p@db:5432/steadum_v2?sslmode=disable"));
    expect(url.pathname).toBe("/postgres");
    expect(url.host).toBe("db:5432");
    expect(url.username).toBe("u");
    expect(url.password).toBe("p");
    expect(url.searchParams.get("sslmode")).toBe("disable");
  });
});
