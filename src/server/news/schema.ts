import { z } from "zod";

import { NEWS_BODY_MAX, NEWS_TITLE_MAX } from "@/server/db/tables/news";
import { idParam, versionField } from "@/server/http";

/** `/admin/news/[id]`: a malformed id is the same 404 as an unknown one. */
export const idParams = z.object({ id: idParam });

const NUL = String.fromCharCode(0);

/** Trimmed text of 1 to `max` characters, counted in code points like the CHECKs' char_length. */
function text(max: number) {
  return z
    .string()
    .trim()
    .refine((value) => !value.includes(NUL), { error: "Must not contain a NUL character." })
    .refine((value) => {
      const length = [...value].length;
      return length >= 1 && length <= max;
    }, { error: `Must be 1 to ${max} characters.` });
}

/** An optional English text: `null`, `""` or only spaces mean none. */
function optionalText(max: number) {
  return z
    .string()
    .nullable()
    .transform((value) => (value === null || value.trim() === "" ? null : value))
    .pipe(z.union([z.null(), text(max)]));
}

const isoInstant = z.iso.datetime({ offset: true, error: "Must be an ISO 8601 date-time with an offset." });

/**
 * The publish choice: `null` is a draft, `"now"` publishes at the server's
 * time (an item already published keeps its time), an ISO time publishes then (a future one is scheduled). A time
 * earlier than now is refused by the service when it is a change.
 */
const publishedAt = z.union([z.null(), z.literal("now"), isoInstant], {
  error: 'Must be null (draft), "now" or an ISO 8601 date-time with an offset.',
});

export type PublishChoice = z.infer<typeof publishedAt>;

const titleJa = text(NEWS_TITLE_MAX);
const bodyJa = text(NEWS_BODY_MAX);
const titleEn = optionalText(NEWS_TITLE_MAX);
const bodyEn = optionalText(NEWS_BODY_MAX);

/** English text is both or neither; the error goes on the empty one. */
export function englishPairErrors(values: { titleEn: string | null; bodyEn: string | null }): Record<string, string> {
  const message = "The English title and body are both given or both left empty.";
  if (values.titleEn !== null && values.bodyEn === null) return { bodyEn: message };
  if (values.titleEn === null && values.bodyEn !== null) return { titleEn: message };
  return {};
}

/** `POST /api/v1/admin/news`. Strict: unknown keys (a pin flag, say) are 422. */
export const createNewsSchema = z
  .strictObject({
    titleJa,
    bodyJa,
    titleEn: titleEn.optional().transform((value) => value ?? null),
    bodyEn: bodyEn.optional().transform((value) => value ?? null),
    publishedAt,
  })
  .superRefine((values, ctx) => {
    for (const [field, message] of Object.entries(englishPairErrors(values))) ctx.addIssue({ code: "custom", path: [field], message });
  });

export type CreateNewsValues = z.infer<typeof createNewsSchema>;

/**
 * `PATCH /api/v1/admin/news/[id]`: omitted keys keep their value; `null`
 * clears an English field (the pair is checked against the stored row).
 */
export const updateNewsSchema = z.strictObject({
  version: versionField,
  titleJa: titleJa.optional(),
  bodyJa: bodyJa.optional(),
  titleEn: titleEn.optional(),
  bodyEn: bodyEn.optional(),
  publishedAt: publishedAt.optional(),
});

export type UpdateNewsValues = z.infer<typeof updateNewsSchema>;

/** `DELETE /api/v1/admin/news/[id]`: the version the admin confirmed deleting, in the JSON body. */
export const deleteNewsSchema = z.strictObject({ version: versionField });

/** `PUT /api/v1/news/seen`: the newest publish time the page showed. */
export const seenSchema = z.strictObject({ through: isoInstant });
