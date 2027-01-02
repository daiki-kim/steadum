-- FOOD-13: each common term's spelled form (spellSearch, long-vowel marks kept) for ranking. The seed, which runs
-- after every migration, writes it for every term; '' only until then.
ALTER TABLE "food_search_terms" ADD COLUMN "spelled" text DEFAULT '' NOT NULL;