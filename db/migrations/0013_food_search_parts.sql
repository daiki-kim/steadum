-- FOOD-19: where inside each common term a substring match may start (searchParts), so a query matches words,
-- not letters straddling two of them. The seed, which runs after every migration, writes it for every term;
-- '{}' only until then.
ALTER TABLE "food_search_terms" ADD COLUMN "parts" text[] DEFAULT '{}'::text[] NOT NULL;