CREATE TABLE "charging_stations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" geometry(point) NOT NULL,
	"serves" text[] NOT NULL,
	"charger_type" text,
	"spots" integer,
	"opening_hours" text,
	"contact_name" text,
	"contact_phone" text,
	"notes" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charging_stations_serves_check" CHECK (cardinality("charging_stations"."serves") > 0 and "charging_stations"."serves" <@ array['ejeep', 'ctrike', 'etrike']::text[]),
	CONSTRAINT "charging_stations_spots_check" CHECK ("charging_stations"."spots" is null or "charging_stations"."spots" > 0)
);
--> statement-breakpoint
CREATE INDEX "charging_stations_position_gist_idx" ON "charging_stations" USING gist ("position");