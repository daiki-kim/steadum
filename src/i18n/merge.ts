/**
 * Pure helpers for message catalogs, shared by the bundled runtime
 * (messages.ts) and the file reader (catalog-files.ts, Node only).
 */

export type Catalog = Record<string, unknown>;

export function isCatalog(value: unknown): value is Catalog {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Dotted paths of every leaf (`app.title`). */
export function keysOf(value: unknown, prefix = ""): string[] {
  if (!isCatalog(value)) return [prefix];
  return Object.entries(value).flatMap(([key, child]) => keysOf(child, prefix ? `${prefix}.${key}` : key));
}

/** Adds the namespace catalogs to the base one; a top-level key present in both throws. */
export function mergeCatalog<Base extends object, Namespaces extends object>(base: Base, namespaces: Namespaces, label: string): Base & Namespaces {
  for (const key of Object.keys(namespaces)) {
    if (Object.hasOwn(base, key)) {
      throw new Error(`messages: "${key}" is defined in both messages/${label}.json and messages/${label}/${key}.json`);
    }
  }
  return { ...base, ...namespaces };
}
