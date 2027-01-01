ALTER TABLE "workout_sessions" DROP CONSTRAINT "workout_session_end_after_start";--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "duration_seconds" integer;--> statement-breakpoint
-- WK-6: keep a tracked end - start as the entered duration only where it fits the new field (60 s to 24 h); a sub-minute one is a session logged after the fact and stays "not entered".
UPDATE "workout_sessions" SET "duration_seconds" = floor(extract(epoch FROM "ended_at" - "started_at"))::integer WHERE "status" = 'completed' AND "ended_at" IS NOT NULL AND extract(epoch FROM "ended_at" - "started_at") >= 60 AND extract(epoch FROM "ended_at" - "started_at") < 86401;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_session_duration_range" CHECK ("workout_sessions"."duration_seconds" IS NULL OR "workout_sessions"."duration_seconds" BETWEEN 60 AND 86400);
