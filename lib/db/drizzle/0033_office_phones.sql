CREATE TABLE "office_phones" (
	"area" text PRIMARY KEY NOT NULL,
	"phone" text NOT NULL,
	"updated_by" uuid,
	"updated_by_area" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "office_phones_area_check" CHECK ("office_phones"."area" in ('province', 'Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela')),
	CONSTRAINT "office_phones_updated_by_area_check" CHECK ("office_phones"."updated_by_area" is null or "office_phones"."updated_by_area" in ('province', 'Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'))
);
--> statement-breakpoint
ALTER TABLE "office_phones" ADD CONSTRAINT "office_phones_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;