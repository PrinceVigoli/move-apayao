CREATE TABLE "emergency_phones" (
	"area" text NOT NULL,
	"kind" text NOT NULL,
	"phone" text NOT NULL,
	"updated_by" uuid,
	"updated_by_area" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emergency_phones_pk" PRIMARY KEY("area","kind"),
	CONSTRAINT "emergency_phones_area_check" CHECK ("emergency_phones"."area" in ('province', 'Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela')),
	CONSTRAINT "emergency_phones_kind_check" CHECK ("emergency_phones"."kind" in ('police', 'rescue', 'hospital')),
	CONSTRAINT "emergency_phones_updated_by_area_check" CHECK ("emergency_phones"."updated_by_area" is null or "emergency_phones"."updated_by_area" in ('province', 'Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'))
);
--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "closing_result" text;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "closing_note" text;--> statement-breakpoint
ALTER TABLE "emergency_phones" ADD CONSTRAINT "emergency_phones_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_closing_check" CHECK (("incident_reports"."closing_result" is null and "incident_reports"."closing_note" is null) or ("incident_reports"."type" = 'sos' and "incident_reports"."status" = 'resolved' and not "incident_reports"."cancelled_by_reporter" and "incident_reports"."closing_result" is not null));--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_closing_result_check" CHECK ("incident_reports"."closing_result" is null or "incident_reports"."closing_result" in ('help_came', 'driver_safe', 'false_alarm', 'other'));--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_closing_note_check" CHECK ("incident_reports"."closing_note" is null or char_length("incident_reports"."closing_note") between 1 and 300);