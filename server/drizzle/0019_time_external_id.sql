ALTER TABLE "time_entries" ADD COLUMN "external_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "time_entries_external_uidx" ON "time_entries" USING btree ("external_id");