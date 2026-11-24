ALTER TABLE "work_schedules" ALTER COLUMN "weekly_hours" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "work_schedules" ADD COLUMN "monthly_hours" double precision;--> statement-breakpoint
ALTER TABLE "work_schedules" ADD CONSTRAINT "work_schedules_one_basis" CHECK (("work_schedules"."weekly_hours" is null) <> ("work_schedules"."monthly_hours" is null));