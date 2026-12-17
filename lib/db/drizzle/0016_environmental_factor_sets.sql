-- Part 12 (Task 28): versioned environmental conversion factor sets. A day
-- uses the set with the latest effective_from on or before it. The seed row
-- covers all history with the standard IPCC-based fuel emission factors (for
-- DOST to confirm); every other factor is null until the project enters it.
-- Additive: a pre-0016 API runs on it.
CREATE TABLE "environmental_factor_sets" (
	"id" serial PRIMARY KEY NOT NULL,
	"effective_from" date NOT NULL,
	"source_note" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"factors" jsonb NOT NULL,
	CONSTRAINT "environmental_factor_sets_effective_from_unique" UNIQUE("effective_from"),
	CONSTRAINT "environmental_factor_sets_source_note_check" CHECK (char_length(btrim("environmental_factor_sets"."source_note")) between 1 and 2000),
	CONSTRAINT "environmental_factor_sets_factors_check" CHECK (jsonb_typeof("environmental_factor_sets"."factors") = 'object')
);
--> statement-breakpoint
ALTER TABLE "environmental_factor_sets" ADD CONSTRAINT "environmental_factor_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "environmental_factor_sets_created_by_idx" ON "environmental_factor_sets" USING btree ("created_by");--> statement-breakpoint
INSERT INTO "environmental_factor_sets" ("effective_from", "source_note", "created_by", "factors") VALUES ('2020-01-01', 'Seed defaults: fuel emission factors 2.31 kg CO2/L (gasoline) and 2.68 kg CO2/L (diesel) are standard IPCC-based values, for DOST to confirm. All other factors are not set.', NULL, '{"classes":{"ejeep":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null},"ctrike":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null},"etrike":{"kwhPerKm":null,"baselineFuel":null,"baselineLitresPerKm":null}},"fuelEmissionKgPerLitre":{"gasoline":2.31,"diesel":2.68},"gridEmissionKgPerKwh":null}'::jsonb) ON CONFLICT ("effective_from") DO NOTHING;
