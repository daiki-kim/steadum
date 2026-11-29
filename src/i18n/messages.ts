import en from "../../messages/en.json";
import ja from "../../messages/ja.json";
import type { Locale } from "./config";
import { mergeCatalog } from "./merge";
import { namespaces } from "./namespaces.generated";

/**
 * Each locale's catalog: messages/<locale>.json plus every
 * messages/<locale>/<namespace>.json under its namespace (catalog-files.ts).
 * A namespace that repeats a top-level key throws here, at server start-up.
 */
export const catalogs = {
  ja: mergeCatalog(ja, namespaces.ja, "ja"),
  en: mergeCatalog(en, namespaces.en, "en"),
} satisfies Record<Locale, typeof ja & typeof namespaces.ja>;

export type Messages = (typeof catalogs)["ja"];
