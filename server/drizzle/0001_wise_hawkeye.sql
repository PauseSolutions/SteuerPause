ALTER TABLE "services" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "services" CASCADE;--> statement-breakpoint
ALTER TABLE "time_entries" DROP CONSTRAINT IF EXISTS "time_entries_service_id_services_id_fk";
--> statement-breakpoint
DROP INDEX IF EXISTS "time_entries_one_running_idx";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "billable";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN "auto_lock_enabled";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN "auto_lock_after_days";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN "service_required";--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "service_id";--> statement-breakpoint
ALTER TABLE "time_entries" DROP COLUMN "billable";