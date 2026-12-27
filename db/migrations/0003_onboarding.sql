CREATE TABLE "onboarding_states" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"intro" text DEFAULT 'pending' NOT NULL,
	"dismissed_hints" text[] DEFAULT '{}'::text[] NOT NULL,
	"round_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_intro_valid" CHECK ("onboarding_states"."intro" IN ('pending', 'completed', 'skipped')),
	CONSTRAINT "onboarding_dismissed_hints_valid" CHECK ("onboarding_states"."dismissed_hints" <@ ARRAY['today', 'workouts', 'meals', 'progress']::text[])
);
--> statement-breakpoint
ALTER TABLE "onboarding_states" ADD CONSTRAINT "onboarding_states_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;