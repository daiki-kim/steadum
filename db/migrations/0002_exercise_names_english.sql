-- UX-2: preset exercise names are English only.
-- Past records of a preset keep the English name they were recorded with
-- (name_en_snapshot is only ever set for presets); everything else is kept.
UPDATE "workout_session_exercises" SET "name_snapshot" = "name_en_snapshot"
WHERE "name_en_snapshot" IS NOT NULL AND length(btrim("name_en_snapshot")) > 0;--> statement-breakpoint
UPDATE "exercises" SET "name" = "name_en"
WHERE "owner_id" IS NULL AND "name_en" IS NOT NULL AND length(btrim("name_en")) > 0;--> statement-breakpoint
ALTER TABLE "exercises" DROP CONSTRAINT "exercise_common_requires_name_en";--> statement-breakpoint
ALTER TABLE "exercises" DROP COLUMN "name_en";--> statement-breakpoint
ALTER TABLE "workout_session_exercises" DROP COLUMN "name_en_snapshot";