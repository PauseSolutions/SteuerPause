ALTER TABLE "client_services" ADD COLUMN "extra" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "client_services" SET "extra" = true WHERE "name" = 'Extra Arbeit';--> statement-breakpoint
INSERT INTO "client_services" ("client_id", "name", "sort", "extra") SELECT c."id", 'Extra Arbeit', 9, true FROM "clients" c WHERE c."kind" = 'client' AND NOT EXISTS (SELECT 1 FROM "client_services" s WHERE s."client_id" = c."id" AND s."name" = 'Extra Arbeit');
