ALTER TABLE "absences" ADD COLUMN "sick_note_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "absences" ADD COLUMN "sick_note_confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "sick_note_after_days" integer DEFAULT 3;--> statement-breakpoint
ALTER TABLE "absences" ADD CONSTRAINT "absences_sick_note_confirmed_by_users_id_fk" FOREIGN KEY ("sick_note_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;