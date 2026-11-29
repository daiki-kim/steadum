-- SEC-7: data minimisation. The email moves from
-- users to the session row; sessions keep the address their user had, so
-- nobody is signed out by the migration. Expired sessions are useless and
-- would keep a copy of the address, so they are deleted first.
DELETE FROM "auth_sessions" WHERE "expires_at" <= now();--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD COLUMN "email" text;--> statement-breakpoint
UPDATE "auth_sessions" SET "email" = "users"."email" FROM "users" WHERE "users"."id" = "auth_sessions"."owner_id";--> statement-breakpoint
ALTER TABLE "auth_sessions" ALTER COLUMN "email" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "auth_sessions" DROP COLUMN "last_seen_at";--> statement-breakpoint
ALTER TABLE "profiles" DROP COLUMN "display_name";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "email";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "last_login_at";
