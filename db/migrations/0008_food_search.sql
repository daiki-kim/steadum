CREATE TABLE "food_search_terms" (
	"food_id" uuid NOT NULL,
	"term" text NOT NULL,
	"normalized" text NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "food_search_term_pk" PRIMARY KEY("food_id","normalized"),
	CONSTRAINT "food_search_term_kind_valid" CHECK ("food_search_terms"."kind" IN ('name', 'official', 'reading', 'alias', 'official_alias', 'en')),
	CONSTRAINT "food_search_term_normalized_not_blank" CHECK (length("food_search_terms"."normalized") > 0)
);
--> statement-breakpoint
-- FOOD-12: search_key is added nullable, backfilled below, then made NOT NULL. The backfill approximates
-- normalizeSearch (src/shared/search.ts) in SQL; the seed, which runs after every migration, rewrites every
-- key that differs from normalizeSearch(name), so the approximation never outlives the next start.
ALTER TABLE "foods" ADD COLUMN "search_key" text;--> statement-breakpoint
UPDATE "foods" SET "search_key" = regexp_replace(translate(lower(normalize("name", NFKC)), 'ァアィイゥウェエォオカガキギクグケゲコゴサザシジスズセゼソゾタダチヂッツヅテデトドナニヌネノハバパヒビピフブプヘベペホボポマミムメモャヤュユョヨラリルレロヮワヰヱヲンヴヵヶヽヾ', 'ぁあぃいぅうぇえぉおかがきぎくぐけげこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもゃやゅゆょよらりるれろゎわゐゑをんゔゕゖゝゞ'), '[[:space:][:punct:]ー・]', '', 'g');--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "search_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "food_search_terms" ADD CONSTRAINT "food_search_terms_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;