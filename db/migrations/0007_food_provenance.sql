CREATE TABLE "food_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"title_ja" text NOT NULL,
	"title_en" text NOT NULL,
	"edition" text,
	"url" text,
	"retrieved_on" date,
	CONSTRAINT "food_source_slug_unique" UNIQUE("slug"),
	CONSTRAINT "food_source_kind_valid" CHECK ("food_sources"."kind" IN ('table', 'steadum'))
);
--> statement-breakpoint
ALTER TABLE "food_servings" ADD COLUMN "provenance" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
-- FOOD-10: origin is added nullable, backfilled below, then made NOT NULL.
ALTER TABLE "foods" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "official_name" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "calories_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "protein_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "fat_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "carb_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "sugar_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "fiber_src" text;--> statement-breakpoint
ALTER TABLE "foods" ADD COLUMN "salt_src" text;--> statement-breakpoint
-- FOOD-10 backfill (DESIGN-8 3.8): the catalog so far is the first seed's typical label values (B-002); own foods are the user's. A missing value keeps no source.
UPDATE "foods" SET "origin" = CASE WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "calories_src" = CASE WHEN "calories" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "protein_src" = CASE WHEN "protein_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "fat_src" = CASE WHEN "fat_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "carb_src" = CASE WHEN "carb_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "sugar_src" = CASE WHEN "sugar_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "fiber_src" = CASE WHEN "fiber_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END, "salt_src" = CASE WHEN "salt_g" IS NULL THEN NULL WHEN "owner_id" IS NULL THEN 'typical' ELSE 'user' END;--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "origin" SET NOT NULL;--> statement-breakpoint
UPDATE "food_servings" SET "provenance" = 'estimate' WHERE "owner_id" IS NULL;--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "foods_source_id_food_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."food_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_servings" ADD CONSTRAINT "food_serving_provenance_valid" CHECK ("food_servings"."provenance" IN ('estimate', 'user'));--> statement-breakpoint
ALTER TABLE "food_servings" ADD CONSTRAINT "food_serving_provenance_owner" CHECK (("food_servings"."provenance" = 'estimate') = ("food_servings"."owner_id" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_origin_valid" CHECK ("foods"."origin" IN ('table', 'recipe', 'typical', 'user'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_origin_common_only" CHECK (("foods"."origin" IN ('table', 'recipe', 'typical')) = ("foods"."owner_id" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_table_requires_source" CHECK (("foods"."origin" = 'table') = ("foods"."source_ref" IS NOT NULL AND "foods"."source_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_calories_src_valid" CHECK ("foods"."calories_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_calories_src_pairs" CHECK (("foods"."calories" IS NULL) = ("foods"."calories_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_calories_src_owner" CHECK ("foods"."calories_src" IS NULL OR ("foods"."calories_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_protein_src_valid" CHECK ("foods"."protein_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_protein_src_pairs" CHECK (("foods"."protein_g" IS NULL) = ("foods"."protein_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_protein_src_owner" CHECK ("foods"."protein_src" IS NULL OR ("foods"."protein_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fat_src_valid" CHECK ("foods"."fat_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fat_src_pairs" CHECK (("foods"."fat_g" IS NULL) = ("foods"."fat_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fat_src_owner" CHECK ("foods"."fat_src" IS NULL OR ("foods"."fat_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_carb_src_valid" CHECK ("foods"."carb_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_carb_src_pairs" CHECK (("foods"."carb_g" IS NULL) = ("foods"."carb_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_carb_src_owner" CHECK ("foods"."carb_src" IS NULL OR ("foods"."carb_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_sugar_src_valid" CHECK ("foods"."sugar_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_sugar_src_pairs" CHECK (("foods"."sugar_g" IS NULL) = ("foods"."sugar_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_sugar_src_owner" CHECK ("foods"."sugar_src" IS NULL OR ("foods"."sugar_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fiber_src_valid" CHECK ("foods"."fiber_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fiber_src_pairs" CHECK (("foods"."fiber_g" IS NULL) = ("foods"."fiber_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_fiber_src_owner" CHECK ("foods"."fiber_src" IS NULL OR ("foods"."fiber_src" = 'user') = ("foods"."owner_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_salt_src_valid" CHECK ("foods"."salt_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_salt_src_pairs" CHECK (("foods"."salt_g" IS NULL) = ("foods"."salt_src" IS NULL));--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "food_salt_src_owner" CHECK ("foods"."salt_src" IS NULL OR ("foods"."salt_src" = 'user') = ("foods"."owner_id" IS NOT NULL));