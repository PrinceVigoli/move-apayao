CREATE TABLE "wellness_stats_days" (
	"manila_date" date PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wellness_stats_monthly" (
	"month" text NOT NULL,
	"dimension" text NOT NULL,
	"cell" text NOT NULL,
	"kept_days" integer NOT NULL,
	"window_count" integer NOT NULL,
	"covered_seconds" integer NOT NULL,
	"sum_avg" double precision NOT NULL,
	"sum_avg_sq" double precision NOT NULL,
	"high_count" integer NOT NULL,
	"histogram" integer[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wellness_stats_monthly_month_dimension_cell_pk" PRIMARY KEY("month","dimension","cell"),
	CONSTRAINT "wellness_stats_monthly_dimension_check" CHECK ("wellness_stats_monthly"."dimension" in ('time_of_day','workday_hour'))
);
