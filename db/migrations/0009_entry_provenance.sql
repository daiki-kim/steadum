ALTER TABLE "food_entries" ADD COLUMN "calories_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "protein_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "fat_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "carb_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "sugar_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "fiber_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "salt_src" text;--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_calories_src_valid" CHECK ("food_entries"."calories_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_calories_src_has_value" CHECK ("food_entries"."calories_src" IS NULL OR "food_entries"."calories" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_protein_src_valid" CHECK ("food_entries"."protein_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_protein_src_has_value" CHECK ("food_entries"."protein_src" IS NULL OR "food_entries"."protein_g" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_fat_src_valid" CHECK ("food_entries"."fat_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_fat_src_has_value" CHECK ("food_entries"."fat_src" IS NULL OR "food_entries"."fat_g" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_carb_src_valid" CHECK ("food_entries"."carb_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_carb_src_has_value" CHECK ("food_entries"."carb_src" IS NULL OR "food_entries"."carb_g" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_sugar_src_valid" CHECK ("food_entries"."sugar_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_sugar_src_has_value" CHECK ("food_entries"."sugar_src" IS NULL OR "food_entries"."sugar_g" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_fiber_src_valid" CHECK ("food_entries"."fiber_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_fiber_src_has_value" CHECK ("food_entries"."fiber_src" IS NULL OR "food_entries"."fiber_g" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_salt_src_valid" CHECK ("food_entries"."salt_src" IN ('table', 'derived', 'recipe', 'user', 'typical'));--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entry_salt_src_has_value" CHECK ("food_entries"."salt_src" IS NULL OR "food_entries"."salt_g" IS NOT NULL);