-- FOOD-19: where inside each drafted name a substring match may start (searchParts: parts, inner_words), so a
-- query matches words, not letters straddling two of them. The seed, which runs after every migration, writes
-- them for every term; '' only until then (and always for the table's names and readings).
ALTER TABLE "food_search_terms" ADD COLUMN "parts" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "food_search_terms" ADD COLUMN "inner_words" text DEFAULT '' NOT NULL;