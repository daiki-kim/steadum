CREATE TABLE "auth_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reauthenticated_at" timestamp with time zone,
	CONSTRAINT "auth_session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "body_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"target_weight_kg" numeric(7, 3) NOT NULL,
	"target_body_fat_percent" numeric(4, 1),
	"deadline" date,
	"status" text NOT NULL,
	"start_weight_kg" numeric(7, 3),
	"start_body_fat_percent" numeric(4, 1),
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_goal_status_valid" CHECK ("body_goals"."status" IN ('active', 'achieved', 'cancelled')),
	CONSTRAINT "body_goal_ended_iff_closed" CHECK (("body_goals"."status" = 'active') = ("body_goals"."ended_at" IS NULL)),
	CONSTRAINT "body_goal_target_weight_positive" CHECK ("body_goals"."target_weight_kg" > 0),
	CONSTRAINT "body_goal_target_body_fat_range" CHECK ("body_goals"."target_body_fat_percent" >= 0 AND "body_goals"."target_body_fat_percent" <= 100),
	CONSTRAINT "body_goal_start_weight_positive" CHECK ("body_goals"."start_weight_kg" > 0),
	CONSTRAINT "body_goal_start_body_fat_range" CHECK ("body_goals"."start_body_fat_percent" >= 0 AND "body_goals"."start_body_fat_percent" <= 100)
);
--> statement-breakpoint
CREATE TABLE "body_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"weight_kg" numeric(7, 3) NOT NULL,
	"body_fat_percent" numeric(4, 1),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "body_record_one_per_owner_date" UNIQUE("owner_id","local_date"),
	CONSTRAINT "body_record_weight_positive" CHECK ("body_records"."weight_kg" > 0),
	CONSTRAINT "body_record_body_fat_range" CHECK ("body_records"."body_fat_percent" >= 0 AND "body_records"."body_fat_percent" <= 100)
);
--> statement-breakpoint
CREATE TABLE "custom_menu_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"menu_id" uuid NOT NULL,
	"food_id" uuid NOT NULL,
	"quantity" numeric(10, 3) NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "custom_menu_item_position_unique" UNIQUE("menu_id","position"),
	CONSTRAINT "custom_menu_item_quantity_positive" CHECK ("custom_menu_items"."quantity" > 0),
	CONSTRAINT "custom_menu_item_position_non_negative" CHECK ("custom_menu_items"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "custom_menus" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_menu_id_owner_unique" UNIQUE("id","owner_id"),
	CONSTRAINT "custom_menu_name_not_blank" CHECK (length(btrim("custom_menus"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid,
	"catalog_slug" text,
	"name" text NOT NULL,
	"name_en" text,
	"category" text NOT NULL,
	"muscle_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"equipment" text NOT NULL,
	"record_mode" text NOT NULL,
	"side_multiplier" smallint DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercise_category_valid" CHECK ("exercises"."category" IN ('chest', 'back', 'legs', 'shoulders', 'arms', 'core', 'other')),
	CONSTRAINT "exercise_equipment_valid" CHECK ("exercises"."equipment" IN ('barbell', 'dumbbell', 'smith-machine', 'machine', 'cable', 'kettlebell', 'bodyweight', 'other')),
	CONSTRAINT "exercise_record_mode_valid" CHECK ("exercises"."record_mode" IN ('weighted', 'bodyweight')),
	CONSTRAINT "exercise_side_multiplier_valid" CHECK ("exercises"."side_multiplier" IN (1, 2)),
	CONSTRAINT "exercise_name_not_blank" CHECK (length(btrim("exercises"."name")) > 0),
	CONSTRAINT "exercise_catalog_slug_only_common" CHECK (("exercises"."owner_id" IS NULL) = ("exercises"."catalog_slug" IS NOT NULL)),
	CONSTRAINT "exercise_common_requires_name_en" CHECK ("exercises"."owner_id" IS NOT NULL OR "exercises"."name_en" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "food_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"meal" text NOT NULL,
	"food_id" uuid,
	"name_snapshot" text NOT NULL,
	"name_en_snapshot" text,
	"unit_snapshot" text NOT NULL,
	"quantity" numeric(10, 3) NOT NULL,
	"calories" numeric(9, 2),
	"protein_g" numeric(9, 3),
	"fat_g" numeric(9, 3),
	"carb_g" numeric(9, 3),
	"sugar_g" numeric(9, 3),
	"fiber_g" numeric(9, 3),
	"salt_g" numeric(9, 3),
	"basis_calories" numeric(9, 2),
	"basis_protein_g" numeric(9, 3),
	"basis_fat_g" numeric(9, 3),
	"basis_carb_g" numeric(9, 3),
	"basis_sugar_g" numeric(9, 3),
	"basis_fiber_g" numeric(9, 3),
	"basis_salt_g" numeric(9, 3),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "food_entry_meal_valid" CHECK ("food_entries"."meal" IN ('breakfast', 'lunch', 'dinner', 'snack')),
	CONSTRAINT "food_entry_unit_valid" CHECK ("food_entries"."unit_snapshot" IN ('g', 'ml')),
	CONSTRAINT "food_entry_quantity_positive" CHECK ("food_entries"."quantity" > 0),
	CONSTRAINT "food_entry_calories_non_negative" CHECK ("food_entries"."calories" >= 0),
	CONSTRAINT "food_entry_protein_non_negative" CHECK ("food_entries"."protein_g" >= 0),
	CONSTRAINT "food_entry_fat_non_negative" CHECK ("food_entries"."fat_g" >= 0),
	CONSTRAINT "food_entry_carb_non_negative" CHECK ("food_entries"."carb_g" >= 0),
	CONSTRAINT "food_entry_sugar_non_negative" CHECK ("food_entries"."sugar_g" >= 0),
	CONSTRAINT "food_entry_fiber_non_negative" CHECK ("food_entries"."fiber_g" >= 0),
	CONSTRAINT "food_entry_salt_non_negative" CHECK ("food_entries"."salt_g" >= 0)
);
--> statement-breakpoint
CREATE TABLE "food_servings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid,
	"food_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"label_en" text,
	"quantity" numeric(10, 3) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "food_serving_position_unique" UNIQUE("food_id","position"),
	CONSTRAINT "food_serving_kind_valid" CHECK ("food_servings"."kind" IN ('package', 'serving')),
	CONSTRAINT "food_serving_common_requires_label_en" CHECK ("food_servings"."owner_id" IS NOT NULL OR "food_servings"."label_en" IS NOT NULL),
	CONSTRAINT "food_serving_quantity_positive" CHECK ("food_servings"."quantity" > 0),
	CONSTRAINT "food_serving_position_non_negative" CHECK ("food_servings"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "foods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid,
	"catalog_slug" text,
	"name" text NOT NULL,
	"name_en" text,
	"kind" text,
	"base_unit" text NOT NULL,
	"calories" numeric(9, 2),
	"protein_g" numeric(9, 3),
	"fat_g" numeric(9, 3),
	"carb_g" numeric(9, 3),
	"sugar_g" numeric(9, 3),
	"fiber_g" numeric(9, 3),
	"salt_g" numeric(9, 3),
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "food_id_owner_unique" UNIQUE("id","owner_id"),
	CONSTRAINT "food_base_unit_valid" CHECK ("foods"."base_unit" IN ('g', 'ml')),
	CONSTRAINT "food_kind_valid" CHECK ("foods"."kind" IN ('ingredient', 'product')),
	CONSTRAINT "food_name_not_blank" CHECK (length(btrim("foods"."name")) > 0),
	CONSTRAINT "food_catalog_slug_only_common" CHECK (("foods"."owner_id" IS NULL) = ("foods"."catalog_slug" IS NOT NULL)),
	CONSTRAINT "food_kind_only_common" CHECK (("foods"."owner_id" IS NULL) = ("foods"."kind" IS NOT NULL)),
	CONSTRAINT "food_common_requires_name_en" CHECK ("foods"."owner_id" IS NOT NULL OR "foods"."name_en" IS NOT NULL),
	CONSTRAINT "food_owned_requires_core_nutrients" CHECK ("foods"."owner_id" IS NULL OR ("foods"."calories" IS NOT NULL AND "foods"."protein_g" IS NOT NULL AND "foods"."fat_g" IS NOT NULL AND "foods"."carb_g" IS NOT NULL)),
	CONSTRAINT "food_calories_non_negative" CHECK ("foods"."calories" >= 0),
	CONSTRAINT "food_protein_non_negative" CHECK ("foods"."protein_g" >= 0),
	CONSTRAINT "food_fat_non_negative" CHECK ("foods"."fat_g" >= 0),
	CONSTRAINT "food_carb_non_negative" CHECK ("foods"."carb_g" >= 0),
	CONSTRAINT "food_sugar_non_negative" CHECK ("foods"."sugar_g" >= 0),
	CONSTRAINT "food_fiber_non_negative" CHECK ("foods"."fiber_g" >= 0),
	CONSTRAINT "food_salt_non_negative" CHECK ("foods"."salt_g" >= 0)
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"owner_id" uuid NOT NULL,
	"route_key" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_records_pkey" PRIMARY KEY("owner_id","route_key","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "nutrition_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"calories" numeric(9, 2) NOT NULL,
	"protein_g" numeric(9, 3) NOT NULL,
	"fat_g" numeric(9, 3) NOT NULL,
	"carb_g" numeric(9, 3) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nutrition_target_one_per_owner_date" UNIQUE("owner_id","effective_from"),
	CONSTRAINT "nutrition_target_calories_positive" CHECK ("nutrition_targets"."calories" > 0),
	CONSTRAINT "nutrition_target_protein_non_negative" CHECK ("nutrition_targets"."protein_g" >= 0),
	CONSTRAINT "nutrition_target_fat_non_negative" CHECK ("nutrition_targets"."fat_g" >= 0),
	CONSTRAINT "nutrition_target_carb_non_negative" CHECK ("nutrition_targets"."carb_g" >= 0)
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text DEFAULT '' NOT NULL,
	"locale" text DEFAULT 'ja' NOT NULL,
	"timezone" text DEFAULT 'Asia/Tokyo' NOT NULL,
	"height_cm" numeric(5, 1),
	"birth_date" date,
	"bmr_sex" text,
	"activity_factor" numeric(3, 2),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_locale_valid" CHECK ("profiles"."locale" IN ('ja', 'en')),
	CONSTRAINT "profile_bmr_sex_valid" CHECK ("profiles"."bmr_sex" IN ('male', 'female')),
	CONSTRAINT "profile_activity_factor_range" CHECK ("profiles"."activity_factor" BETWEEN 1.2 AND 1.9),
	CONSTRAINT "profile_height_positive" CHECK ("profiles"."height_cm" > 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"google_sub" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_google_sub_unique" UNIQUE("google_sub")
);
--> statement-breakpoint
CREATE TABLE "workout_session_exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"exercise_id" uuid,
	"position" integer NOT NULL,
	"name_snapshot" text NOT NULL,
	"name_en_snapshot" text,
	"record_mode_snapshot" text NOT NULL,
	"side_multiplier_snapshot" smallint NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_session_exercise_position_unique" UNIQUE("session_id","position"),
	CONSTRAINT "workout_session_exercise_id_owner_unique" UNIQUE("id","owner_id"),
	CONSTRAINT "workout_session_exercise_record_mode_valid" CHECK ("workout_session_exercises"."record_mode_snapshot" IN ('weighted', 'bodyweight')),
	CONSTRAINT "workout_session_exercise_side_multiplier_valid" CHECK ("workout_session_exercises"."side_multiplier_snapshot" IN (1, 2)),
	CONSTRAINT "workout_session_exercise_position_non_negative" CHECK ("workout_session_exercises"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workout_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"template_id" uuid,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_session_id_owner_unique" UNIQUE("id","owner_id"),
	CONSTRAINT "workout_session_status_valid" CHECK ("workout_sessions"."status" IN ('active', 'completed')),
	CONSTRAINT "workout_session_ended_iff_completed" CHECK (("workout_sessions"."status" = 'completed') = ("workout_sessions"."ended_at" IS NOT NULL)),
	CONSTRAINT "workout_session_end_after_start" CHECK ("workout_sessions"."ended_at" IS NULL OR "workout_sessions"."ended_at" >= "workout_sessions"."started_at")
);
--> statement-breakpoint
CREATE TABLE "workout_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"session_exercise_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text DEFAULT 'working' NOT NULL,
	"weight_kg" numeric(7, 3),
	"reps" integer,
	"added_weight_kg" numeric(7, 3),
	"assistance_weight_kg" numeric(7, 3),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_set_position_unique" UNIQUE("session_exercise_id","position"),
	CONSTRAINT "workout_set_kind_valid" CHECK ("workout_sets"."kind" IN ('warmup', 'working')),
	CONSTRAINT "workout_set_position_non_negative" CHECK ("workout_sets"."position" >= 0),
	CONSTRAINT "workout_set_weight_non_negative" CHECK ("workout_sets"."weight_kg" >= 0),
	CONSTRAINT "workout_set_reps_non_negative" CHECK ("workout_sets"."reps" >= 0),
	CONSTRAINT "workout_set_added_weight_positive" CHECK ("workout_sets"."added_weight_kg" > 0),
	CONSTRAINT "workout_set_assistance_weight_positive" CHECK ("workout_sets"."assistance_weight_kg" > 0),
	CONSTRAINT "workout_set_added_xor_assistance" CHECK ("workout_sets"."added_weight_kg" IS NULL OR "workout_sets"."assistance_weight_kg" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "workout_template_exercises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "workout_template_exercise_position_unique" UNIQUE("template_id","position"),
	CONSTRAINT "workout_template_exercise_position_non_negative" CHECK ("workout_template_exercises"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workout_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workout_template_id_owner_unique" UNIQUE("id","owner_id"),
	CONSTRAINT "workout_template_name_not_blank" CHECK (length(btrim("workout_templates"."name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "body_goals" ADD CONSTRAINT "body_goals_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "body_records" ADD CONSTRAINT "body_records_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_menu_items" ADD CONSTRAINT "custom_menu_items_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_menu_items" ADD CONSTRAINT "custom_menu_items_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_menu_items" ADD CONSTRAINT "custom_menu_item_menu_fk" FOREIGN KEY ("menu_id","owner_id") REFERENCES "public"."custom_menus"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_menus" ADD CONSTRAINT "custom_menus_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercises_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entries_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_entries" ADD CONSTRAINT "food_entries_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_servings" ADD CONSTRAINT "food_servings_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_servings" ADD CONSTRAINT "food_servings_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_servings" ADD CONSTRAINT "food_serving_food_owner_fk" FOREIGN KEY ("food_id","owner_id") REFERENCES "public"."foods"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "foods" ADD CONSTRAINT "foods_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nutrition_targets" ADD CONSTRAINT "nutrition_targets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_exercises" ADD CONSTRAINT "workout_session_exercises_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_exercises" ADD CONSTRAINT "workout_session_exercises_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_exercises" ADD CONSTRAINT "workout_session_exercise_session_fk" FOREIGN KEY ("session_id","owner_id") REFERENCES "public"."workout_sessions"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_template_id_workout_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."workout_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_sets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_session_exercise_fk" FOREIGN KEY ("session_exercise_id","owner_id") REFERENCES "public"."workout_session_exercises"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_template_exercises" ADD CONSTRAINT "workout_template_exercises_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_template_exercises" ADD CONSTRAINT "workout_template_exercises_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_template_exercises" ADD CONSTRAINT "workout_template_exercise_template_fk" FOREIGN KEY ("template_id","owner_id") REFERENCES "public"."workout_templates"("id","owner_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_templates" ADD CONSTRAINT "workout_templates_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_sessions_owner_idx" ON "auth_sessions" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "body_goal_one_active_per_owner" ON "body_goals" USING btree ("owner_id") WHERE "body_goals"."status" = 'active';--> statement-breakpoint
CREATE INDEX "body_goals_owner_idx" ON "body_goals" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "custom_menu_items_food_idx" ON "custom_menu_items" USING btree ("food_id");--> statement-breakpoint
CREATE INDEX "custom_menus_owner_idx" ON "custom_menus" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exercise_catalog_slug_unique" ON "exercises" USING btree ("catalog_slug") WHERE "exercises"."owner_id" IS NULL;--> statement-breakpoint
CREATE INDEX "exercises_owner_idx" ON "exercises" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "food_entries_owner_date_idx" ON "food_entries" USING btree ("owner_id","local_date");--> statement-breakpoint
CREATE INDEX "food_entries_food_idx" ON "food_entries" USING btree ("food_id");--> statement-breakpoint
CREATE UNIQUE INDEX "food_catalog_slug_unique" ON "foods" USING btree ("catalog_slug") WHERE "foods"."owner_id" IS NULL;--> statement-breakpoint
CREATE INDEX "foods_owner_idx" ON "foods" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "workout_session_exercises_exercise_idx" ON "workout_session_exercises" USING btree ("exercise_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workout_one_active_per_owner" ON "workout_sessions" USING btree ("owner_id") WHERE "workout_sessions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "workout_sessions_owner_started_idx" ON "workout_sessions" USING btree ("owner_id","started_at");--> statement-breakpoint
CREATE INDEX "workout_template_exercises_exercise_idx" ON "workout_template_exercises" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "workout_templates_owner_idx" ON "workout_templates" USING btree ("owner_id");