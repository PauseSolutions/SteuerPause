-- Kunden entfallen (die eigene Firma ist immer der Kunde). Damit bestehende Projekte erkennbar bleiben,
-- wird der bisherige Kundenname dem Projektnamen vorangestellt.
UPDATE "projects" SET "name" = "customers"."name" || ' – ' || "projects"."name" FROM "customers" WHERE "customers"."id" = "projects"."customer_id";--> statement-breakpoint
ALTER TABLE "customers" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_user_rates" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "customers" CASCADE;--> statement-breakpoint
DROP TABLE "project_user_rates" CASCADE;--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT IF EXISTS "projects_customer_id_customers_id_fk";
--> statement-breakpoint
DROP INDEX IF EXISTS "projects_customer_idx";--> statement-breakpoint
ALTER TABLE "time_entries" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "company_name" text DEFAULT 'Steuer-Pause' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "theme" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "customer_id";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "hourly_rate_cents";--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "rate_cents";