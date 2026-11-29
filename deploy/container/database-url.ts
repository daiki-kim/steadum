const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** The database named by `url`, validated as a plain lower-case identifier. */
export function databaseNameFromUrl(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!IDENTIFIER.test(name)) {
    throw new Error("DATABASE_URL must name a database name made of [a-z0-9_]");
  }
  return name;
}

/** Same server and credentials as `url`, but the `postgres` maintenance database. */
export function maintenanceUrl(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = "/postgres";
  return parsed.toString();
}
