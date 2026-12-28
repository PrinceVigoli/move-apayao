CREATE TABLE "places" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"other_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"kind" text NOT NULL,
	"municipality" text NOT NULL,
	"position" geometry(point) NOT NULL,
	"shown" boolean DEFAULT true NOT NULL,
	"osm_id" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "places_municipality_name_key_unique" UNIQUE("municipality","name_key"),
	CONSTRAINT "places_osm_id_unique" UNIQUE("osm_id"),
	CONSTRAINT "places_kind_check" CHECK ("places"."kind" in ('barangay', 'school', 'health', 'office', 'church', 'market', 'store', 'fuel', 'terminal', 'landmark', 'other')),
	CONSTRAINT "places_municipality_check" CHECK ("places"."municipality" in ('Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'))
);
--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;