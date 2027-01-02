CREATE TABLE "dish_components" (
	"dish_food_id" uuid NOT NULL,
	"food_id" uuid NOT NULL,
	"grams" numeric(10, 3) NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "dish_component_pk" PRIMARY KEY("dish_food_id","position"),
	CONSTRAINT "dish_component_grams_positive" CHECK ("dish_components"."grams" > 0),
	CONSTRAINT "dish_component_position_non_negative" CHECK ("dish_components"."position" >= 0),
	CONSTRAINT "dish_component_not_itself" CHECK ("dish_components"."dish_food_id" <> "dish_components"."food_id")
);
--> statement-breakpoint
ALTER TABLE "food_entries" ADD COLUMN "estimate_snapshot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dish_components" ADD CONSTRAINT "dish_components_dish_food_id_foods_id_fk" FOREIGN KEY ("dish_food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dish_components" ADD CONSTRAINT "dish_components_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dish_components_food_idx" ON "dish_components" USING btree ("food_id");