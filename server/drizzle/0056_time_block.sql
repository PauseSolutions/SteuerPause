ALTER TABLE "time_entries" ADD COLUMN "block_id" uuid;--> statement-breakpoint
CREATE INDEX "time_entries_block_idx" ON "time_entries" USING btree ("block_id");
