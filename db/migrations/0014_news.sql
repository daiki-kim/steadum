CREATE TABLE "news_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title_ja" text NOT NULL,
	"body_ja" text NOT NULL,
	"title_en" text,
	"body_en" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "news_title_ja_length" CHECK (char_length("news_items"."title_ja") BETWEEN 1 AND 80),
	CONSTRAINT "news_body_ja_length" CHECK (char_length("news_items"."body_ja") BETWEEN 1 AND 4000),
	CONSTRAINT "news_title_en_length" CHECK ("news_items"."title_en" IS NULL OR char_length("news_items"."title_en") BETWEEN 1 AND 80),
	CONSTRAINT "news_body_en_length" CHECK ("news_items"."body_en" IS NULL OR char_length("news_items"."body_en") BETWEEN 1 AND 4000),
	CONSTRAINT "news_items_en_pair" CHECK (("news_items"."title_en" IS NULL AND "news_items"."body_en" IS NULL) OR ("news_items"."title_en" IS NOT NULL AND "news_items"."body_en" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "news_read_states" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "news_read_states" ADD CONSTRAINT "news_read_states_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "news_items_published_idx" ON "news_items" USING btree ("published_at");