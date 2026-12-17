-- Part 14 (Task 34): municipalities, the municipal_admin role and driver
-- municipality. Additive: both columns are nullable, existing rows keep null,
-- and the widened role check accepts every existing role. A pre-0018 API runs
-- on it unchanged.
ALTER TABLE "users" DROP CONSTRAINT "users_role_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "municipality" text;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "municipality" text;--> statement-breakpoint
CREATE INDEX "driver_profiles_municipality_idx" ON "driver_profiles" USING btree ("municipality");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_municipality_check" CHECK ("users"."municipality" is null or "users"."municipality" in ('Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_municipal_admin_municipality_check" CHECK ("users"."role" <> 'municipal_admin' or "users"."municipality" is not null);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('passenger', 'driver_applicant', 'driver', 'admin', 'superadmin', 'developer', 'municipal_admin'));--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_municipality_check" CHECK ("driver_profiles"."municipality" is null or "driver_profiles"."municipality" in ('Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'));