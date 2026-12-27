ALTER TABLE "exercises" DROP CONSTRAINT "exercise_category_valid";--> statement-breakpoint
ALTER TABLE "exercises" DROP CONSTRAINT "exercise_record_mode_valid";--> statement-breakpoint
ALTER TABLE "workout_session_exercises" DROP CONSTRAINT "workout_session_exercise_record_mode_valid";--> statement-breakpoint
ALTER TABLE "workout_sets" ADD COLUMN "duration_seconds" integer;--> statement-breakpoint
ALTER TABLE "workout_sets" ADD COLUMN "distance_m" integer;--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercise_cardio_one_side" CHECK ("exercises"."record_mode" <> 'cardio' OR "exercises"."side_multiplier" = 1);--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercise_category_valid" CHECK ("exercises"."category" IN ('chest', 'back', 'legs', 'shoulders', 'arms', 'core', 'cardio', 'other'));--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercise_record_mode_valid" CHECK ("exercises"."record_mode" IN ('weighted', 'bodyweight', 'cardio'));--> statement-breakpoint
ALTER TABLE "workout_session_exercises" ADD CONSTRAINT "workout_session_exercise_cardio_one_side" CHECK ("workout_session_exercises"."record_mode_snapshot" <> 'cardio' OR "workout_session_exercises"."side_multiplier_snapshot" = 1);--> statement-breakpoint
ALTER TABLE "workout_session_exercises" ADD CONSTRAINT "workout_session_exercise_record_mode_valid" CHECK ("workout_session_exercises"."record_mode_snapshot" IN ('weighted', 'bodyweight', 'cardio'));--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_duration_positive" CHECK ("workout_sets"."duration_seconds" > 0);--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_distance_positive" CHECK ("workout_sets"."distance_m" > 0);--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_distance_precision" CHECK ("workout_sets"."distance_m" % 10 = 0);--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_cardio_or_strength" CHECK (("workout_sets"."duration_seconds" IS NULL AND "workout_sets"."distance_m" IS NULL) OR ("workout_sets"."weight_kg" IS NULL AND "workout_sets"."reps" IS NULL AND "workout_sets"."added_weight_kg" IS NULL AND "workout_sets"."assistance_weight_kg" IS NULL));--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_set_cardio_working" CHECK (("workout_sets"."duration_seconds" IS NULL AND "workout_sets"."distance_m" IS NULL) OR "workout_sets"."kind" = 'working');