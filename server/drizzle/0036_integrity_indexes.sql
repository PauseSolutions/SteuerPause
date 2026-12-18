DROP INDEX "time_entries_client_idx";--> statement-breakpoint
CREATE INDEX "time_entries_start_idx" ON "time_entries" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "time_entries_client_idx" ON "time_entries" USING btree ("client_id","started_at");--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_kind_chk" CHECK ("clients"."kind" in ('internal', 'client')) NOT VALID;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_end_after_start" CHECK ("time_entries"."ended_at" is null or "time_entries"."ended_at" > "time_entries"."started_at") NOT VALID;