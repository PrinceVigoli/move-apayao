CREATE TABLE "fixed_loop_reservation_ratings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reservation_id" integer NOT NULL,
	"passenger_id" uuid NOT NULL,
	"driver_id" uuid,
	"rating" integer NOT NULL,
	"comment" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_loop_reservation_ratings_reservation_id_unique" UNIQUE("reservation_id"),
	CONSTRAINT "fixed_loop_reservation_ratings_rating_check" CHECK ("fixed_loop_reservation_ratings"."rating" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "fixed_loop_reservation_ratings" ADD CONSTRAINT "fixed_loop_reservation_ratings_reservation_id_fixed_loop_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."fixed_loop_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservation_ratings" ADD CONSTRAINT "fixed_loop_reservation_ratings_passenger_id_users_id_fk" FOREIGN KEY ("passenger_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservation_ratings" ADD CONSTRAINT "fixed_loop_reservation_ratings_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;