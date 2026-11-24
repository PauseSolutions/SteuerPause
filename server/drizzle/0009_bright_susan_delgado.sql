ALTER TABLE "users" ALTER COLUMN "state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "state" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "company_state" text DEFAULT 'NW' NOT NULL;--> statement-breakpoint
-- Bestehende Daten bleiben unverändert: Das häufigste bisherige Bundesland wird zum Firmen-Bundesland;
-- wer dieses hat, übernimmt es künftig automatisch (kein eigener Wert), alle anderen behalten ihr eigenes.
INSERT INTO "settings" ("id", "company_state") SELECT 1, "state" FROM "users" WHERE "state" IS NOT NULL GROUP BY "state" ORDER BY count(*) DESC, "state" LIMIT 1 ON CONFLICT ("id") DO UPDATE SET "company_state" = EXCLUDED."company_state";--> statement-breakpoint
UPDATE "users" SET "state" = NULL WHERE "state" = (SELECT "company_state" FROM "settings" WHERE "id" = 1);
